import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { applyRpc, discoverRpc, type DiscoveryResult, statusRpc } from "./shared/rpc";
import { REGION, vertexSettings, type VertexSettings } from "./shared/settings";
import { apply, hasProject, isManaged, knownProviderIds, needsApply, providerEntries, type Sweep, targetStates } from "./server/apply";
import { TARGETS } from "./server/targets";
import { modelsFor, options } from "./server/targets/types";
import { openCodeConfig, openCodeTarget, paseoModelId } from "./server/targets/opencode";
import { createVariantSource, type VariantSource, type Variants } from "./server/opencode-variants";
import { claudeTarget } from "./server/targets/claude";
import { createClaudeCodeSource, type ClaudeCodeSource } from "./server/claude-code";
import { PROJECT_ID } from "./shared/draft";
import { FAMILIES, MODEL_ID, type Publisher } from "./shared/families";
import { accessToken, listCatalog, listPartnerModels, probeAll } from "./server/gcp";

type PaseoApi = PluginHandlerContext["paseo"];

/**
 * Discovery answers within this, sign-in and catalog listing included: Paseo cuts off any plugin
 * request after 30 s (REQUEST_TIMEOUT_MS in its plugin runtime).
 */
const DISCOVERY_DEADLINE_MS = 24_000;

/** Reject when `deadline` passes first, naming what took too long. */
function withDeadline<T>(work: Promise<T>, deadline: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} took too long; discovery has to answer within Paseo's 30-second limit`)), Math.max(1, deadline - Date.now()));
    work.then(
      (value) => (clearTimeout(timer), resolve(value)),
      (error) => (clearTimeout(timer), reject(error)),
    );
  });
}

/**
 * How long the status and a save wait for a due Claude Code check, so the screen already says
 * when Claude Code needs an update. A check takes about a second; a slower one finishes in the
 * background and its notes show at the next status. The settings screen shows a save's notes in
 * place of the status's while it stays open, so a save waits as well.
 */
const CHECK_WAIT_MS = 3_000;

/**
 * For tests: how OpenCode's variants are listed (the real lookup runs the opencode CLI), and how
 * Claude Code is checked (the real check runs `claude --version` and reads its executable).
 */
interface Deps {
  variants?: VariantSource;
  claudeCode?: ClaudeCodeSource;
  /** For tests: CHECK_WAIT_MS. */
  checkWaitMs?: number;
}

/** How a caller gets OpenCode's effort levels; see variantsFor. */
type VariantMode = "fresh" | "cached" | "agent";

export default function contribute(server: PluginServerContext, deps: Deps = {}) {
  const source = deps.variants ?? createVariantSource();
  const claudeCode = deps.claudeCode ?? createClaudeCodeSource();
  const checkWaitMs = deps.checkWaitMs ?? CHECK_WAIT_MS;
  const settings = server.registerSettings(vertexSettings);
  let lastApply: string[] = [];
  let lastDiscovery: DiscoveryResult | undefined;
  // Applies run one at a time: each reads the settings and the config, then patches it, so two
  // overlapping applies could otherwise finish in the wrong order and leave older settings live.
  let applyChain: Promise<unknown> = Promise.resolve();

  /**
   * OpenCode's effort levels for the OpenCode target's models, and why they are missing if they
   * are. Only the Apply button waits for a listing ("fresh"); it is the one explicit request,
   * and must answer within Paseo's 30-second limit. Every other path ("cached" for saves and
   * the status, "agent" for an agent opening on the provider) uses the cached listing, or, with
   * null, the levels the provider already has, and starts a listing in the background when one
   * is due; the providers are rewritten when it finishes.
   *
   * A background listing runs only a command Paseo itself would run for an agent: the default
   * "opencode", a command already listed successfully, or, when an agent is opening on the
   * provider, the saved command. A command half-typed in the settings screen (autosaved after a
   * pause, "open" on the way to "opencode-dev") is therefore never run by a save or the status.
   */
  async function variantsFor(paseo: PaseoApi, values: VertexSettings, mode: VariantMode): Promise<{ variants: Variants | null; note?: string }> {
    const o = options(values, openCodeTarget);
    const models = modelsFor(values, openCodeTarget);
    const shared = TARGETS.filter((t) => options(values, t).providerId === o.providerId).length > 1;
    if (!o.enabled || !hasProject(values) || models.length === 0 || shared) return { variants: null };
    const config = JSON.stringify(openCodeConfig(values, models));
    const ids = models.map(paseoModelId);
    if (mode === "fresh") return source.list(o.command, config, ids, { force: true });
    const cached = source.cached(o.command, ids);
    const mayRun = mode === "agent" || o.command === "opencode" || source.hasListed(o.command);
    if (cached.due && mayRun) {
      void source
        .list(o.command, config, ids)
        .then(() => heal(paseo, "cached"))
        .catch((e) => console.warn(`vertex-ai: rewriting the providers failed: ${e instanceof Error ? e.message : String(e)}`));
    }
    const waiting = cached.due && !mayRun && !cached.variants
      ? `OpenCode (Vertex): effort levels for the command "${o.command}" are read when an agent starts on it, or when you press Apply.`
      : undefined;
    return { variants: cached.variants, ...(cached.note ?? waiting ? { note: cached.note ?? waiting } : {}) };
  }

  /**
   * Why the installed Claude Code needs an update for Claude (Vertex), if it does (see
   * server/claude-code.ts). Apply ("fresh") checks again and waits; the status and saves wait a
   * few seconds for a check that is due; agent opens use the last check and start a new one in
   * the background when it is due. The same rule as for OpenCode decides which command a
   * background check may run: the default "claude", one that answered before, or the saved
   * command when an agent is about to run it.
   */
  async function claudeCodeNotes(values: VertexSettings, mode: VariantMode | "status"): Promise<string[]> {
    const o = options(values, claudeTarget);
    const models = modelsFor(values, claudeTarget);
    const shared = TARGETS.filter((t) => options(values, t).providerId === o.providerId).length > 1;
    if (!o.enabled || !hasProject(values) || models.length === 0 || shared) return [];
    if (mode === "fresh") return (await claudeCode.check(o.command, models, { force: true })).notes;
    const cached = claudeCode.cached(o.command, models);
    const mayRun = mode === "agent" || o.command === "claude" || claudeCode.hasChecked(o.command);
    if (!cached.due || !mayRun) return cached.notes ?? [];
    const checking = claudeCode.check(o.command, models);
    checking.catch((e) => console.warn(`vertex-ai: checking Claude Code failed: ${e instanceof Error ? e.message : String(e)}`));
    if (mode === "agent") return cached.notes ?? [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = await Promise.race([
      checking.catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), checkWaitMs);
      }),
    ]);
    clearTimeout(timer);
    return waited?.notes ?? cached.notes ?? [];
  }

  async function saved(): Promise<VertexSettings> {
    const state = await settings.read();
    if (state.status !== "ready") throw new Error(`Saved settings are invalid: ${state.error}`);
    return state.values;
  }

  server.handle(discoverRpc, async ({ project, region, families }) => {
    const deadline = Date.now() + DISCOVERY_DEADLINE_MS;
    try {
      if (!REGION.test(region)) throw new Error(`Not a Vertex region: ${JSON.stringify(region)}`);
      if (!PROJECT_ID.test(project)) throw new Error(`Not a Google Cloud project ID: ${JSON.stringify(project)}`);
      const creds = await withDeadline(accessToken(), deadline, "Signing in to Google");
      const selected = FAMILIES.filter((f) => families.includes(f.id));
      const publishers = [...new Set(selected.map((f) => f.publisher))] as Publisher[];
      const notes: string[] = [];
      const wanted = (publisher: Publisher, id: string) => selected.some((f) => f.publisher === publisher && f.matches(id));
      // The publishers are looked up in parallel; only the probes after them take real time.
      const listing = Promise.all(
        publishers.map(async (publisher) => {
          if (publisher === "maas") {
            const partner = await listPartnerModels(project, region, deadline);
            notes.push(...partner.notes);
            return partner.ids.filter((id) => wanted("maas", id));
          }
          const timeout = Math.max(1, Math.min(8_000, deadline - Date.now()));
          return (await listCatalog(project, region, publisher, timeout)).filter((id) => wanted(publisher, id));
        }),
      );
      const found = await withDeadline(listing, deadline, "Listing the Model Garden catalogs");
      const ids = [...new Set(found.flat())].filter((id) => MODEL_ID.test(id));
      const models = await probeAll(project, region, ids, deadline);
      lastDiscovery = { project, region, families, at: new Date().toISOString(), credentials: creds.source, models };
      return { ok: true, credentials: creds.source, notes, models };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e), models: [] };
    }
  });

  /**
   * Run an apply after any apply already running, so two never interleave. The settings and the
   * daemon's provider list are read when its turn comes, not when it was asked for: a queued
   * apply then writes the newest settings, and sees the config the previous one left.
   * A heal (`heal: true`) is the automatic rewrite of stale providers: it needs a saved project,
   * runs only if something differs, and removes no provider under an unused ID.
   */
  function chainApply(paseo: PaseoApi, opts: { heal: boolean; sweep: Sweep; mode: VariantMode }) {
    const run = applyChain.then(async () => {
      const values = await saved();
      const known = await knownProviderIds(paseo);
      if (opts.heal && !hasProject(values)) return { values, known, result: null, note: undefined };
      const { variants, note } = await variantsFor(paseo, values, opts.mode);
      if (opts.heal && !(await needsApply(paseo, values, known, opts.sweep, variants))) return { values, known, result: null, note };
      const result = await apply(paseo, values, known, opts.sweep, variants);
      lastApply = result.notes;
      return { values, known, result, note };
    });
    applyChain = run.catch(() => undefined);
    return run;
  }

  /**
   * The automatic rewrite of stale providers, for the status RPC and agent opens. It checks
   * outside the queue first, so a call with nothing to rewrite never waits behind other applies
   * or behind each other's provider-list lookups, and a heal already in progress is shared.
   */
  let healing: ReturnType<typeof chainApply> | null = null;
  async function heal(paseo: PaseoApi, mode: VariantMode): Promise<{ values: VertexSettings; known: Set<string> | null; note?: string }> {
    const values = await saved();
    const known = await knownProviderIds(paseo);
    if (!hasProject(values)) return { values, known };
    const { variants, note } = await variantsFor(paseo, values, mode);
    if (!(await needsApply(paseo, values, known, [], variants))) return { values, known, note };
    healing ??= chainApply(paseo, { heal: true, sweep: [], mode }).finally(() => {
      healing = null;
    });
    const done = await healing;
    return { values: done.values, known: done.known, note: done.note };
  }

  /**
   * The notes for the Status card: an apply's own, why effort levels are missing, if they are,
   * and why Claude Code needs an update, if it does.
   */
  const withNote = (notes: string[], note?: string, more: string[] = []) => [...notes, ...(note ? [note] : []), ...more];

  server.handle(applyRpc, async ({ renamed, sweep }, { paseo }) => {
    const { values, known, result, note } = await chainApply(paseo, { heal: false, sweep: sweep ? "all" : (renamed ?? []), mode: sweep ? "fresh" : "cached" });
    const cc = await claudeCodeNotes(values, sweep ? "fresh" : "cached");
    return { ok: result?.ok ?? true, notes: withNote(result?.notes ?? [], note, cc), targets: await targetStates(paseo, values, known) };
  });

  // Launch-time variables each target needs (Target.launchEnv): OpenCode's inline config, which
  // its provider env cannot carry, and for Claude Code the variables it reads before its
  // settings apply. Only for a provider this plugin wrote: a user's own provider with the same
  // ID is left alone.
  //
  // The hook runs for every agent Paseo opens, and Paseo refuses to open an agent when a hook
  // throws. So an agent on any other provider returns before anything that can fail, and a
  // failure to read this plugin's settings never blocks it. For the plugin's own provider IDs an
  // error does propagate: an agent there must not start without its launch variables.
  server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    let s: VertexSettings;
    try {
      const state = await settings.read();
      if (state.status !== "ready") return undefined;
      s = state.values;
    } catch {
      return undefined;
    }
    if (!TARGETS.some((t) => options(s, t).providerId === request.provider)) return undefined;
    const entry = (await providerEntries(paseo))[request.provider];
    if (!isManaged(entry)) return undefined;
    // If the entry was written by an older version (or edited by hand), rewrite it in the
    // background for the next launch; an agent launch never waits on it. Only with a project
    // saved: an install that was never set up (a second copy under another ID, say) would
    // otherwise plan "no project set" and remove the providers the configured copy wrote.
    // Clearing the project on purpose removes them through the save, not here.
    if (hasProject(s)) {
      void heal(paseo, "agent").catch((e) =>
        console.warn(`vertex-ai: rewriting the providers failed: ${e instanceof Error ? e.message : String(e)}`),
      );
    }
    // An agent about to run Claude Code checks it in the background, so the Status card is current.
    if (hasProject(s) && options(s, claudeTarget).providerId === request.provider) {
      void claudeCodeNotes(s, "agent").catch(() => undefined);
    }
    const target = TARGETS.find((t) => t.launchEnv && options(s, t).enabled && options(s, t).providerId === request.provider);
    if (!target?.launchEnv || !hasProject(s)) return undefined;
    // An ID two harnesses share belongs to neither; apply leaves it alone, and so does the hook.
    if (TARGETS.filter((t) => options(s, t).providerId === request.provider).length > 1) return undefined;
    return { ...request, env: { ...request.env, ...target.launchEnv(s, modelsFor(s, target)) } };
  });

  // Opening the settings screen asks for the status. If the providers in Paseo's config are not
  // what this version would write (after an upgrade, for example), they are rewritten first;
  // only with a project saved, for the same reason as in the launch hook.
  server.handle(statusRpc, async (_input, { paseo }) => {
    const { values, known, note } = await heal(paseo, "cached");
    const cc = await claudeCodeNotes(values, "status");
    return { targets: await targetStates(paseo, values, known), lastApply: withNote(lastApply, note, cc), discovery: lastDiscovery };
  });

  return () => {};
}
