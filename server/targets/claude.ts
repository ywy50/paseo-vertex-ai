// Claude Code on Vertex AI, as a Paseo provider that extends the built-in `claude` provider.
//
// Claude Code's own Vertex mode (CLAUDE_CODE_USE_VERTEX) does the calls; no gateway or proxy
// is involved. The Vertex switches go in a settings layer rather than in the provider's `env`,
// because ~/.claude/settings.json `env` overrides the process environment. A settings layer sits
// above the user's settings, so it also wins over a user setup that points Claude Code somewhere
// else (ANTHROPIC_DEFAULT_*_MODEL aliases, modelOverrides for a gateway). Everything else in the
// user's settings stays in effect.
//
// The layer travels as the provider option `extraArgs.settings`, not as `--settings` in the
// command. Paseo passes its own flag settings for some models (fast mode on Opus 5.5, ultracode),
// and Claude Code keeps only the last `--settings` it is given, so a layer in the command was
// silently dropped for those models and the agent ran on the user's normal setup. Paseo merges
// `extraArgs.settings` into its own flag settings instead. Verified 2026-12-10 with a layer
// naming a non-existent project: in the command the agent still answered (layer dropped); as
// extraArgs.settings it failed with a Google Cloud authentication error (layer applied).
//
// Whether the installed Claude Code is new enough is checked in server/claude-code.ts.

import type { VertexSettings } from "../../shared/settings";
import { FAMILIES as MODEL_FAMILIES } from "../../shared/families";
import { vertexApiBase } from "../../shared/vertex";
import { description, modelLabel, type Target } from "./types";

/** Claude Code's model aliases, largest first: the fallback below takes the smallest selected one. */
const FAMILIES = ["fable", "opus", "sonnet", "haiku"] as const;

/**
 * The Claude family IDs from shared/families.ts ("claude-opus", ...). As availableModels entries
 * they are prefixes: unless the user sets availableModelsMatch to "exact", an entry matches every
 * model ID that begins with it (Claude Code 2.1.356). Verified 2026-12-23 with the layer and a
 * subagent: "claude-sonnet" let "sonnet" run on claude-sonnet-5-6, and let a subagent pinned to
 * the unselected claude-sonnet-5 reach Vertex (which refused it, as with no list at all). Neither
 * a bare "claude-" nor the alias names ("sonnet") matched: those subagents ran on the agent's model.
 */
const CLAUDE_PREFIXES = MODEL_FAMILIES.filter((f) => f.publisher === "anthropic").map((f) => f.id);

/**
 * Variables Claude Code reads from its starting environment, before any settings apply, each
 * emptied in the agent's launch environment through the plugin's hook (Target.launchEnv). A
 * value in the layer cannot reach them. ANTHROPIC_UNIX_SOCKET sends every request through a local
 * socket. CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST and CLAUDE_CODE_HOST_AUTH_ENV_VAR tell Claude Code
 * that its host manages provider routing, so it ignores settings-sourced provider configuration,
 * the whole layer included. Verified 2026-12-10 with Claude Code 2.1.341: with either marker set
 * the call answered from the first-party provider despite the layer; emptied, it stayed on Vertex.
 * The agent's shell inherits the empty values, which only keeps a nested claude off them too.
 */
export const CLEARED_AT_LAUNCH = ["ANTHROPIC_UNIX_SOCKET", "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST", "CLAUDE_CODE_HOST_AUTH_ENV_VAR"] as const;

/**
 * Variables that send Claude Code's requests somewhere other than Vertex, each set to "" (off)
 * in the layer. Claude Code checks the other providers before CLAUDE_CODE_USE_VERTEX, so one of
 * them set to 1 in the daemon's environment or in the user's settings took the agent off Vertex,
 * and ANTHROPIC_UNIX_SOCKET (also in CLEARED_AT_LAUNCH) when it comes from settings. Verified
 * 2026-12-10 with Claude Code 2.1.341: with each set in the environment and the layer without this list, BEDROCK,
 * MANTLE, ANTHROPIC_AWS, ANTHROPIC_GOOGLE_CLOUD and FOUNDRY failed with their own provider's
 * error, GATEWAY answered through ANTHROPIC_BASE_URL (provider "gateway"), and the socket never
 * answered. tools/check-routing.mjs repeats that check; re-run it when Claude Code changes.
 */
export const OTHER_ROUTES = [
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_MANTLE",
  "CLAUDE_CODE_USE_ANTHROPIC_AWS",
  "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
  "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_USE_GATEWAY",
  "ANTHROPIC_UNIX_SOCKET",
] as const;

/** Newest selected model of a family, by Vertex ID order (claude-sonnet-5-5 > claude-sonnet-5). */
function newestOf(models: string[], family: string): string | undefined {
  const matching = models.filter((m) => m.split("-").includes(family));
  return matching.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0];
}

/**
 * The aliases Claude Code resolves internally (the "haiku" background model, the "opus" and
 * "sonnet" picker rows, a subagent asking for "fable"). Each must name a model this project can
 * call, or those requests fail. A family with no selected model falls back to the smallest
 * selected one.
 */
function aliases(models: string[]): Record<string, string> {
  const fallback = FAMILIES.slice()
    .reverse()
    .map((f) => newestOf(models, f))
    .find(Boolean) ?? models[0];
  const env: Record<string, string> = {};
  for (const family of FAMILIES) {
    env[`ANTHROPIC_DEFAULT_${family.toUpperCase()}_MODEL`] = newestOf(models, family) ?? fallback;
  }
  return env;
}

export function claudeSettingsLayer(settings: VertexSettings, models: string[]): Record<string, unknown> {
  const env = {
    ...Object.fromEntries(OTHER_ROUTES.map((name) => [name, ""])),
    CLAUDE_CODE_USE_VERTEX: "1",
    ANTHROPIC_VERTEX_PROJECT_ID: settings.project,
    CLOUD_ML_REGION: settings.region,
    // Claude Code takes the Vertex host from ANTHROPIC_VERTEX_BASE_URL when it is set, so one in
    // the environment or the user's settings sent the requests to that host (verified with a
    // dead port: no answer). Pinned to the URL the SDK builds by default for this region.
    ANTHROPIC_VERTEX_BASE_URL: vertexApiBase(settings.region),
    // A Vertex gateway setup in the user's settings pairs its own base URL with this switch. With
    // the host pinned to Google, skipped authentication would fail every call (verified: "Google
    // Cloud credentials expired or invalid"), so the layer turns it off.
    CLAUDE_CODE_SKIP_VERTEX_AUTH: "",
    ...aliases(models),
  };
  // Identity overrides neutralise a user-level modelOverrides entry for the same ID, such as
  // one that maps claude-sonnet-5-5 to a gateway's own model name.
  const ids = [...new Set([...models, ...Object.values(aliases(models))])];
  const modelOverrides = Object.fromEntries(ids.map((id) => [id, id]));
  // availableModels in the user's settings is an allowlist, and Claude Code checks a subagent's
  // model against it after resolving the alias. A model missing from it is not refused: the
  // subagent silently runs on the agent's own model. Verified 2026-12-23 with Claude Code 2.1.347:
  // with a user list naming only gateway IDs, a subagent on "sonnet" (claude-sonnet-5-6) ran on
  // claude-opus-5-5. The highest settings source that sets the list owns it whole (Claude Code
  // 2.1.356), so the layer's list replaces the user's. The family prefixes keep every Claude
  // model allowed, as with no list; the exact IDs keep the selected ones allowed when the user's
  // settings set availableModelsMatch to "exact".
  return { env, modelOverrides, availableModels: [...CLAUDE_PREFIXES, ...ids] };
}

/**
 * The provider's options: the base claude provider's own options (sandbox, allowed tools, ...),
 * with the Vertex layer as extraArgs.settings. A base extraArgs.settings given as inline JSON is
 * merged under the layer, so the layer's keys win; one given as a file path cannot be merged
 * here and is left out.
 */
export function claudeOptions(layer: Record<string, unknown>, baseOptions?: Record<string, unknown>): Record<string, unknown> {
  const baseExtra = (baseOptions?.extraArgs ?? {}) as Record<string, string | null>;
  let theirs: Record<string, unknown> = {};
  const baseSettings = baseExtra.settings;
  if (typeof baseSettings === "string" && baseSettings.trim().startsWith("{")) {
    try {
      theirs = JSON.parse(baseSettings) as Record<string, unknown>;
    } catch {
      theirs = {};
    }
  }
  const merged = {
    ...theirs,
    ...layer,
    env: { ...((theirs.env as object) ?? {}), ...((layer.env as object) ?? {}) },
    modelOverrides: { ...((theirs.modelOverrides as object) ?? {}), ...((layer.modelOverrides as object) ?? {}) },
  };
  return { ...(baseOptions ?? {}), extraArgs: { ...baseExtra, settings: JSON.stringify(merged) } };
}

export const claudeTarget: Target = {
  id: "claude",
  name: "Claude Code",
  base: "claude",
  // Claude Code speaks only Anthropic's API, so Gemini models are not offered here.
  supports: (id) => id.startsWith("claude-"),
  launchEnv: () => Object.fromEntries(CLEARED_AT_LAUNCH.map((name) => [name, ""])),
  providerConfig(s, models, baseOptions) {
    const t = s.targets.claude;
    return {
      extends: "claude",
      label: t.label,
      description: description(s),
      command: [t.command],
      options: claudeOptions(claudeSettingsLayer(s, models), baseOptions),
      models: models.map((id, i) => ({ id, label: modelLabel(s, id), ...(i === 0 ? { isDefault: true } : {}) })),
    };
  },
};
