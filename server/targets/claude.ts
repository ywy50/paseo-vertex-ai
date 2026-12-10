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

import type { VertexSettings } from "../../shared/settings";
import { description, modelLabel, type Target } from "./types";

const FAMILIES = ["opus", "sonnet", "haiku"] as const;

/** Newest selected model of a family, by Vertex ID order (claude-sonnet-5-5 > claude-sonnet-5). */
function newestOf(models: string[], family: string): string | undefined {
  const matching = models.filter((m) => m.split("-").includes(family));
  return matching.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0];
}

/**
 * The aliases Claude Code resolves internally (the "haiku" background model, the "opus" and
 * "sonnet" picker rows). Each must name a model this project can call, or those requests fail.
 * A family with no selected model falls back to the smallest selected one.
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
    CLAUDE_CODE_USE_VERTEX: "1",
    ANTHROPIC_VERTEX_PROJECT_ID: settings.project,
    CLOUD_ML_REGION: settings.region,
    ...aliases(models),
  };
  // Identity overrides neutralise a user-level modelOverrides entry for the same ID, such as
  // one that maps claude-sonnet-5-5 to a gateway's own model name.
  const ids = new Set([...models, ...Object.values(aliases(models))]);
  const modelOverrides = Object.fromEntries([...ids].map((id) => [id, id]));
  return { env, modelOverrides };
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
