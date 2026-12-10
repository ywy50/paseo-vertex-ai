import type { PluginServerContext } from "@getpaseo/plugin/server";
import { applyRpc, discoverRpc, type DiscoveryResult, statusRpc } from "./shared/rpc";
import { REGION, vertexSettings, type VertexSettings } from "./shared/settings";
import { apply, isManaged, providerEntries, targetStates } from "./server/apply";
import { TARGETS } from "./server/targets";
import { modelsFor, options } from "./server/targets/types";
import { FAMILIES, type Publisher } from "./shared/families";
import { accessToken, listCatalog, listPartnerModels, probeAll } from "./server/gcp";

/** Discovery answers within this, below the client's 60 s RPC timeout. */
const DISCOVERY_DEADLINE_MS = 50_000;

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
      const creds = await accessToken();
      const selected = FAMILIES.filter((f) => families.includes(f.id));
      const publishers = [...new Set(selected.map((f) => f.publisher))] as Publisher[];
      const notes: string[] = [];
      const wanted = (publisher: Publisher, id: string) => selected.some((f) => f.publisher === publisher && f.matches(id));
      // The publishers are looked up in parallel; only the probes after them take real time.
      const found = await Promise.all(
        publishers.map(async (publisher) => {
          if (publisher === "maas") {
            const partner = await listPartnerModels(project, region);
            notes.push(...partner.notes);
            return partner.ids.filter((id) => wanted("maas", id));
          }
          return (await listCatalog(project, region, publisher)).filter((id) => wanted(publisher, id));
        }),
      );
      const ids = [...new Set(found.flat())];
      const models = await probeAll(project, region, ids, deadline);
      lastDiscovery = { project, region, families, at: new Date().toISOString(), credentials: creds.source, models };
      return { ok: true, credentials: creds.source, notes, models };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e), models: [] };
    }
  });

  server.handle(applyRpc, async (_input, { paseo }) => {
    const run = applyChain.then(async () => {
      const values = await saved();
      const result = await apply(paseo, values);
      lastApply = result.notes;
      return { ...result, targets: await targetStates(paseo, values) };
    });
    applyChain = run.catch(() => undefined);
    return run;
  });

  // Launch-time settings for targets whose provider env cannot carry them (OpenCode). Only for
  // a provider this plugin wrote: a user's own provider with the same ID is left alone.
  server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    const state = await settings.read();
    if (state.status !== "ready") return undefined;
    const s = state.values;
    const target = TARGETS.find((t) => t.launchEnv && options(s, t).enabled && options(s, t).providerId === request.provider);
    if (!target?.launchEnv || !s.project) return undefined;
    // An ID two harnesses share belongs to neither; apply leaves it alone, and so does the hook.
    if (TARGETS.filter((t) => options(s, t).providerId === request.provider).length > 1) return undefined;
    const entry = (await providerEntries(paseo))[request.provider];
    if (!isManaged(entry)) return undefined;
    return { ...request, env: { ...request.env, ...target.launchEnv(s, modelsFor(s, target)) } };
  });

  server.handle(statusRpc, async (_input, { paseo }) => {
    const values = await saved();
    return { targets: await targetStates(paseo, values), lastApply, discovery: lastDiscovery };
  });

  return () => {};
}
