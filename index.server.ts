import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { applyRpc, discoverRpc, type DiscoveryResult, statusRpc } from "./shared/rpc";
import { REGION, vertexSettings, type VertexSettings } from "./shared/settings";
import { apply, hasProject, isManaged, knownProviderIds, needsApply, providerEntries, type Sweep, targetStates } from "./server/apply";
import { TARGETS } from "./server/targets";
import { modelsFor, options } from "./server/targets/types";
import { openCodeConfig, openCodeTarget, paseoModelId } from "./server/targets/opencode";
import { openCodeVariants, type Variants } from "./server/opencode-variants";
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

/** For tests: how OpenCode's variants are listed (the real lookup runs the opencode CLI). */
interface Deps {
  listVariants?: typeof openCodeVariants;
}

export default function contribute(server: PluginServerContext, deps: Deps = {}) {
  const listVariants = deps.listVariants ?? openCodeVariants;
  const settings = server.registerSettings(vertexSettings);
  let lastApply: string[] = [];
  let lastDiscovery: DiscoveryResult | undefined;
  // Applies run one at a time: each reads the settings and the config, then patches it, so two
  // overlapping applies could otherwise finish in the wrong order and leave older settings live.
  let applyChain: Promise<unknown> = Promise.resolve();

  /** OpenCode's effort levels for the OpenCode target's models, when that target is in use. */
  async function variantsFor(values: VertexSettings): Promise<{ variants: Variants | null; note?: string }> {
    const o = options(values, openCodeTarget);
    const models = modelsFor(values, openCodeTarget);
    if (!o.enabled || !hasProject(values) || models.length === 0) return { variants: null };
    return listVariants(o.command, JSON.stringify(openCodeConfig(values, models)), models.map(paseoModelId));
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
  function chainApply(paseo: PaseoApi, opts: { heal: boolean; sweep: Sweep }) {
    const run = applyChain.then(async () => {
      const values = await saved();
      const known = await knownProviderIds(paseo);
      const { variants, note } = await variantsFor(values);
      if (opts.heal && (!hasProject(values) || !(await needsApply(paseo, values, known, opts.sweep, variants)))) return { values, known, result: null };
      const result = await apply(paseo, values, known, opts.sweep, variants);
      if (note) result.notes.push(note);
      lastApply = result.notes;
      return { values, known, result };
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
  async function heal(paseo: PaseoApi): Promise<{ values: VertexSettings; known: Set<string> | null }> {
    const values = await saved();
    const known = await knownProviderIds(paseo);
    if (!hasProject(values)) return { values, known };
    const { variants } = await variantsFor(values);
    if (!(await needsApply(paseo, values, known, [], variants))) return { values, known };
    healing ??= chainApply(paseo, { heal: true, sweep: [] }).finally(() => {
      healing = null;
    });
    const done = await healing;
    return { values: done.values, known: done.known };
  }

  server.handle(applyRpc, async ({ renamed, sweep }, { paseo }) => {
    const { values, known, result } = await chainApply(paseo, { heal: false, sweep: sweep ? "all" : (renamed ?? []) });
    return { ok: result?.ok ?? true, notes: result?.notes ?? [], targets: await targetStates(paseo, values, known) };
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
      void heal(paseo).catch((e) =>
        console.warn(`vertex-ai: rewriting the providers failed: ${e instanceof Error ? e.message : String(e)}`),
      );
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
    const { values, known } = await heal(paseo);
    return { targets: await targetStates(paseo, values, known), lastApply, discovery: lastDiscovery };
  });

  return () => {};
}
