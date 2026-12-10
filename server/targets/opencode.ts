// OpenCode on Vertex AI, as a Paseo provider that extends the built-in `opencode` provider.
//
// OpenCode reaches Vertex with its own providers: `google-vertex-anthropic` for Claude and
// `google-vertex` for Gemini and partner models (DeepSeek, Grok, ...), both with Application
// Default Credentials. They need the project and location, which travel in OPENCODE_CONFIG_CONTENT, an inline config OpenCode
// merges over the user's own config files.
//
// That variable is added at launch by the plugin's agent.open.before hook (launchEnv below),
// not in the provider's `env`. Paseo runs OpenCode agents on a shared server unless their
// launch env has extra variables; then it starts a dedicated server with that env, and merges
// its own OpenCode plugin into the OPENCODE_CONFIG_CONTENT it finds. In Paseo 0.19.3 a
// provider's static `env` did not reach the shared server.

import { publisherOf } from "../../shared/families";
import type { VertexSettings } from "../../shared/settings";
import { description, modelLabel, type Target } from "./types";

// Gemini and partner models both live in OpenCode's google-vertex provider.
const PROVIDER = { anthropic: "google-vertex-anthropic", google: "google-vertex", maas: "google-vertex" } as const;

/** OpenCode's model key: Claude models carry a version suffix on Vertex, Gemini models do not. */
function openCodeModel(id: string): string {
  return publisherOf(id) === "anthropic" ? `${id}@default` : id;
}

/** Paseo's model ID for an OpenCode model: "<opencode provider>/<model>". */
function paseoModelId(id: string): string {
  return `${PROVIDER[publisherOf(id) ?? "anthropic"]}/${openCodeModel(id)}`;
}

export function openCodeConfig(s: VertexSettings, models: string[]): Record<string, unknown> {
  const provider: Record<string, { options: Record<string, string>; models: Record<string, { name: string }> }> = {};
  for (const id of models) {
    const key = PROVIDER[publisherOf(id) ?? "anthropic"];
    provider[key] ??= { options: { project: s.project, location: s.region }, models: {} };
    provider[key].models[openCodeModel(id)] = { name: modelLabel(s, id) };
  }
  return { provider };
}

export const openCodeTarget: Target = {
  id: "opencode",
  name: "OpenCode",
  supports: (id) => publisherOf(id) !== null,
  launchEnv(s, models) {
    return {
      OPENCODE_CONFIG_CONTENT: JSON.stringify(openCodeConfig(s, models)),
      GOOGLE_VERTEX_PROJECT: s.project,
      GOOGLE_VERTEX_LOCATION: s.region,
      GOOGLE_CLOUD_PROJECT: s.project,
    };
  },
  providerConfig(s, models) {
    const t = s.targets.opencode;
    return {
      extends: "opencode",
      label: t.label,
      description: description(s),
      command: [t.command],
      models: models.map((id, i) => ({ id: paseoModelId(id), label: modelLabel(s, id), ...(i === 0 ? { isDefault: true } : {}) })),
    };
  },
};
