import { test } from "node:test";
import assert from "node:assert/strict";
import contribute from "./index.server.ts";
import { FAMILIES, familyOf, maasEndpointModel, modelOrder, publisherOf } from "./shared/families.ts";
import { vertexSettingsSchema } from "./shared/settings.ts";
import { claudeOptions, claudeSettingsLayer, claudeTarget, CLEARED_AT_LAUNCH, OTHER_ROUTES } from "./server/targets/claude.ts";
import { openCodeConfig, openCodeTarget, smallModelOf } from "./server/targets/opencode.ts";
import { apply, isManaged, needsApply, targetStates } from "./server/apply.ts";
import { createClaudeCodeSource, locate, MARKER, MIN_CLAUDE_CODE, older, parseVersion, scanFile } from "./server/claude-code.ts";
import { LEGACY_MARKERS, MANAGED_MARKER } from "./server/targets/types.ts";
import { classify, dropToken, host, probe, wantsMoreTokens } from "./server/gcp.ts";
import { draftOf, fromDraft, PROJECT_ID, refreshDraft, usableProviderId } from "./shared/draft.ts";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { builtinModules } from "node:module";
import { dirname, normalize } from "node:path";
import { tmpdir } from "node:os";
import { join } from "node:path";

const settings = (over = {}) => vertexSettingsSchema.parse({ project: "demo-project", ...over });

/** A stand-in for the Paseo SDK's config API: get() and patch() on an in-memory providers map. */
// Paseo 0.19.3 merges a config patch into what is there: nested objects key by key, arrays and
// other values replaced, null stored as null. Removing a provider also drops the
// metadataGeneration entries that name it.
const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);
function deepMerge(base, patch) {
  if (!isObject(base) || !isObject(patch)) return structuredClone(patch);
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) out[k] = deepMerge(base[k], v);
  return out;
}

function fakePaseo(providers = {}, extra = {}) {
  const state = { providers: structuredClone(providers), metadataGeneration: extra.metadataGeneration, patches: [] };
  const config = () => ({
    providers: structuredClone(state.providers),
    ...(state.metadataGeneration === undefined ? {} : { metadataGeneration: structuredClone(state.metadataGeneration) }),
  });
  let lists = 0;
  return {
    state,
    // The daemon's provider list, as providers.listAvailable answers it; extra.listDelays gives
    // each call's delay in ms, in order.
    providers: {
      listAvailable: async () => {
        const delay = extra.listDelays?.[lists++] ?? extra.listDelay ?? 0;
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
        return { providers: [], fetchedAt: "", requestId: "r" };
      },
    },
    config: {
      get: async () => {
        if (extra.failGet) throw new Error("config read failed");
        return { requestId: "r", config: config() };
      },
      patch: async (patch) => {
        if (extra.failPatch?.(patch, state.patches.length)) throw new Error("refused");
        state.patches.push(patch);
        for (const [id, entry] of Object.entries(patch.providers ?? {})) state.providers[id] = deepMerge(state.providers[id], entry);
        if (patch.metadataGeneration !== undefined) state.metadataGeneration = deepMerge(state.metadataGeneration, patch.metadataGeneration);
        for (const id of patch.removeProviders ?? []) {
          delete state.providers[id];
          if (Array.isArray(state.metadataGeneration?.providers)) {
            state.metadataGeneration = { ...state.metadataGeneration, providers: state.metadataGeneration.providers.filter((p) => p.provider !== id) };
          }
        }
        return { requestId: "r", config: config() };
      },
    },
  };
}

/**
 * No OpenCode in tests: a variant source that answers from `variants` (a Map) or with none.
 * `calls` records each listing asked for.
 */
function fakeSource({ variants = null, note = undefined, due = false, listed = true, list = null } = {}) {
  const calls = [];
  return {
    calls,
    // Due only until something lists, as after a real listing.
    cached: () => ({ variants, ...(note ? { note } : {}), due: due && calls.length === 0 }),
    list: async (command, inlineConfig, wanted, opts = {}) => {
      calls.push({ command, force: !!opts.force });
      return list ? list(command, opts) : { variants, ...(note ? { note } : {}) };
    },
    hasListed: () => listed,
  };
}

/**
 * No Claude Code in tests: a check that answers with `notes`. `calls` records each check run.
 */
function fakeClaudeCode({ notes = [], due = false, checked = true, delay = 0 } = {}) {
  const calls = [];
  return {
    calls,
    cached: () => ({ notes: calls.length ? notes : null, due: due && calls.length === 0 }),
    check: async (command, models, opts = {}) => {
      calls.push({ command, models: [...models], force: !!opts.force });
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      return { notes };
    },
    hasChecked: () => checked,
  };
}

/** Register the plugin against fake host APIs; `read` answers settings.read(). */
function plugin(read, variants = null, source = fakeSource({ variants }), claudeCode = fakeClaudeCode(), checkWaitMs = undefined) {
  const hooks = {};
  const handlers = new Map();
  contribute(
    {
      registerSettings: () => ({ read, subscribe: () => () => {} }),
      handle: (contract, handler) => handlers.set(contract, handler),
      addHook: (name, handler) => {
        hooks[name] = handler;
        return () => {};
      },
    },
    { variants: source, claudeCode, checkWaitMs },
  );
  return { hooks, handlers };
}
const ready = (values) => async () => ({ status: "ready", revision: "1", values });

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
  // Nothing in the environment or the user's settings can route the agent elsewhere: Claude Code
  // checks other providers before Vertex and takes the Vertex host from ANTHROPIC_VERTEX_BASE_URL.
  // The list itself is pinned, so a switch dropped from OTHER_ROUTES fails here.
  assert.deepEqual([...OTHER_ROUTES], [
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_MANTLE",
    "CLAUDE_CODE_USE_ANTHROPIC_AWS",
    "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
    "CLAUDE_CODE_USE_FOUNDRY",
    "CLAUDE_CODE_USE_GATEWAY",
    "ANTHROPIC_UNIX_SOCKET",
  ]);
  for (const name of OTHER_ROUTES) assert.equal(layer.env[name], "", `${name} is switched off`);
  assert.equal(layer.env.ANTHROPIC_VERTEX_BASE_URL, "https://aiplatform.googleapis.com/v1");
  assert.equal(claudeSettingsLayer(settings({ region: "eu", models }), models).env.ANTHROPIC_VERTEX_BASE_URL, "https://aiplatform.eu.rep.googleapis.com/v1");
  assert.equal(claudeSettingsLayer(settings({ region: "us-east5", models }), models).env.ANTHROPIC_VERTEX_BASE_URL, "https://us-east5-aiplatform.googleapis.com/v1");
  assert.equal(layer.env.CLAUDE_CODE_SKIP_VERTEX_AUTH, "", "Google's host needs Google's authentication");
  // What Claude Code reads before settings apply is emptied at launch instead; nothing else is.
  assert.deepEqual(claudeTarget.launchEnv(s, models), {
    ANTHROPIC_UNIX_SOCKET: "",
    CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "",
    CLAUDE_CODE_HOST_AUTH_ENV_VAR: "",
  });
  assert.deepEqual(Object.keys(claudeTarget.launchEnv(s, models)), [...CLEARED_AT_LAUNCH]);
  assert.equal(layer.env.ANTHROPIC_DEFAULT_OPUS_MODEL, "claude-haiku-5-5", "a missing family falls back to the smallest selected");
  assert.deepEqual(layer.modelOverrides, { "claude-sonnet-5-5": "claude-sonnet-5-5", "claude-haiku-5-5": "claude-haiku-5-5" });
  // The user's availableModels allowlist would send a subagent on "sonnet" to the agent's own
  // model; the layer lists every selected model and alias target.
  // The family prefixes keep every Claude model allowed, as with no list at all; the exact IDs
  // cover a user setting of availableModelsMatch "exact".
  const prefixes = ["claude-opus", "claude-sonnet", "claude-haiku", "claude-fable"];
  assert.deepEqual(layer.availableModels, [...prefixes, "claude-sonnet-5-5", "claude-haiku-5-5"]);
  const opusOnly = claudeSettingsLayer(settings(), ["claude-opus-5-5", "claude-sonnet-5-6"]);
  assert.deepEqual(opusOnly.availableModels, [...prefixes, "claude-opus-5-5", "claude-sonnet-5-6"], "each alias target is on the list once");
  assert.equal(opusOnly.env.ANTHROPIC_DEFAULT_HAIKU_MODEL, "claude-sonnet-5-6");
  assert.equal(opusOnly.env.ANTHROPIC_DEFAULT_FABLE_MODEL, "claude-sonnet-5-6", "fable is pinned too, to the smallest selected model");
  assert.equal(claudeSettingsLayer(settings(), ["claude-fable-5-2", "claude-haiku-5-5"]).env.ANTHROPIC_DEFAULT_FABLE_MODEL, "claude-fable-5-2");
  assert.equal(claudeSettingsLayer(settings(), ["claude-fable-5-2"]).env.ANTHROPIC_DEFAULT_SONNET_MODEL, "claude-fable-5-2", "fable alone is the fallback");
  assert.deepEqual(JSON.parse(claudeOptions(opusOnly, { extraArgs: { settings: JSON.stringify({ availableModels: ["vertex-claude-opus-5-5"] }) } }).extraArgs.settings).availableModels, opusOnly.availableModels, "the layer's list wins over a base option's");
  const entry = claudeTarget.providerConfig(s, models);
  assert.equal(entry.extends, "claude");
  assert.ok(entry.description.startsWith(MANAGED_MARKER));
  // The layer must not be a --settings in the command: Paseo adds its own --settings for fast-mode
  // models (Opus 5.5) and Claude Code keeps only the last one. As extraArgs.settings Paseo merges it.
  assert.deepEqual(entry.command, ["claude"]);
  assert.deepEqual(JSON.parse(entry.options.extraArgs.settings), layer);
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
  const touch = (d, ...fields) => ({ ...d, touched: fields });
  const clash = touch(draftOf(values), "claude.providerId");
  clash.targets.claude.providerId = "opencode-vertex";
  const out = fromDraft(values, clash);
  assert.equal(out.targets.claude.providerId, "claude-vertex");
  assert.equal(out.targets.opencode.providerId, "opencode-vertex");
  const rename = touch(draftOf(values), "claude.providerId");
  rename.targets.claude.providerId = "claude-gcp";
  assert.equal(fromDraft(values, rename).targets.claude.providerId, "claude-gcp");
  const region = touch(draftOf(values), "region");
  region.region = " US-East5 ";
  assert.equal(fromDraft(values, region).region, "us-east5");
  const builtIn = touch(draftOf(values), "claude.providerId");
  builtIn.targets.claude.providerId = "claude";
  assert.equal(fromDraft(values, builtIn).targets.claude.providerId, "claude-vertex", "a built-in provider ID is never saved");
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

test("the launch hook adds its variables only for this plugin's providers", async () => {
  const hooks = {};
  let saved = settings({ models: ["gemini-4-argon"] });
  contribute(
    {
      registerSettings: () => ({ read: async () => ({ status: "ready", revision: "1", values: saved }), subscribe: () => () => {} }),
      handle: () => {},
      addHook: (name, handler) => { hooks[name] = handler; return () => {}; },
    },
    { variants: fakeSource(), claudeCode: fakeClaudeCode() },
  );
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
  // Claude agents get the pre-settings variables emptied, and keep the rest of their launch environment.
  const claudeOwned = fakePaseo({ "claude-vertex": { description: `${MANAGED_MARKER}. x` } });
  const claudeOut = await hooks["agent.open.before"]({ request: { provider: "claude-vertex", env: { KEEP: "1" } } }, { paseo: claudeOwned });
  assert.deepEqual(claudeOut.env, { KEEP: "1", ANTHROPIC_UNIX_SOCKET: "", CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "", CLAUDE_CODE_HOST_AUTH_ENV_VAR: "" });
});

test("an install with no project never rewrites or removes the providers another copy wrote", async () => {
  // A second copy under another plugin ID shares the ownership marker but not the settings. Its
  // heal must not plan "no project set" and remove what the configured copy wrote.
  const { statusRpc } = await import("./shared/rpc.ts");
  const hooks = {};
  const handlers = new Map();
  contribute(
    {
      registerSettings: () => ({ read: async () => ({ status: "ready", revision: "1", values: settings({ project: "" }) }), subscribe: () => () => {} }),
      handle: (contract, handler) => handlers.set(contract, handler),
      addHook: (name, handler) => { hooks[name] = handler; return () => {}; },
    },
    { variants: fakeSource(), claudeCode: fakeClaudeCode() },
  );
  const entry = { extends: "claude", description: `${MANAGED_MARKER}. Vertex AI, project other-project, region global.` };
  const paseo = fakePaseo({ "claude-vertex": entry, "opencode-vertex": { ...entry, extends: "opencode" } });
  assert.equal(await hooks["agent.open.before"]({ request: { provider: "claude-vertex", env: {} } }, { paseo }), undefined);
  await new Promise((resolve) => setTimeout(resolve, 20)); // the hook's heal runs in the background
  await handlers.get(statusRpc)({}, { paseo });
  assert.deepEqual(paseo.state.patches, [], "nothing written or removed");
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

/**
 * Paseo installs Git, npm and registry plugins without node_modules: it supplies its own runtime
 * packages and compiles each entry with boundary rules that reject anything else, even a
 * type-only import. A checkout with node_modules hides such a mistake, so this test checks the
 * imports themselves. v0.1.0 shipped `import type ... from "@getpaseo/client"` and failed to install.
 */
// Mirrors Paseo 0.19.3's plugin compiler (checkSourceImports, runtimeSpecifierError) and what each
// runtime supplies: the server gets the SDK's server entries, zod and Node builtins; the client
// gets React, React Native, zod, React Query and the SDK's client entries; shared/ gets only
// what both have.
const RUNTIME_PACKAGES = {
  server: [/^node:/, new RegExp(`^(${builtinModules.join("|").replace(/\//g, "\\/")})(\\/|$)`), /^zod(\/|$)/, /^@getpaseo\/plugin$/, /^@getpaseo\/plugin\/server(\/(provider|usage|acp))?$/],
  client: [/^react(\/jsx-runtime)?$/, /^react-native$/, /^zod(\/|$)/, /^@tanstack\/react-query$/, /^@getpaseo\/plugin$/, /^@getpaseo\/plugin\/client(\/(ui|react-native))?$/],
  shared: [/^zod(\/|$)/, /^@getpaseo\/plugin$/],
};

async function sourceFiles(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await sourceFiles(path)));
    else if (/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(entry.name)) out.push(path);
  }
  return out;
}

function importsOf(text) {
  const specifiers = [];
  const pattern = /(?:^|\n)\s*(?:import|export)\s[^;]*?from\s*["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)|(?:^|\n)\s*import\s*["']([^"']+)["']|require\s*\(\s*["']([^"']+)["']\s*\)|\/\/\/\s*<reference\s+(?:types|path)=["']([^"']+)["']/g;
  for (const m of text.matchAll(pattern)) specifiers.push(m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5]);
  return specifiers;
}

test("runtime code imports only packages Paseo supplies, and respects the client/server boundary", async () => {
  const runtimes = [
    ["server", ["index.server.ts", ...(await sourceFiles("server"))]],
    ["client", ["index.client.tsx", ...(await sourceFiles("client"))]],
    ["shared", await sourceFiles("shared")],
  ];
  const problems = [];
  for (const [runtime, files] of runtimes) {
    for (const file of files) {
      for (const spec of importsOf(await readFile(file, "utf8"))) {
        if (spec.startsWith(".")) {
          // Classify the file the import resolves to, as Paseo's compiler does: each entry may
          // import its own folder and shared/, and shared/ only itself.
          const target = normalize(join(dirname(file), spec)).replace(/\\/g, "/");
          const owner = /^index\.server(\.|$)/.test(target) || /^server(\/|$)/.test(target)
            ? "server"
            : /^index\.client(\.|$)/.test(target) || /^client(\/|$)/.test(target)
              ? "client"
              : /^shared(\/|$)/.test(target)
                ? "shared"
                : "outside";
          const allowed = runtime === "shared" ? ["shared"] : [runtime, "shared"];
          if (!allowed.includes(owner)) problems.push(`${file}: ${runtime} imports ${spec}, which is ${owner === "outside" ? "outside client/, server/ and shared/" : `${owner} code`}`);
          continue;
        }
        if (!RUNTIME_PACKAGES[runtime].some((re) => re.test(spec))) problems.push(`${file}: ${runtime} imports ${spec}`);
      }
    }
  }
  assert.deepEqual(problems, []);
  // The checker itself catches the v0.1.0 mistake.
  assert.deepEqual(importsOf('import type { PaseoApi } from "@getpaseo/client";'), ["@getpaseo/client"]);
});

test("only fields edited here overlay the saved settings, so another device's changes survive", () => {
  const before = settings({ project: "first-project" });
  const draft = { ...draftOf(before), touched: ["modelLabel"] };
  draft.modelLabel = "gcp-{id}";
  // Another device renames the Claude provider label meanwhile.
  const now = { ...before, targets: { ...before.targets, claude: { ...before.targets.claude, label: "Claude (GCP)" } } };
  const out = fromDraft(now, draft);
  assert.equal(out.modelLabel, "gcp-{id}");
  assert.equal(out.targets.claude.label, "Claude (GCP)", "the untouched label is not written back");
  const refreshed = refreshDraft(draft, now);
  assert.equal(refreshed.targets.claude.label, "Claude (GCP)");
  assert.equal(refreshed.modelLabel, "gcp-{id}", "the edit in progress is kept");
});

test("project IDs follow Google's rules", () => {
  for (const ok of ["demo-project", "my-proj-123456", "example.com:my-project"]) assert.ok(PROJECT_ID.test(ok), ok);
  for (const bad of ["Demo", "abc", "proj-", "1project", "my project", "a/b", "x".repeat(31)]) assert.ok(!PROJECT_ID.test(bad), bad);
  const d = { ...draftOf(settings()), touched: ["project"], project: "bad id" };
  assert.equal(fromDraft(settings(), d).project, "demo-project", "an invalid project is not saved");
  assert.equal(usableProviderId("opencode"), false);
  assert.equal(usableProviderId("my-vertex"), true);
});

test("apply never writes a provider ID the daemon already knows, built-in or from another plugin", async () => {
  const paseo = fakePaseo();
  paseo.providers = { listAvailable: async () => ({ providers: [{ provider: "claude", available: true }, { provider: "other-plugin-provider", available: true }] }) };
  const base = settings({ models: ["claude-haiku-5-5"] });
  const s = { ...base, targets: { ...base.targets, claude: { ...base.targets.claude, providerId: "other-plugin-provider" } } };
  const result = await apply(paseo, s);
  assert.equal(paseo.state.providers["other-plugin-provider"], undefined);
  assert.match(result.notes.join("\n"), /not written by this plugin/);
  const states = await targetStates(paseo, s);
  assert.equal(states.find((t) => t.target === "claude").foreign, true);
});

test("OpenCode agents get only the inline config, with the background model on Vertex", () => {
  const s = settings({ models: ["claude-opus-5-5", "claude-haiku-5-5", "gemini-4-argon"] });
  const env = openCodeTarget.launchEnv(s, s.models);
  assert.deepEqual(Object.keys(env), ["OPENCODE_CONFIG_CONTENT"], "no GOOGLE_* variables leak into the agent's shell");
  assert.equal(JSON.parse(env.OPENCODE_CONFIG_CONTENT).small_model, "google-vertex-anthropic/claude-haiku-5-5@default");
  assert.equal(smallModelOf(["claude-opus-5-5", "gemini-3.5-flash-lite", "gemini-3.5-flash"]), "gemini-3.5-flash-lite");
  assert.equal(smallModelOf(["deepseek-ai/deepseek-v4.1-flash-maas"]), "deepseek-ai/deepseek-v4.1-flash-maas");
});

test("without the daemon's provider list, apply updates its own providers but creates none", async () => {
  const own = { extends: "claude", description: `${MANAGED_MARKER}. old`, command: ["claude"] };
  const paseo = fakePaseo({ "claude-vertex": own });
  paseo.providers = { listAvailable: async () => ({ providers: [], error: "not ready" }) };
  const result = await apply(paseo, settings({ models: ["claude-haiku-5-5", "gemini-4-argon"] }));
  assert.ok(paseo.state.providers["claude-vertex"].options, "the owned entry is updated");
  assert.equal(paseo.state.providers["opencode-vertex"], undefined, "no new provider without the list");
  assert.match(result.notes.join("\n"), /not created yet/);
});

test("a provider written by an older version is detected and rewritten", async () => {
  const s = settings({ models: ["claude-opus-5-5"] });
  const old = { ...claudeTarget.providerConfig(s, s.models), command: ["claude", "--settings", "{}"] };
  delete old.options;
  const paseo = fakePaseo({ "claude-vertex": old });
  const off = { ...s, targets: { ...s.targets, opencode: { ...s.targets.opencode, enabled: false } } };
  assert.equal(await needsApply(paseo, off), true);
  await apply(paseo, off);
  assert.deepEqual(paseo.state.providers["claude-vertex"].command, ["claude"]);
  assert.equal(await needsApply(paseo, off), false, "nothing left to do once rewritten");
});

test("Claude (Vertex) keeps the base claude provider's options and merges its settings under the layer", () => {
  const layer = { env: { CLAUDE_CODE_USE_VERTEX: "1" }, modelOverrides: { a: "a" } };
  const base = { sandbox: { enabled: true }, allowedTools: ["Read"], extraArgs: { settings: JSON.stringify({ env: { MINE: "1", CLAUDE_CODE_USE_VERTEX: "0" }, permissions: { allow: ["Bash"] } }), verbose: null } };
  const out = claudeOptions(layer, base);
  assert.deepEqual(out.sandbox, { enabled: true });
  assert.deepEqual(out.allowedTools, ["Read"]);
  assert.equal(out.extraArgs.verbose, null);
  const merged = JSON.parse(out.extraArgs.settings);
  assert.equal(merged.env.CLAUDE_CODE_USE_VERTEX, "1", "the layer wins");
  assert.equal(merged.env.MINE, "1");
  assert.deepEqual(merged.permissions, { allow: ["Bash"] });
  const fromPath = claudeOptions(layer, { extraArgs: { settings: "~/my-settings.json" } });
  assert.deepEqual(JSON.parse(fromPath.extraArgs.settings).env, layer.env, "a settings file path is not merged");
});

test("after a save, rejected or half-typed fields stay marked as edited", async () => {
  const { stillTouched } = await import("./shared/draft.ts");
  const values = settings();
  const d = { ...draftOf(values), touched: ["project", "modelLabel", "claude.label"] };
  d.project = "my-p";
  d.modelLabel = "vertex-{id}";
  d.targets.claude.label = "";
  assert.deepEqual(stillTouched(d, values), ["project", "claude.label"], "the saved modelLabel text is settled; the half-typed project and emptied label are not");
});

test("Vertex hosts follow Google's SDKs, multi-regions included", async () => {
  const { vertexHost, anthropicBaseURL } = await import("./shared/vertex.ts");
  assert.equal(vertexHost("global"), "aiplatform.googleapis.com");
  assert.equal(vertexHost("us"), "aiplatform.us.rep.googleapis.com");
  assert.equal(vertexHost("eu"), "aiplatform.eu.rep.googleapis.com");
  assert.equal(vertexHost("us-east5"), "us-east5-aiplatform.googleapis.com");
  assert.throws(() => vertexHost("evil.example/x?"));
  assert.equal(anthropicBaseURL("demo-project", "eu"), "https://aiplatform.eu.rep.googleapis.com/v1/projects/demo-project/locations/eu/publishers/anthropic/models");
});

test("OpenCode's providers are pinned to the configured project, whatever the daemon's environment says", () => {
  // OpenCode's loader otherwise builds the Claude URL from GOOGLE_CLOUD_PROJECT when
  // GOOGLE_CLOUD_LOCATION is us or eu, and that URL wins over the configured project.
  const s = settings({ project: "my-project", region: "global", models: ["claude-haiku-5-5", "gemini-4-argon"] });
  const cfg = openCodeConfig(s, s.models);
  assert.equal(cfg.provider["google-vertex-anthropic"].options.baseURL, "https://aiplatform.googleapis.com/v1/projects/my-project/locations/global/publishers/anthropic/models");
  assert.equal(cfg.provider["google-vertex-anthropic"].options.apiKey, undefined);
  // A baseURL here would replace OpenCode's partner-model URL template.
  assert.equal(cfg.provider["google-vertex"].options.baseURL, undefined, "partner-model URLs come from OpenCode's own template");
  // An empty key stops the SDK from reading GOOGLE_VERTEX_API_KEY and billing the key's project.
  assert.equal(cfg.provider["google-vertex"].options.apiKey, "");
  const us = openCodeConfig(settings({ project: "my-project", region: "us", models: ["claude-haiku-5-5"] }), ["claude-haiku-5-5"]);
  assert.deepEqual(us.provider["google-vertex-anthropic"].options, {
    project: "my-project",
    location: "us",
    baseURL: "https://aiplatform.us.rep.googleapis.com/v1/projects/my-project/locations/us/publishers/anthropic/models",
  });
});

test("the save queue uses the newest cached settings, falling back to the screen's copy", async () => {
  const { newestSettings } = await import("./shared/draft.ts");
  const fallback = { values: settings({ project: "old-project" }), revision: "r1" };
  const cached = { status: "ready", revision: "r2", values: { project: "new-project" } };
  const out = newestSettings(cached, fallback);
  assert.equal(out.revision, "r2");
  assert.equal(out.values.project, "new-project");
  assert.equal(out.values.region, "global", "defaults filled in");
  assert.equal(newestSettings(undefined, fallback), fallback);
  assert.equal(newestSettings({ revision: "r3", values: { families: "not an array" } }, fallback), fallback);
});

test("a rewrite drops keys the new entry no longer has, and keeps metadataGeneration", async () => {
  const s = settings({ models: ["claude-haiku-5-5"], targets: { opencode: { enabled: false } } });
  const fresh = fakePaseo();
  await apply(fresh, s);
  const wanted = structuredClone(fresh.state.providers["claude-vertex"]);
  // The same entry with a hand-added env block and a base option the user has since removed.
  const stale = { ...structuredClone(wanted), env: { CLAUDE_CODE_USE_BEDROCK: "1" } };
  stale.options = { ...stale.options, sandbox: { enabled: true } };
  const metadataGeneration = { providers: [{ provider: "claude-vertex", model: "claude-haiku-5-5" }], instructions: "keep" };
  const paseo = fakePaseo({ "claude-vertex": stale }, { metadataGeneration });
  assert.equal(await needsApply(paseo, s), true);
  assert.equal((await apply(paseo, s)).ok, true);
  assert.deepEqual(paseo.state.providers["claude-vertex"], wanted, "no env, no sandbox");
  assert.deepEqual(paseo.state.metadataGeneration, metadataGeneration, "put back after the removal");
  assert.equal(await needsApply(paseo, s), false, "no endless rewrites");
  // An entry that only lacks keys is patched in place, without a removal.
  const plain = fakePaseo({ "claude-vertex": { ...structuredClone(wanted), models: [] } });
  await apply(plain, s);
  assert.equal(plain.state.patches.length, 1);
  assert.equal(plain.state.patches[0].removeProviders, undefined);
});

test("the automatic rewrites never remove another install's providers", async () => {
  const s = settings({ models: ["claude-haiku-5-5"], targets: { opencode: { enabled: false } } });
  const other = { extends: "claude", label: "Claude (Vertex dev)", description: `${MANAGED_MARKER}. Vertex AI, project other-project, region global.` };
  const legacy = { extends: "claude", description: `${OLD_MARKER}. x` };
  const paseo = fakePaseo({ "claude-vertex-dev": other, "old-vertex": legacy });
  const { handlers } = plugin(ready(s));
  const { statusRpc, applyRpc } = await import("./shared/rpc.ts");
  await handlers.get(statusRpc)({}, { paseo });
  assert.ok(paseo.state.providers["claude-vertex"], "its own provider is written");
  assert.deepEqual(paseo.state.providers["claude-vertex-dev"], other, "the other install's provider stays");
  assert.equal(paseo.state.providers["old-vertex"], undefined, "a legacy entry is still removed");
  await handlers.get(applyRpc)({ renamed: ["claude-vertex-dev"] }, { paseo });
  assert.equal(paseo.state.providers["claude-vertex-dev"], undefined, "a save removes the ID it replaced");
  const swept = fakePaseo({ "claude-vertex-dev": other });
  await handlers.get(applyRpc)({ sweep: true }, { paseo: swept });
  assert.equal(swept.state.providers["claude-vertex-dev"], undefined, "the Apply button sweeps");
});

test("queued applies write the newest settings, whatever order their reads finish in", async () => {
  const { applyRpc } = await import("./shared/rpc.ts");
  let current = settings({ models: ["claude-opus-5-5"], targets: { opencode: { enabled: false } } });
  const { handlers } = plugin(async () => ({ status: "ready", revision: "1", values: current }));
  // The first apply's provider list is slow; the user saves again meanwhile.
  const paseo = fakePaseo({}, { listDelays: [60, 0] });
  const first = handlers.get(applyRpc)({}, { paseo });
  current = settings({ models: ["claude-haiku-5-5"], targets: { opencode: { enabled: false } } });
  const second = handlers.get(applyRpc)({}, { paseo });
  await Promise.all([first, second]);
  assert.deepEqual(paseo.state.providers["claude-vertex"].models.map((m) => m.id), ["claude-haiku-5-5"]);
});

test("the launch hook never blocks an agent on another provider", async () => {
  const s = settings({ models: ["claude-haiku-5-5"] });
  const broken = plugin(async () => {
    throw new Error("settings unreadable");
  });
  assert.equal(await broken.hooks["agent.open.before"]({ request: { provider: "codex", env: {} } }, { paseo: fakePaseo() }), undefined);
  const { hooks } = plugin(ready(s));
  const failing = fakePaseo({}, { failGet: true });
  assert.equal(await hooks["agent.open.before"]({ request: { provider: "codex", env: {} } }, { paseo: failing }), undefined, "no config read for others");
  await assert.rejects(hooks["agent.open.before"]({ request: { provider: "claude-vertex", env: {} } }, { paseo: failing }), "its own agents do not start without their launch variables");
});

test("an invalid saved project or model ID never reaches a provider", async () => {
  const bad = settings({ project: "projects/other-project", models: ["claude-haiku-5-5"] });
  const paseo = fakePaseo({ "claude-vertex": { extends: "claude", description: `${MANAGED_MARKER}. x` } });
  const result = await apply(paseo, bad);
  assert.equal(paseo.state.providers["claude-vertex"], undefined, "removed, never written for that project");
  assert.ok(result.notes.some((n) => n.includes("no valid project")));
  const s = settings({ models: ["claude-haiku-5-5", "claude-x/../../projects/other/models/y"] });
  const clean = fakePaseo();
  await apply(clean, s);
  assert.deepEqual(clean.state.providers["claude-vertex"].models.map((m) => m.id), ["claude-haiku-5-5"]);
  assert.ok(!JSON.stringify(clean.state.providers["opencode-vertex"]).includes(".."));
});

test("probes past the deadline are reported as not checked, once, and 403 and 429 are classified", async () => {
  const { probeAll } = await import("./server/gcp.ts");
  const out = await probeAll("demo-project", "global", ["claude-haiku-5-5"], Date.now());
  assert.equal(out[0].kind, "error");
  assert.equal(out[0].status, 0);
  assert.equal(out[0].detail, "discovery ran out of time; discover fewer families");
  assert.deepEqual(classify(403, { error: { message: "Permission denied on resource. More" } }), ["denied", "permission denied: Permission denied on resource"]);
  assert.deepEqual(classify(429, {}), ["error", "quota or rate limit"]);
});

test("the project and region are saved only on purpose, and only as a real location", async () => {
  const { LOCATION, placeEdited } = await import("./shared/draft.ts");
  for (const ok of ["global", "us", "eu", "us-east5", "europe-west4", "northamerica-northeast1"]) assert.ok(LOCATION.test(ok), ok);
  for (const half of ["u", "us-", "us-e", "us-east", "europe west4"]) assert.ok(!LOCATION.test(half), half);
  const values = settings({ project: "acme-dev", region: "global" });
  const d = draftOf(values);
  d.project = "acme-dev-sandbox";
  d.region = "us-east5";
  d.touched = ["project", "region"];
  // A pause while typing ("acme-dev" is a real project too) must not point the providers anywhere.
  assert.equal(fromDraft(values, d, { place: false }).project, "acme-dev");
  assert.equal(fromDraft(values, d, { place: false }).region, "global");
  assert.equal(placeEdited(d, values), true);
  assert.equal(fromDraft(values, d, { place: true }).project, "acme-dev-sandbox");
  assert.equal(fromDraft(values, d, { place: true }).region, "us-east5");
  d.region = "us-e";
  assert.equal(fromDraft(values, d, { place: true }).region, "global", "a half-typed region is never used");
  const done = draftOf(values);
  done.region = " GLOBAL ";
  done.touched = ["region"];
  assert.equal(placeEdited(done, values), false, "text that saves as the stored value waits for nothing");
});

test("a re-sync keeps text that already saves as the stored value", () => {
  const values = settings();
  const d = draftOf(values);
  d.targets.claude.label = `${values.targets.claude.label} `; // a trailing space while typing on
  d.touched = [];
  assert.equal(refreshDraft(d, values).targets.claude.label, `${values.targets.claude.label} `);
  const elsewhere = settings({ targets: { claude: { label: "Renamed elsewhere" } } });
  assert.equal(refreshDraft(d, elsewhere).targets.claude.label, "Renamed elsewhere", "a real change still arrives");
});

test("keys Paseo's own app writes into a provider survive every rewrite", async () => {
  const s = settings({ models: ["claude-haiku-5-5"], targets: { opencode: { enabled: false } } });
  const fresh = fakePaseo();
  await apply(fresh, s);
  const wanted = structuredClone(fresh.state.providers["claude-vertex"]);
  // Switched off and trimmed in Paseo's settings, and stale (a hand-added env block).
  const owned = { enabled: false, shownModels: ["claude-haiku-5-5"], paseoTools: { enabled: false } };
  const paseo = fakePaseo({ "claude-vertex": { ...structuredClone(wanted), ...owned, env: { X: "1" } } });
  await apply(paseo, s);
  assert.deepEqual(paseo.state.providers["claude-vertex"], { ...wanted, ...owned }, "Paseo's keys kept, env dropped");
  assert.equal(await needsApply(paseo, s), false, "Paseo's keys alone never cause a rewrite");
});

test("a refused rewrite puts back the entry and metadataGeneration", async () => {
  const s = settings({ models: ["claude-haiku-5-5"], targets: { opencode: { enabled: false } } });
  const stale = { extends: "claude", label: "Claude (Vertex)", description: `${MANAGED_MARKER}. old`, env: { X: "1" } };
  const metadataGeneration = { providers: [{ provider: "claude-vertex" }] };
  // The removal goes through, the write after it is refused.
  const paseo = fakePaseo({ "claude-vertex": stale }, { metadataGeneration, failPatch: (patch, n) => n === 1 && !!patch.providers?.["claude-vertex"]?.models });
  const result = await apply(paseo, s);
  assert.equal(result.ok, false);
  assert.deepEqual(paseo.state.providers["claude-vertex"], stale);
  assert.deepEqual(paseo.state.metadataGeneration, metadataGeneration);
});

test("agent opens and a status call with nothing to rewrite never queue behind each other", async () => {
  const { statusRpc } = await import("./shared/rpc.ts");
  const s = settings({ models: ["claude-haiku-5-5"], targets: { opencode: { enabled: false } } });
  const written = fakePaseo();
  await apply(written, s);
  // Every provider-list lookup takes 150 ms; five agents open at once, then the screen asks.
  const paseo = fakePaseo(written.state.providers, { listDelay: 150 });
  const { hooks, handlers } = plugin(ready(s));
  // The hooks return once their background rewrite check has started.
  await Promise.all(Array.from({ length: 5 }, () => hooks["agent.open.before"]({ request: { provider: "claude-vertex", env: {} } }, { paseo })));
  const started = Date.now();
  await handlers.get(statusRpc)({}, { paseo });
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 600, `status answered after ${elapsed} ms; behind five queued checks it takes 900 ms or more`);
  await new Promise((resolve) => setTimeout(resolve, 200)); // let the background checks finish
  assert.equal(paseo.state.patches.length, 0, "nothing rewritten");
});

test("OpenCode's variants are read from its model listing", async () => {
  const { parseVariants } = await import("./server/opencode-variants.ts");
  const listing = [
    "google-vertex-anthropic/claude-sonnet-5-5@default",
    "{",
    '  "id": "claude-sonnet-5-5@default",',
    '  "providerID": "google-vertex-anthropic",',
    '  "variants": { "low": { "effort": "low" }, "max": { "effort": "max" }, "xhigh": { "disabled": true }, "default": {}, "constructor": {}, " high": {}, "": {} }',
    "}",
    "some warning OpenCode printed",
    "{",
    "google-vertex/xai/grok-4.20-reasoning",
    "{",
    '  "id": "xai/grok-4.20-reasoning",',
    '  "providerID": "google-vertex",',
    '  "variants": {}',
    "}",
    "{ not json",
  ].join("\n");
  const variants = parseVariants(listing);
  assert.deepEqual(variants.get("google-vertex-anthropic/claude-sonnet-5-5@default"), ["low", "max", "constructor"], "disabled, \"default\", empty and padded names are left out");
  assert.deepEqual(parseVariants(listing.replaceAll("\n", "\r\n")), variants, "Windows line endings");
  assert.deepEqual(variants.get("google-vertex/xai/grok-4.20-reasoning"), []);
  assert.equal(variants.size, 2, "a stray \"{\" line hides nothing");
});

const listingOf = (models) =>
  models.map(([provider, id, variants]) => [`${provider}/${id}`, "{", `  "id": "${id}",`, `  "providerID": "${provider}",`, `  "variants": ${JSON.stringify(Object.fromEntries(variants.map((v) => [v, {}])))}`, "}"].join("\n")).join("\n");

test("the variant source caches per command, says when a listing is due, and keeps the last good one", async () => {
  const { createVariantSource } = await import("./server/opencode-variants.ts");
  let now = 1_000_000;
  const runs = [];
  let answer = async () => listingOf([["google-vertex", "gemini-4-neon", ["low", "high"]]]);
  const source = createVariantSource(async (command, args, env) => {
    runs.push(command);
    assert.deepEqual(args, ["models", "--verbose"]);
    assert.equal(env.OPENCODE_CONFIG_CONTENT, "{\"inline\":1}", "OpenCode sees the plugin's config, as an agent does");
    return answer(command);
  }, () => now);
  const neon = ["google-vertex/gemini-4-neon"];
  assert.equal(source.cached("opencode", neon).due, true, "nothing listed yet");
  assert.equal(source.hasListed("opencode"), false);
  const first = await source.list("opencode", "{\"inline\":1}", neon);
  assert.deepEqual(first.variants.get("google-vertex/gemini-4-neon"), ["low", "high"]);
  assert.equal(source.hasListed("opencode"), true);
  assert.deepEqual(source.cached("opencode", neon), { variants: first.variants, due: false });
  assert.equal(source.cached("opencode", ["google-vertex/unknown"]).due, true, "a model it was not asked about makes it due");
  now += 61 * 60_000;
  assert.equal(source.cached("opencode", neon).due, true, "an hour later it is due again");
  // A failure keeps the last good listing, says why while it is the latest word, and is not due again for five minutes.
  answer = async () => {
    throw new Error("exit code 1");
  };
  const failed = await source.list("opencode", "{\"inline\":1}", neon);
  assert.deepEqual(failed.variants.get("google-vertex/gemini-4-neon"), ["low", "high"]);
  assert.match(failed.note, /exit code 1/);
  now += 60_000;
  const after = source.cached("opencode", neon);
  assert.match(after.note, /exit code 1/, "the note stays while the failure is newer than the last good listing");
  assert.equal(after.due, false);
  assert.ok(after.variants, "the last good listing is still there");
  now += 5 * 60_000;
  assert.equal(source.cached("opencode", neon).due, true, "due again after five minutes");
  answer = async () => listingOf([["google-vertex", "gemini-4-neon", ["low", "high"]]]);
  await source.list("opencode", "{\"inline\":1}", neon);
  assert.equal(source.cached("opencode", neon).note, undefined, "recovered: no note");
  // Another command starts from nothing, and only the last command's listing is kept.
  await source.list("/other/opencode", "{\"inline\":1}", neon);
  assert.equal(source.hasListed("opencode"), false);
  assert.equal(source.hasListed("/other/opencode"), true);
  // An empty listing is a failure, not "no variants anywhere".
  answer = async () => "nothing here";
  const empty = await source.list("/third", "{\"inline\":1}", neon);
  assert.equal(empty.variants, null);
  assert.match(empty.note, /listed no models/);
  // A listing in progress is shared for the same command and config, never with a forced one or another command.
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  answer = async (command) => {
    await gate;
    return command === "/old" ? Promise.reject(new Error("spawn /old ENOENT")) : listingOf([["google-vertex", "gemini-4-neon", ["low"]]]);
  };
  const before = runs.length;
  const a = source.list("/old", "{\"inline\":1}", neon);
  const b = source.list("/old", "{\"inline\":1}", neon);
  const c = source.list("/old", "{\"inline\":1}", neon, { force: true });
  const d = source.list("/new", "{\"inline\":1}", neon);
  release();
  await Promise.all([a, b, c, d]);
  assert.equal(runs.length - before, 3, "a and b shared one run; the forced one and the other command ran their own");
  assert.equal((await d).note, undefined, "the new command's listing is its own");
});
test("the listing runner stops a hung command and its children at the deadline", { skip: process.platform === "win32" }, async () => {
  const { runListing } = await import("./server/opencode-variants.ts");
  const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "vertex-ai-runner-"));
  const pids = join(dir, "pids");
  // A parent that starts a child, writes both PIDs, then both ignore SIGTERM and hang.
  const script = `const fs=require('fs');process.on('SIGTERM',()=>{});const c=require('child_process').spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setTimeout(()=>{},60000)"],{stdio:'ignore'});fs.writeFileSync(${JSON.stringify(pids)},process.pid+' '+c.pid);setTimeout(()=>{},60000)`;
  const started = Date.now();
  let error;
  try {
    await runListing(process.execPath, ["-e", script], process.env, 1500);
  } catch (e) {
    error = e;
  }
  assert.match(String(error), /no answer within 1.5 s/);
  assert.ok(Date.now() - started < 3000, "settles at the deadline, whatever the process does");
  await new Promise((resolve) => setTimeout(resolve, 1800)); // SIGTERM, then SIGKILL a second later
  const alive = readFileSync(pids, "utf8").split(" ").map(Number).filter((pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  });
  rmSync(dir, { recursive: true, force: true });
  assert.deepEqual(alive, [], "neither the command nor its child is left running");
  assert.equal(await runListing(process.execPath, ["-e", "console.log('ok')"], process.env, 5000), "ok\n");
  await assert.rejects(runListing(process.execPath, ["-e", "process.exit(3)"], process.env, 5000), /exit code 3/);
});
test("OpenCode (Vertex) models carry OpenCode's effort levels, and only those", async () => {
  const s = settings({ models: ["claude-sonnet-5-5", "gemini-4-neon", "xai/grok-4.20-reasoning"], targets: { claude: { enabled: false } } });
  const variants = new Map([
    ["google-vertex-anthropic/claude-sonnet-5-5@default", ["low", "medium", "high", "xhigh", "max"]],
    ["google-vertex/gemini-4-neon", ["low", "high"]],
    ["google-vertex/xai/grok-4.20-reasoning", []],
  ]);
  const paseo = fakePaseo();
  await apply(paseo, s, undefined, "all", variants);
  const models = Object.fromEntries(paseo.state.providers["opencode-vertex"].models.map((m) => [m.id, m.thinkingOptions]));
  assert.deepEqual(models["google-vertex-anthropic/claude-sonnet-5-5@default"].map((o) => o.id), ["default", "low", "medium", "high", "xhigh", "max"]);
  assert.deepEqual(models["google-vertex-anthropic/claude-sonnet-5-5@default"][0], { id: "default", label: "Default", isDefault: true });
  assert.equal(models["google-vertex-anthropic/claude-sonnet-5-5@default"][4].label, "Extra high");
  assert.deepEqual(models["google-vertex/gemini-4-neon"].map((o) => o.id), ["default", "low", "high"]);
  assert.equal(models["google-vertex/xai/grok-4.20-reasoning"], undefined, "no picker without variants");
  assert.equal(await needsApply(paseo, s, undefined, [], variants), false, "the same variants rewrite nothing");
  assert.equal(await needsApply(paseo, s, undefined, [], new Map([...variants, ["google-vertex/gemini-4-neon", ["low"]]])), true);
  // The status heal writes them too.
  const { statusRpc } = await import("./shared/rpc.ts");
  const { handlers } = plugin(ready(s), variants);
  const healed = fakePaseo();
  await handlers.get(statusRpc)({}, { paseo: healed });
  assert.ok(healed.state.providers["opencode-vertex"].models[0].thinkingOptions);
});

test("odd variant names still give Paseo valid effort options", async () => {
  const { thinkingOptions } = await import("./server/targets/opencode.ts");
  const options = thinkingOptions(["constructor", "toString", "high"]);
  assert.deepEqual(options.map((o) => typeof o.label), ["string", "string", "string", "string"]);
  assert.equal(options[1].label, "Constructor");
  const { ProviderOverridesSchema } = await import("@getpaseo/protocol/provider-config");
  const s = settings({ models: ["gemini-4-neon"], targets: { claude: { enabled: false } } });
  const entry = openCodeTarget.providerConfig(s, ["gemini-4-neon"], undefined, new Map([["google-vertex/gemini-4-neon", ["constructor", "high"]]]));
  assert.equal(ProviderOverridesSchema.safeParse({ "opencode-vertex": entry }).success, true, "Paseo's schema accepts the entry");
});

test("effort levels reach an entry written by 0.1.3, survive a failed listing, and the reason is shown", async () => {
  const { statusRpc, applyRpc } = await import("./shared/rpc.ts");
  const s = settings({ models: ["gemini-4-neon"], targets: { claude: { enabled: false } } });
  const variants = new Map([["google-vertex/gemini-4-neon", ["low", "high"]]]);
  const old = fakePaseo();
  await apply(old, s); // as 0.1.3 wrote it: no thinkingOptions
  await plugin(ready(s), variants).handlers.get(statusRpc)({}, { paseo: old });
  assert.deepEqual(old.state.providers["opencode-vertex"].models[0].thinkingOptions.map((o) => o.id), ["default", "low", "high"], "the heal adds them");
  // OpenCode now fails: the entry keeps its levels, and the status and Apply say why.
  const note = "OpenCode did not list its effort levels (spawn opencode ENOENT); OpenCode (Vertex) models keep the effort levels they had, if any.";
  const failing = plugin(ready(s), null, fakeSource({ variants: null, note }));
  const patchesBefore = old.state.patches.length;
  const status = await failing.handlers.get(statusRpc)({}, { paseo: old });
  assert.equal(old.state.patches.length, patchesBefore, "nothing stripped or rewritten");
  assert.ok(old.state.providers["opencode-vertex"].models[0].thinkingOptions, "levels kept");
  assert.ok(status.lastApply.includes(note), "the Status card says why");
  const applied = await failing.handlers.get(applyRpc)({ sweep: true }, { paseo: old });
  assert.ok(applied.notes.includes(note), "Apply says why too");
  // With the OpenCode target off, there is nothing to say.
  const off = settings({ models: ["gemini-4-neon"], targets: { claude: { enabled: false }, opencode: { enabled: false } } });
  const quiet = await plugin(ready(off), null, fakeSource({ variants: null, note })).handlers.get(statusRpc)({}, { paseo: fakePaseo() });
  assert.ok(!quiet.lastApply.includes(note));
});

test("only Apply waits for a listing, and a save never runs a command OpenCode has not answered for", async () => {
  const { statusRpc, applyRpc } = await import("./shared/rpc.ts");
  const variants = new Map([["google-vertex/gemini-4-neon", ["low", "high"]]]);
  const typed = settings({ models: ["gemini-4-neon"], targets: { claude: { enabled: false }, opencode: { command: "open" } } });
  // Half-typed "open": due, never listed. Saves and the status must not run it.
  const unknown = fakeSource({ due: true, listed: false });
  const p1 = plugin(ready(typed), null, unknown);
  await p1.handlers.get(applyRpc)({}, { paseo: fakePaseo() });
  const status = await p1.handlers.get(statusRpc)({}, { paseo: fakePaseo() });
  assert.deepEqual(unknown.calls, [], "nothing run");
  assert.ok(status.lastApply.some((n) => n.includes('"open"') && n.includes("Apply")), "the status says when it will be read");
  // Apply runs it, forced, and waits for it.
  await p1.handlers.get(applyRpc)({ sweep: true }, { paseo: fakePaseo() });
  assert.deepEqual(unknown.calls, [{ command: "open", force: true }]);
  // An agent opening on the provider runs the saved command: Paseo is about to run it anyway.
  const agentSource = fakeSource({ due: true, listed: false });
  const p2 = plugin(ready(typed), null, agentSource);
  const managed = fakePaseo();
  await apply(managed, typed);
  await p2.hooks["agent.open.before"]({ request: { provider: "opencode-vertex", env: {} } }, { paseo: managed });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(agentSource.calls, [{ command: "open", force: false }]);
  // The default command may be listed in the background on a save; the providers are rewritten when it finishes.
  const plain = settings({ models: ["gemini-4-neon"], targets: { claude: { enabled: false } } });
  let cachedNow = null;
  const background = {
    calls: [],
    cached: () => ({ variants: cachedNow, due: cachedNow === null }),
    list: async (command, inlineConfig, wanted, opts = {}) => {
      background.calls.push({ command, force: !!opts.force });
      cachedNow = variants;
      return { variants };
    },
    hasListed: () => false,
  };
  const p3 = plugin(ready(plain), null, background);
  const paseo = fakePaseo();
  const saved = await p3.handlers.get(applyRpc)({}, { paseo });
  assert.equal(saved.ok, true, "the save did not wait");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(background.calls, [{ command: "opencode", force: false }]);
  assert.deepEqual(paseo.state.providers["opencode-vertex"].models[0].thinkingOptions.map((o) => o.id), ["default", "low", "high"], "written once the listing finished");
});

test("Claude Code versions compare numerically", () => {
  assert.deepEqual(parseVersion("2.1.356 (Claude Code)"), [2, 1, 356]);
  assert.equal(parseVersion("command not found"), null);
  assert.equal(older([2, 1, 99], [2, 1, 341]), true, "99 < 341, not as text");
  assert.equal(older([2, 1, 341], [2, 1, 341]), false);
  assert.equal(older([2, 2, 0], [2, 1, 341]), false);
  assert.equal(older([1, 9, 999], [2, 0, 0]), true);
});

test("the executable scan finds model IDs across chunk boundaries and needs the marker", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vertex-cc-"));
  const file = join(dir, "claude");
  // The reader uses 4 MiB chunks; put one ID across the first boundary.
  const id = "claude-sonnet-5-6";
  const big = Buffer.alloc((4 << 20) + 1024, 0x2e);
  big.write(id, (4 << 20) - 7, "latin1");
  big.write(MARKER, 100, "latin1");
  await writeFile(file, big);
  assert.deepEqual([...(await scanFile(file, [id, "claude-opus-9-9"]))], [id]);
  // The marker is a model too: asked for, it is reported like any other.
  assert.deepEqual([...(await scanFile(file, [MARKER]))], [MARKER]);
  // A shorter ID inside a longer one is not found; a dated or Vertex-dated form, or a quoted one, is.
  const ids = join(dir, "ids");
  await writeFile(ids, `${MARKER}\0"claude-opus-5-5"\0claude-sonnet-4-5-20250929\0claude-haiku-4-5@20251001\0`);
  assert.deepEqual([...(await scanFile(ids, ["claude-opus-5", "claude-opus-5-5", "claude-sonnet-4-5", "claude-haiku-4-5"]))].sort(), ["claude-haiku-4-5", "claude-opus-5-5", "claude-sonnet-4-5"]);
  // An ID at the very end of the file, with no bytes after it, counts.
  const atEnd = join(dir, "end");
  await writeFile(atEnd, `${MARKER} claude-sonnet-5-6`);
  assert.deepEqual([...(await scanFile(atEnd, ["claude-sonnet-5-6"]))], ["claude-sonnet-5-6"]);
  // A longer ID straddling a chunk boundary does not make the shorter one count.
  const straddle = Buffer.alloc((4 << 20) + 1024, 0x2e);
  straddle.write(MARKER, 100, "latin1");
  straddle.write("claude-opus-5-5", (4 << 20) - "claude-opus-5".length, "latin1");
  const straddleFile = join(dir, "straddle");
  await writeFile(straddleFile, straddle);
  assert.deepEqual([...(await scanFile(straddleFile, ["claude-opus-5", "claude-opus-5-5"]))], ["claude-opus-5-5"]);
  const wrapper = join(dir, "wrapper");
  await writeFile(wrapper, `#!/bin/sh\nexec claude --model ${id} "$@"\n`);
  assert.equal(await scanFile(wrapper, [id]), null, "a file without the marker is not Claude Code: nothing reported missing");
});

test("a command is found on PATH through symlinks, and its fingerprint changes with the file", async () => {
  const { symlink, mkdir } = await import("node:fs/promises");
  const dir = await mkdtemp(join(tmpdir(), "vertex-path-"));
  await mkdir(join(dir, "bin"));
  await writeFile(join(dir, "v1"), "one");
  await writeFile(join(dir, "v2"), "two!");
  await symlink(join(dir, "v1"), join(dir, "bin", "claude-test"));
  const PATH = process.env.PATH;
  process.env.PATH = `/nonexistent:${join(dir, "bin")}`;
  try {
    const first = locate("claude-test");
    assert.ok(first.path.endsWith("v1"));
    const { rm } = await import("node:fs/promises");
    await rm(join(dir, "bin", "claude-test"));
    await symlink(join(dir, "v2"), join(dir, "bin", "claude-test")); // what `claude update` does
    assert.notEqual(locate("claude-test").fingerprint, first.fingerprint);
    assert.equal(locate("no-such-command-zz9"), null);
    assert.ok(locate(join(dir, "v1")).path.endsWith("v1"), "a path works too");
  } finally {
    process.env.PATH = PATH;
  }
});

test("the Claude Code check says when an update is needed, and caches until the executable changes", async () => {
  let version = "2.1.347 (Claude Code)";
  let fingerprint = "a";
  let now = 0;
  const runs = [];
  const source = createClaudeCodeSource({
    run: async (command, args) => {
      runs.push([command, ...args]);
      if (command === "missing") throw new Error("spawn missing ENOENT");
      return version;
    },
    find: (command) => (command === "missing" ? null : { path: "/x/claude", fingerprint }),
    scan: async (_file, ids) => new Set(ids.filter((id) => id !== "claude-sonnet-5-6" || version.startsWith("2.1.356"))),
    clock: () => now,
  });
  const models = ["claude-opus-5-5", "claude-sonnet-5-6"];
  assert.deepEqual(source.cached("claude", models), { notes: null, due: true });
  const first = await source.check("claude", models);
  assert.equal(first.notes.length, 1);
  assert.match(first.notes[0], /Claude Code 2\.1\.347 does not know claude-sonnet-5-6 yet/);
  assert.match(first.notes[0], /`claude update`/);
  assert.deepEqual(runs, [["claude", "--version"]]);
  assert.equal(source.hasChecked("claude"), true);
  assert.deepEqual(source.cached("claude", models), { notes: first.notes, due: false });
  now = 11 * 60_000;
  assert.equal(source.cached("claude", models).due, true, "due again after ten minutes");
  now = 0;
  // `claude update`: a new executable behind the same command makes the check due at once.
  version = "2.1.356 (Claude Code)";
  fingerprint = "b";
  assert.deepEqual(source.cached("claude", models), { notes: null, due: true });
  assert.deepEqual((await source.check("claude", models)).notes, [], "nothing to say once it is new enough");
  assert.equal(source.cached("claude", ["claude-opus-5-5"]).due, true, "other models: due");
  // Older than the routing was checked with.
  version = "2.1.300 (Claude Code)";
  fingerprint = "c";
  const old = await source.check("claude", ["claude-opus-5-5"]);
  assert.ok(old.notes.some((n) => n.includes(`older than ${MIN_CLAUDE_CODE}`)));
  // Not installed.
  const missing = await source.check("missing", models);
  assert.match(missing.notes[0], /"missing --version" failed \(spawn missing ENOENT\)/);
  assert.equal(source.hasChecked("missing"), false);
});

test("the Claude Code check names a custom command, survives a failing scan, joins or forces, and keeps the newest result", async () => {
  let releaseSlow;
  const slowGate = new Promise((resolve) => { releaseSlow = resolve; });
  let now = 0;
  let scans = 0;
  let version = "2.1.347";
  const source = createClaudeCodeSource({
    run: async (command) => {
      if (command === "slow") {
        await slowGate;
        throw new Error("no answer within 5 s");
      }
      return version;
    },
    find: (command) => ({ path: `/x/${command}`, fingerprint: command }),
    scan: async (file, ids) => {
      scans++;
      if (file === "/x/broken") throw new Error("EACCES");
      return new Set(ids.filter((id) => id !== "claude-sonnet-5-6"));
    },
    clock: () => now,
  });
  const custom = await source.check("my-claude", ["claude-sonnet-5-6"]);
  assert.match(custom.notes[0], /Update the Claude Code that "my-claude" runs/);
  assert.deepEqual((await source.check("broken", ["claude-sonnet-5-6"])).notes, [], "a failing scan reports no model missing");
  // A second check while one runs joins it; a forced one starts its own.
  scans = 0;
  const a = source.check("claude", ["claude-sonnet-5-6"]);
  const b = source.check("claude", ["claude-sonnet-5-6"]);
  const c = source.check("claude", ["claude-sonnet-5-6"], { force: true });
  assert.equal(a, b, "joined");
  assert.notEqual(a, c, "forced");
  await Promise.all([a, c]);
  assert.equal(scans, 2);
  // An older, slower check finishing last does not replace a newer result.
  now = 1;
  const old = source.check("slow", ["claude-sonnet-5-6"]);
  now = 2;
  version = "2.1.356";
  await source.check("slow-fixed", ["claude-sonnet-5-6"]); // a newer check, finished first
  releaseSlow();
  await old;
  assert.deepEqual(source.cached("slow-fixed", ["claude-sonnet-5-6"]).notes?.length, 1, "the newer result stays cached");
  assert.equal(source.cached("slow", ["claude-sonnet-5-6"]).notes, null, "the older one was not cached over it");
});

test("the Status card and Apply say when Claude Code needs an update, and a save never runs an unknown command", async () => {
  const { statusRpc, applyRpc } = await import("./shared/rpc.ts");
  const note = "Claude (Vertex): Claude Code 2.1.347 does not know claude-sonnet-5-6 yet; it still runs it, but as an unknown model. Update it with `claude update`, then press Apply.";
  const s = settings({ models: ["claude-opus-5-5", "claude-sonnet-5-6"], targets: { opencode: { enabled: false } } });
  // The status waits for a due check of the default command.
  const due = fakeClaudeCode({ notes: [note], due: true });
  const status = await plugin(ready(s), null, fakeSource(), due).handlers.get(statusRpc)({}, { paseo: fakePaseo() });
  assert.ok(status.lastApply.includes(note), "the Status card says it");
  assert.deepEqual(due.calls, [{ command: "claude", models: ["claude-opus-5-5", "claude-sonnet-5-6"], force: false }]);
  // A save waits for a due check too: the screen shows a save's notes in place of the status's.
  const onSave = fakeClaudeCode({ notes: [note], due: true });
  const savedNotes = await plugin(ready(s), null, fakeSource(), onSave).handlers.get(applyRpc)({}, { paseo: fakePaseo() });
  assert.ok(savedNotes.notes.includes(note), "a save that changed the models says it");
  // A slow check does not hold the status past its wait; its notes show next time.
  const slow = fakeClaudeCode({ notes: [note], due: true, delay: 200 });
  const p = plugin(ready(s), null, fakeSource(), slow, 50);
  const quick = await p.handlers.get(statusRpc)({}, { paseo: fakePaseo() });
  assert.ok(!quick.lastApply.includes(note), "answered at the end of the wait, without the note");
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.ok((await p.handlers.get(statusRpc)({}, { paseo: fakePaseo() })).lastApply.includes(note), "shown at the next status");
  // Apply checks again, forced.
  const forced = fakeClaudeCode({ notes: [note] });
  const applied = await plugin(ready(s), null, fakeSource(), forced).handlers.get(applyRpc)({ sweep: true }, { paseo: fakePaseo() });
  assert.ok(applied.notes.includes(note));
  assert.equal(forced.calls[0].force, true);
  // A half-typed command is not run by a save or the status, only by Apply or an agent open.
  const typed = settings({ models: ["claude-opus-5-5"], targets: { opencode: { enabled: false }, claude: { command: "cla" } } });
  const unknown = fakeClaudeCode({ due: true, checked: false });
  const p2 = plugin(ready(typed), null, fakeSource(), unknown);
  await p2.handlers.get(applyRpc)({}, { paseo: fakePaseo() });
  await p2.handlers.get(statusRpc)({}, { paseo: fakePaseo() });
  assert.deepEqual(unknown.calls, [], "nothing run");
  const managed = fakePaseo();
  await apply(managed, typed);
  await p2.hooks["agent.open.before"]({ request: { provider: "claude-vertex", env: {} } }, { paseo: managed });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(unknown.calls.map((c) => c.command), ["cla"], "an agent open runs the saved command");
  // No check without a project, or for a provider ID both harnesses share.
  for (const skip of [
    settings({ project: "", models: ["claude-opus-5-5"], targets: { opencode: { enabled: false } } }),
    settings({ models: ["claude-opus-5-5"], targets: { opencode: { providerId: "claude-vertex" } } }),
  ]) {
    const skipped = fakeClaudeCode({ notes: [note], due: true });
    const out = await plugin(ready(skip), null, fakeSource(), skipped).handlers.get(statusRpc)({}, { paseo: fakePaseo() });
    assert.deepEqual(skipped.calls, []);
    assert.ok(!out.lastApply.includes(note));
  }
  // An agent opening on another provider checks nothing.
  const other = fakeClaudeCode({ due: true });
  const p3 = plugin(ready(s), null, fakeSource(), other);
  await p3.hooks["agent.open.before"]({ request: { provider: "claude", env: {} } }, { paseo: fakePaseo() });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(other.calls, []);
  // With the Claude target off there is nothing to check.
  const off = settings({ models: ["claude-opus-5-5"], targets: { claude: { enabled: false } } });
  const none = fakeClaudeCode({ notes: [note], due: true });
  const quiet = await plugin(ready(off), null, fakeSource(), none).handlers.get(statusRpc)({}, { paseo: fakePaseo() });
  assert.deepEqual(none.calls, []);
  assert.ok(!quiet.lastApply.includes(note));
});
