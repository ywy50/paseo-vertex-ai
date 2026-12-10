import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { applyRpc, discoverRpc, type DiscoveryResult, statusRpc } from "./shared/rpc";
import { REGION, vertexSettings, type VertexSettings } from "./shared/settings";
import { apply, isManaged, knownProviderIds, needsApply, providerEntries, targetStates } from "./server/apply";
import { TARGETS } from "./server/targets";
import { modelsFor, options } from "./server/targets/types";
import { PROJECT_ID } from "./shared/draft";
import { FAMILIES, type Publisher } from "./shared/families";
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

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(vertexSettings);
  let lastApply: string[] = [];
  let lastDiscovery: DiscoveryResult | undefined;
  // Applies run one at a time: each reads the settings and the config, then patches it, so two
  // overlapping applies could otherwise finish in the wrong order and leave older settings live.
  let applyChain: Promise<unknown> = Promise.resolve();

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
      const ids = [...new Set(found.flat())];
      const models = await probeAll(project, region, ids, deadline);
      lastDiscovery = { project, region, families, at: new Date().toISOString(), credentials: creds.source, models };
      return { ok: true, credentials: creds.source, notes, models };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e), models: [] };
    }
  });

  /** Run apply after any apply already running, so two never interleave. */
  function chainApply(paseo: PaseoApi, values: VertexSettings, known: Set<string> | null) {
    const run = applyChain.then(async () => {
      const result = await apply(paseo, values, known);
      lastApply = result.notes;
      return result;
    });
    applyChain = run.catch(() => undefined);
    return run;
  }

  server.handle(applyRpc, async (_input, { paseo }) => {
    const values = await saved();
    const known = await knownProviderIds(paseo);
    const result = await chainApply(paseo, values, known);
    return { ...result, targets: await targetStates(paseo, values, known) };
  });

  // Launch-time variables each target needs (Target.launchEnv): OpenCode's inline config, which
  // its provider env cannot carry, and for Claude Code the variables it reads before its
  // settings apply. Only for a provider this plugin wrote: a user's own provider with the same
  // ID is left alone.
  server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    const state = await settings.read();
    if (state.status !== "ready") return undefined;
    const s = state.values;
    const entry = (await providerEntries(paseo))[request.provider];
    if (!isManaged(entry)) return undefined;
    // An agent opens on one of the plugin's providers: if that entry was written by an older
    // version (or edited by hand), rewrite it in the background for the next launch. Not awaited,
    // so an agent launch never waits on it. Only with a project saved: an install that was never
    // set up (a second copy under another ID, say) would otherwise plan "no project set" and
    // remove the providers the configured copy wrote. Clearing the project on purpose removes
    // them through the save, not here.
    if (s.project) {
      void (async () => {
        const known = await knownProviderIds(paseo);
        if (known && (await needsApply(paseo, s, known))) await chainApply(paseo, s, known);
      })().catch(() => undefined);
    }
    const target = TARGETS.find((t) => t.launchEnv && options(s, t).enabled && options(s, t).providerId === request.provider);
    if (!target?.launchEnv || !s.project) return undefined;
    // An ID two harnesses share belongs to neither; apply leaves it alone, and so does the hook.
    if (TARGETS.filter((t) => options(s, t).providerId === request.provider).length > 1) return undefined;
    return { ...request, env: { ...request.env, ...target.launchEnv(s, modelsFor(s, target)) } };
  });

  // Opening the settings screen asks for the status. If the providers in Paseo's config are not
  // what this version would write (after an upgrade, for example), they are rewritten first;
  // only with a project saved, for the same reason as in the launch hook.
  server.handle(statusRpc, async (_input, { paseo }) => {
    const values = await saved();
    const known = await knownProviderIds(paseo);
    if (values.project && (await needsApply(paseo, values, known))) await chainApply(paseo, values, known);
    return { targets: await targetStates(paseo, values, known), lastApply, discovery: lastDiscovery };
  });

  return () => {};
}
