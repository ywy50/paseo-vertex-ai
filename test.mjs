import { test } from "node:test";
import assert from "node:assert/strict";
import contribute from "./index.server.ts";
import { FAMILIES, familyOf, maasEndpointModel, modelOrder, publisherOf } from "./shared/families.ts";
import { vertexSettingsSchema } from "./shared/settings.ts";
import { claudeSettingsLayer, claudeTarget } from "./server/targets/claude.ts";
import { openCodeConfig, openCodeTarget } from "./server/targets/opencode.ts";
import { apply, isManaged, targetStates } from "./server/apply.ts";
import { LEGACY_MARKERS, MANAGED_MARKER } from "./server/targets/types.ts";
import { classify, dropToken, host, probe, wantsMoreTokens } from "./server/gcp.ts";
import { draftOf, fromDraft } from "./shared/draft.ts";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const settings = (over = {}) => vertexSettingsSchema.parse({ project: "demo-project", ...over });

/** A stand-in for the Paseo SDK's config API: get() and patch() on an in-memory providers map. */
function fakePaseo(providers = {}) {
  const state = { providers: structuredClone(providers), patches: [] };
  return {
    state,
    config: {
      get: async () => ({ requestId: "r", config: { providers: structuredClone(state.providers) } }),
      patch: async (patch) => {
        state.patches.push(patch);
        for (const [id, entry] of Object.entries(patch.providers ?? {})) state.providers[id] = entry;
        for (const id of patch.removeProviders ?? []) delete state.providers[id];
        return { requestId: "r", config: { providers: structuredClone(state.providers) } };
      },
    },
  };
}

test("model IDs map to their publisher, family and endpoint model", () => {
  assert.equal(publisherOf("claude-sonnet-5-5"), "anthropic");
  assert.equal(publisherOf("gemini-4-argon"), "google");
  assert.equal(publisherOf("deepseek-ai/deepseek-v4.1-flash-maas"), "maas");
  assert.equal(publisherOf("codestral-2"), "maas");
  assert.equal(publisherOf("imagen-4"), null);
  assert.equal(familyOf("gemini-2.5-flash-tts"), undefined, "speech models are not chat models");
  assert.equal(familyOf("gemini-4-argon")?.id, "gemini-4");
  assert.equal(familyOf("gemini-3.5-flash")?.id, "gemini-flash");
  assert.equal(familyOf("mistral-ocr-2505"), undefined);
  assert.equal(maasEndpointModel("codestral-2"), "mistralai/codestral-2");
  assert.equal(maasEndpointModel("xai/grok-4.7"), "xai/grok-4.7");
  assert.equal(new Set(FAMILIES.map((f) => f.id)).size, FAMILIES.length, "family IDs are unique");
});

test("models sort by family, then newest first, including v-prefixed versions", () => {
  const ids = ["gemini-3.5-flash", "claude-sonnet-5", "deepseek-ai/deepseek-v3-maas", "claude-opus-5-5", "claude-sonnet-5-5", "deepseek-ai/deepseek-v4.1-flash-maas", "gemini-4-argon"];
  assert.deepEqual([...ids].sort(modelOrder), [
    "claude-opus-5-5", "claude-sonnet-5-5", "claude-sonnet-5", "gemini-4-argon", "gemini-3.5-flash",
    "deepseek-ai/deepseek-v4.1-flash-maas", "deepseek-ai/deepseek-v3-maas",
  ]);
});

test("settings saved before families and the OpenCode target still load, with defaults", () => {
  const old = { project: "p", region: "global", models: ["claude-haiku-5-5"], modelLabel: "vertex-{id}", targets: { claude: { enabled: true, providerId: "claude-vertex", label: "Claude (Vertex)", command: "claude" } } };
  const s = vertexSettingsSchema.parse(old);
  assert.deepEqual(s.families, ["claude-opus", "claude-sonnet", "claude-haiku", "gemini-4"]);
  assert.equal(s.targets.opencode.providerId, "opencode-vertex");
  assert.equal(vertexSettingsSchema.parse({}).region, "global");
});

test("the region cannot carry anything but a Vertex location into the hostname", () => {
  assert.equal(host("global"), "aiplatform.googleapis.com");
  assert.equal(host("us-east5"), "us-east5-aiplatform.googleapis.com");
  assert.throws(() => host("evil.example/x?"), /Not a Vertex region/);
  assert.equal(vertexSettingsSchema.parse({ region: "evil.example/x?" }).region, "global", "a bad stored region never reaches a hostname");
});

test("Claude Code gets Vertex mode, aliases for every family, and identity overrides", () => {
  const s = settings({ models: ["claude-sonnet-5-5", "claude-haiku-5-5", "gemini-4-argon"] });
  const models = s.models.filter(claudeTarget.supports);
  assert.deepEqual(models, ["claude-sonnet-5-5", "claude-haiku-5-5"], "Gemini is not offered to Claude Code");
  const layer = claudeSettingsLayer(s, models);
  assert.equal(layer.env.CLAUDE_CODE_USE_VERTEX, "1");
  assert.equal(layer.env.ANTHROPIC_VERTEX_PROJECT_ID, "demo-project");
  assert.equal(layer.env.ANTHROPIC_DEFAULT_SONNET_MODEL, "claude-sonnet-5-5");
  assert.equal(layer.env.ANTHROPIC_DEFAULT_OPUS_MODEL, "claude-haiku-5-5", "a missing family falls back to the smallest selected");
  assert.deepEqual(layer.modelOverrides, { "claude-sonnet-5-5": "claude-sonnet-5-5", "claude-haiku-5-5": "claude-haiku-5-5" });
  const entry = claudeTarget.providerConfig(s, models);
  assert.equal(entry.extends, "claude");
  assert.ok(entry.description.startsWith(MANAGED_MARKER));
  assert.equal(entry.command[1], "--settings");
});

test("OpenCode gets each model under its own Vertex provider and ID form", () => {
  const s = settings({ models: ["claude-haiku-5-5", "gemini-4-argon", "deepseek-ai/deepseek-v4.1-flash-maas"] });
  const cfg = openCodeConfig(s, s.models);
  assert.deepEqual(Object.keys(cfg.provider["google-vertex-anthropic"].models), ["claude-haiku-5-5@default"]);
  assert.deepEqual(Object.keys(cfg.provider["google-vertex"].models), ["gemini-4-argon", "deepseek-ai/deepseek-v4.1-flash-maas"]);
  assert.equal(cfg.provider["google-vertex"].options.project, "demo-project");
  const entry = openCodeTarget.providerConfig(s, s.models);
  assert.deepEqual(entry.models.map((m) => m.id), [
    "google-vertex-anthropic/claude-haiku-5-5@default", "google-vertex/gemini-4-argon", "google-vertex/deepseek-ai/deepseek-v4.1-flash-maas",
  ]);
  assert.equal(entry.env, undefined, "the config travels through the launch hook, not the provider env");
});

test("apply writes both providers, then removes one when its harness is turned off", async () => {
  const paseo = fakePaseo({ claude: {} });
  const s = settings({ models: ["claude-haiku-5-5", "gemini-4-argon"] });
  assert.equal((await apply(paseo, s)).ok, true);
  assert.deepEqual(Object.keys(paseo.state.providers).sort(), ["claude", "claude-vertex", "opencode-vertex"]);
  const off = { ...s, targets: { ...s.targets, opencode: { ...s.targets.opencode, enabled: false } } };
  await apply(paseo, off);
  assert.deepEqual(Object.keys(paseo.state.providers).sort(), ["claude", "claude-vertex"]);
});

test("apply never touches a provider it did not write, and status reports it as taken", async () => {
  const mine = { extends: "opencode", description: "the user's own" };
  const paseo = fakePaseo({ "opencode-vertex": mine });
  const s = settings({ models: ["gemini-4-argon"] });
  const result = await apply(paseo, s);
  assert.deepEqual(paseo.state.providers["opencode-vertex"], mine);
  assert.match(result.notes.join("\n"), /not written by this plugin/);
  const states = await targetStates(paseo, s);
  const oc = states.find((t) => t.target === "opencode");
  assert.equal(oc.present, false);
  assert.equal(oc.foreign, true);
});

test("apply removes its provider left under an old ID after a rename", async () => {
  const paseo = fakePaseo({ "old-vertex": { description: `${MANAGED_MARKER}. old` } });
  const s = settings({ models: ["claude-haiku-5-5"] });
  await apply(paseo, s);
  assert.equal(paseo.state.providers["old-vertex"], undefined);
  assert.ok(paseo.state.providers["claude-vertex"]);
});

const OLD_MARKER = "Managed by the paseo-vertex-models plugin";

test("a full migration rewrites both old-marker providers in place, in one apply", async () => {
  const paseo = fakePaseo({
    claude: {},
    "claude-vertex": { extends: "claude", description: `${OLD_MARKER}. Vertex AI, project demo-project, region global.` },
    "opencode-vertex": { extends: "opencode", description: `${OLD_MARKER}. Vertex AI, project demo-project, region global.` },
  });
  await apply(paseo, settings({ models: ["claude-haiku-5-5", "gemini-4-argon"] }));
  assert.equal(paseo.state.patches.length, 1, "one config change");
  assert.deepEqual(paseo.state.patches[0].removeProviders ?? [], [], "nothing removed");
  assert.deepEqual(Object.keys(paseo.state.providers).sort(), ["claude", "claude-vertex", "opencode-vertex"]);
  for (const id of ["claude-vertex", "opencode-vertex"]) assert.ok(paseo.state.providers[id].description.startsWith(`${MANAGED_MARKER}. `));
});

test("a lookalike of the marker is not the plugin's own", async () => {
  const lookalikes = [`${MANAGED_MARKER}s`, `${MANAGED_MARKER} fork`, `${OLD_MARKER}s and friends`, `${MANAGED_MARKER}.x`];
  for (const description of lookalikes) assert.equal(isManaged({ description }), false, description);
  assert.equal(isManaged({ description: MANAGED_MARKER }), true);
  assert.equal(isManaged({ description: `${OLD_MARKER}. x` }), true);
});

test("providers written with the old marker are still the plugin's own", async () => {
  assert.ok(LEGACY_MARKERS.includes(OLD_MARKER));
  assert.notEqual(MANAGED_MARKER, OLD_MARKER);
  assert.equal(isManaged({ description: `${OLD_MARKER}. Vertex AI, project p, region global.` }), true);
  assert.equal(isManaged({ description: `${MANAGED_MARKER}. x` }), true);
  const paseo = fakePaseo({ "claude-vertex": { extends: "claude", description: `${OLD_MARKER}. Vertex AI, project old, region global.` } });
  const s = settings({ models: ["claude-haiku-5-5"] });
  const states = await targetStates(paseo, s);
  assert.equal(states.find((t) => t.target === "claude").present, true);
  assert.equal(states.find((t) => t.target === "claude").foreign, false);
  const result = await apply(paseo, s);
  assert.doesNotMatch(result.notes.join("\n"), /not written by this plugin/);
  const entry = paseo.state.providers["claude-vertex"];
  assert.ok(entry.description.startsWith(MANAGED_MARKER), "rewritten with the new marker");
  assert.ok(!entry.description.startsWith(OLD_MARKER));
  assert.match(entry.description, /project demo-project/);
});

test("apply removes an old-marker provider left under an unused ID", async () => {
  const paseo = fakePaseo({ "old-vertex": { description: `${OLD_MARKER}. old` }, claude: {} });
  await apply(paseo, settings({ models: ["claude-haiku-5-5"] }));
  assert.equal(paseo.state.providers["old-vertex"], undefined);
  assert.ok(paseo.state.providers["claude-vertex"]);
  assert.deepEqual(paseo.state.providers.claude, {});
});

test("a provider that only mentions a marker, or has none, is still foreign", async () => {
  const lookalikes = {
    "opencode-vertex": { extends: "opencode", description: `Mine. ${OLD_MARKER}.` },
    "user-a": { description: `Not ${MANAGED_MARKER}` },
    "user-b": { description: ` ${OLD_MARKER}` },
    "user-c": { description: OLD_MARKER.toLowerCase() },
    "user-d": {},
    "user-e": { description: 42 },
  };
  for (const entry of Object.values(lookalikes)) assert.equal(isManaged(entry), false, JSON.stringify(entry));
  assert.equal(isManaged(undefined), false);
  const paseo = fakePaseo(lookalikes);
  const s = settings({ models: ["gemini-4-argon"] });
  const result = await apply(paseo, s);
  assert.match(result.notes.join("\n"), /not written by this plugin/);
  for (const [id, entry] of Object.entries(lookalikes)) assert.deepEqual(paseo.state.providers[id], entry, id);
  assert.equal((await targetStates(paseo, s)).find((t) => t.target === "opencode").foreign, true);
});

test("a draft that would give two harnesses one provider ID keeps both saved IDs", () => {
  const values = settings();
  const clash = draftOf(values);
  clash.targets.claude.providerId = "opencode-vertex";
  const out = fromDraft(values, clash);
  assert.equal(out.targets.claude.providerId, "claude-vertex");
  assert.equal(out.targets.opencode.providerId, "opencode-vertex");
  const rename = draftOf(values);
  rename.targets.claude.providerId = "claude-gcp";
  assert.equal(fromDraft(values, rename).targets.claude.providerId, "claude-gcp");
  const region = draftOf(values);
  region.region = " US-East5 ";
  assert.equal(fromDraft(values, region).region, "us-east5");
});

test("apply leaves a shared provider ID alone, whatever each harness wants", async () => {
  const base = settings({ models: ["gemini-4-argon"] });
  const shared = { ...base, targets: { ...base.targets, claude: { ...base.targets.claude, providerId: "opencode-vertex" } } };
  const existing = { extends: "opencode", description: `${MANAGED_MARKER}. x` };
  // Claude, with a Claude model selected, would write over the OpenCode provider.
  const withClaude = { ...shared, models: ["claude-haiku-5-5", "gemini-4-argon"] };
  let paseo = fakePaseo({ "opencode-vertex": existing });
  let result = await apply(paseo, withClaude);
  assert.deepEqual(paseo.state.providers["opencode-vertex"], existing);
  assert.match(result.notes.join("\n"), /also used by another harness/);
  // Claude, with no Claude model selected, would remove it.
  paseo = fakePaseo({ "opencode-vertex": existing });
  await apply(paseo, shared);
  assert.deepEqual(paseo.state.providers["opencode-vertex"], existing);
  // Claude turned off would remove it too.
  const off = { ...shared, targets: { ...shared.targets, claude: { ...shared.targets.claude, enabled: false } } };
  paseo = fakePaseo({ "opencode-vertex": existing });
  await apply(paseo, off);
  assert.deepEqual(paseo.state.providers["opencode-vertex"], existing);
});

test("the launch hook adds the OpenCode config only for this plugin's provider", async () => {
  const hooks = {};
  let saved = settings({ models: ["gemini-4-argon"] });
  contribute({
    registerSettings: () => ({ read: async () => ({ status: "ready", revision: "1", values: saved }), subscribe: () => () => {} }),
    handle: () => {},
    addHook: (name, handler) => { hooks[name] = handler; return () => {}; },
  });
  const request = { provider: "opencode-vertex", env: { KEEP: "1" } };
  const managed = fakePaseo({ "opencode-vertex": { description: `${MANAGED_MARKER}. x` } });
  const out = await hooks["agent.open.before"]({ request }, { paseo: managed });
  // A provider ID both harnesses share is skipped.
  const savedBefore = saved;
  saved = { ...saved, targets: { ...saved.targets, claude: { ...saved.targets.claude, providerId: "opencode-vertex" } } };
  assert.equal(await hooks["agent.open.before"]({ request }, { paseo: managed }), undefined);
  saved = savedBefore;
  assert.equal(out.env.KEEP, "1");
  assert.match(out.env.OPENCODE_CONFIG_CONTENT, /gemini-4-argon/);
  const legacy = fakePaseo({ "opencode-vertex": { description: `${OLD_MARKER}. x` } });
  assert.match((await hooks["agent.open.before"]({ request }, { paseo: legacy })).env.OPENCODE_CONFIG_CONTENT, /gemini-4-argon/);
  const foreign = fakePaseo({ "opencode-vertex": { description: "the user's own" } });
  assert.equal(await hooks["agent.open.before"]({ request }, { paseo: foreign }), undefined);
  assert.equal(await hooks["agent.open.before"]({ request: { provider: "claude", env: {} } }, { paseo: managed }), undefined);
});

test("probe results are classified", () => {
  assert.deepEqual(classify(200, {}), ["ok", "callable"]);
  assert.equal(classify(404, { error: { message: "not found" } })[0], "not_enabled");
  assert.equal(classify(403, { error: { message: "This model requires data sharing." } })[0], "data_sharing");
  assert.equal(classify(400, { error: { message: "Request violates constraint vertexai.allowedModels" } })[0], "blocked");
  assert.equal(classify(0, {}, true)[0], "error");
  assert.equal(wantsMoreTokens(400, { error: { message: "max_tokens must be greater than thinking.budget_tokens" } }), true);
  assert.equal(wantsMoreTokens(404, { error: { message: "thinking" } }), false);
});

test("a stored region in capitals still loads, and an invalid one falls back to global", () => {
  assert.equal(vertexSettingsSchema.parse({ region: "US-EAST5" }).region, "us-east5");
  assert.equal(vertexSettingsSchema.parse({ region: "bad region!" }).region, "global");
});

test("a probe refused for its thinking budget is retried once with more room", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vertex-probe-"));
  const adc = join(dir, "adc.json");
  await writeFile(adc, JSON.stringify({ type: "authorized_user", client_id: "c", client_secret: "s", refresh_token: "r" }));
  const oldEnv = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  const oldFetch = globalThis.fetch;
  const bodies = [];
  process.env.GOOGLE_APPLICATION_CREDENTIALS = adc;
  dropToken();
  globalThis.fetch = async (url, init) => {
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (String(url).includes("oauth2.googleapis.com")) return json(200, { access_token: "test-token", expires_in: 3600 });
    bodies.push(JSON.parse(init.body));
    return bodies.length === 1
      ? json(400, { error: { message: "max_tokens must be greater than thinking.budget_tokens" } })
      : json(200, { content: [{ type: "text", text: "ok" }] });
  };
  try {
    const result = await probe("demo-project", "global", "claude-opus-5-5");
    assert.equal(result.kind, "ok");
    assert.deepEqual(bodies.map((b) => b.max_tokens), [16, 2048]);
  } finally {
    globalThis.fetch = oldFetch;
    if (oldEnv === undefined) delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
    else process.env.GOOGLE_APPLICATION_CREDENTIALS = oldEnv;
    dropToken();
  }
});
