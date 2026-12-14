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
import type { Variants } from "../opencode-variants";
import { anthropicBaseURL } from "../../shared/vertex";
import type { VertexSettings } from "../../shared/settings";
import { description, modelLabel, type Target } from "./types";

// Gemini and partner models both live in OpenCode's google-vertex provider.
const PROVIDER = { anthropic: "google-vertex-anthropic", google: "google-vertex", maas: "google-vertex" } as const;

/** OpenCode's model key: Claude models carry a version suffix on Vertex, Gemini models do not. */
function openCodeModel(id: string): string {
  return publisherOf(id) === "anthropic" ? `${id}@default` : id;
}

/** Paseo's model ID for an OpenCode model: "<opencode provider>/<model>". */
export function paseoModelId(id: string): string {
  return `${PROVIDER[publisherOf(id) ?? "anthropic"]}/${openCodeModel(id)}`;
}

export function openCodeConfig(s: VertexSettings, models: string[]): Record<string, unknown> {
  const provider: Record<string, { options: Record<string, string>; models: Record<string, { name: string }> }> = {};
  for (const id of models) {
    const key = PROVIDER[publisherOf(id) ?? "anthropic"];
    // google-vertex-anthropic also gets an explicit baseURL. OpenCode's loader for it otherwise
    // builds one from GOOGLE_CLOUD_PROJECT (or GCLOUD_PROJECT, GCP_PROJECT) when the location in
    // the daemon's environment is "us" or "eu", and that URL wins over the configured project: requests then go to
    // the environment's project. Reproduced 2026-12-10 with OpenCode 1.19.5 ("Permission denied
    // on resource project <env project>"); with the explicit baseURL they go to the configured one.
    //
    // google-vertex gets no baseURL: OpenCode builds partner-model URLs from a template of its
    // own, which a baseURL would replace. It gets an empty apiKey instead. Without one, the
    // Vertex SDK reads GOOGLE_VERTEX_API_KEY from the daemon's environment and switches Gemini to
    // API-key ("Express") mode, whose URL names no project, so usage lands on the key's project.
    // Reproduced 2026-12-10 with OpenCode 1.19.5 and a bogus key: Gemini failed with "API keys
    // are not supported by this API"; with apiKey "" Gemini and a partner model both answered.
    provider[key] ??= {
      options: {
        project: s.project,
        location: s.region,
        ...(key === "google-vertex-anthropic" ? { baseURL: anthropicBaseURL(s.project, s.region) } : { apiKey: "" }),
      },
      models: {},
    };
    provider[key].models[openCodeModel(id)] = { name: modelLabel(s, id) };
  }
  // OpenCode's background model (titles, summaries) is pinned to a selected Vertex model, so it
  // never falls back to a small model the project cannot call, and a small_model in the user's
  // own config cannot send those calls outside Vertex. Verified 2026-12-10 with OpenCode 1.19.5:
  // the title agent ran on the configured model through google-vertex-anthropic.
  const small = smallModelOf(models);
  return { provider, ...(small ? { small_model: paseoModelId(small) } : {}) };
}

/** How each OpenCode variant is named in Paseo's effort picker; others are capitalised. */
const EFFORT_LABELS: Record<string, string> = { minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };

/**
 * Paseo effort options for one model: "Default" (no variant, OpenCode's own default) and each
 * variant OpenCode lists for it. Paseo passes the chosen option's ID to OpenCode as the variant,
 * as for its built-in OpenCode provider. None when OpenCode lists no variants for the model.
 */
export function thinkingOptions(variants: readonly string[]): { id: string; label: string; isDefault?: boolean }[] | undefined {
  if (!variants.length) return undefined;
  return [
    { id: "default", label: "Default", isDefault: true },
    // Own properties only: a variant named "constructor" must not pick up Object.prototype's.
    ...variants.map((v) => ({ id: v, label: Object.hasOwn(EFFORT_LABELS, v) ? EFFORT_LABELS[v] : v.charAt(0).toUpperCase() + v.slice(1) })),
  ];
}

/** The cheapest-looking selected model: Haiku, then Flash-Lite, then Flash, then Sonnet, else the first. */
export function smallModelOf(models: string[]): string | undefined {
  for (const pattern of [/^claude-haiku-/, /flash-lite/, /flash/, /^claude-sonnet-/]) {
    const hit = models.find((id) => pattern.test(id));
    if (hit) return hit;
  }
  return models[0];
}

export const openCodeTarget: Target = {
  id: "opencode",
  name: "OpenCode",
  // The entry sets no options of its own, so Paseo still applies the base opencode provider's.
  base: "opencode",
  supports: (id) => publisherOf(id) !== null,
  // Only the inline config: it carries the project and location, and any variable here also
  // reaches the agent's shell, where GOOGLE_CLOUD_PROJECT and the like would redirect the user's
  // own gcloud and SDK calls. One extra variable is enough for Paseo to start the dedicated
  // OpenCode server (every key outside PASEO_AGENT_ID, PASEO_AGENT_CWD and PASEO_WORKSPACE_ID).
  launchEnv(s, models) {
    return { OPENCODE_CONFIG_CONTENT: JSON.stringify(openCodeConfig(s, models)) };
  },
  providerConfig(s, models, _baseOptions, variants) {
    const t = s.targets.opencode;
    return {
      extends: "opencode",
      label: t.label,
      description: description(s),
      command: [t.command],
      models: models.map((id, i) => {
        const options = thinkingOptions(variants?.get(paseoModelId(id)) ?? []);
        return { id: paseoModelId(id), label: modelLabel(s, id), ...(i === 0 ? { isDefault: true } : {}), ...(options ? { thinkingOptions: options } : {}) };
      }),
    };
  },
};
