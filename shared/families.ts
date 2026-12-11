/**
 * Model families the settings screen can discover, grouped by publisher. Discovery looks up
 * a publisher's models only when one of its families is switched on, and probes only the
 * models a selected family matches.
 *
 * Model IDs:
 * - Claude: claude-sonnet-5-5 (Anthropic's publisher endpoint, rawPredict)
 * - Gemini: gemini-4-argon (Google's publisher endpoint, generateContent)
 * - Partner models (Vertex "model as a service"): the ID OpenCode and models.dev use, such as
 *   deepseek-ai/deepseek-v4.1-flash-maas or xai/grok-4.7. Mistral models have no prefix
 *   there (codestral-2). They are called through Vertex's OpenAI-compatible endpoint.
 */

export type Publisher = "anthropic" | "google" | "maas";

export interface Family {
  id: string;
  /** Heading the family is listed under. */
  group: string;
  label: string;
  publisher: Publisher;
  matches(modelId: string): boolean;
}

/** Gemini catalog entries that are not chat models: speech, images, embeddings, live audio. */
const GEMINI_NOT_CHAT = /(tts|image|transcribe|embedding|embed|live|native-audio|banana|omni|translate)/;
const geminiChat = (id: string) => id.startsWith("gemini-") && !GEMINI_NOT_CHAT.test(id);
const MISTRAL = /^(mistral|codestral|magistral|devstral)-/;

export const FAMILIES: Family[] = [
  { id: "claude-opus", group: "Claude", label: "Opus", publisher: "anthropic", matches: (id) => id.startsWith("claude-opus-") },
  { id: "claude-sonnet", group: "Claude", label: "Sonnet", publisher: "anthropic", matches: (id) => id.startsWith("claude-sonnet-") },
  { id: "claude-haiku", group: "Claude", label: "Haiku", publisher: "anthropic", matches: (id) => id.startsWith("claude-haiku-") },
  { id: "claude-fable", group: "Claude", label: "Fable", publisher: "anthropic", matches: (id) => id.startsWith("claude-fable-") },
  { id: "gemini-4", group: "Gemini", label: "Gemini 4", publisher: "google", matches: (id) => geminiChat(id) && id.startsWith("gemini-4-") },
  { id: "gemini-pro", group: "Gemini", label: "Pro", publisher: "google", matches: (id) => geminiChat(id) && !id.startsWith("gemini-4-") && id.includes("-pro") },
  { id: "gemini-flash", group: "Gemini", label: "Flash", publisher: "google", matches: (id) => geminiChat(id) && !id.startsWith("gemini-4-") && id.includes("-flash") },
  { id: "deepseek", group: "Partner models", label: "DeepSeek", publisher: "maas", matches: (id) => id.startsWith("deepseek-ai/") },
  { id: "grok", group: "Partner models", label: "Grok (xAI)", publisher: "maas", matches: (id) => id.startsWith("xai/") },
  { id: "llama", group: "Partner models", label: "Llama (Meta)", publisher: "maas", matches: (id) => id.startsWith("meta/") },
  { id: "mistral", group: "Partner models", label: "Mistral", publisher: "maas", matches: (id) => MISTRAL.test(id) && !id.includes("ocr") },
  { id: "glm", group: "Partner models", label: "GLM (Z.ai)", publisher: "maas", matches: (id) => id.startsWith("zai-org/") },
  { id: "gpt-oss", group: "Partner models", label: "GPT-OSS (OpenAI)", publisher: "maas", matches: (id) => id.startsWith("openai/") },
  { id: "qwen", group: "Partner models", label: "Qwen", publisher: "maas", matches: (id) => id.startsWith("qwen/") },
  { id: "gemma", group: "Partner models", label: "Gemma", publisher: "maas", matches: (id) => id.startsWith("google/gemma") },
];

export const DEFAULT_FAMILIES = ["claude-opus", "claude-sonnet", "claude-haiku", "gemini-4"];

/** Model Garden publishers whose catalogs can list partner models. */
export const MAAS_PUBLISHERS = ["deepseek-ai", "xai", "meta", "mistralai", "zai-org", "openai", "qwen"];

/**
 * What a model ID may look like before it goes into a request URL or a provider config: one
 * name, or "publisher/name" for partner models, each starting with a letter or digit. A catalog
 * or models.dev entry such as "a/../../projects/other/b" can therefore never change the path.
 */
export const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._@-]*(?:\/[A-Za-z0-9][A-Za-z0-9._@-]*)?$/;

export function publisherOf(modelId: string): Publisher | null {
  if (modelId.startsWith("claude-")) return "anthropic";
  if (modelId.startsWith("gemini-")) return "google";
  if (modelId.includes("/") || MISTRAL.test(modelId)) return "maas";
  return null;
}

export function familyOf(modelId: string): Family | undefined {
  return FAMILIES.find((f) => f.matches(modelId));
}

/** The `model` value Vertex's OpenAI-compatible endpoint expects for a partner model. */
export function maasEndpointModel(modelId: string): string {
  return modelId.includes("/") ? modelId : `mistralai/${modelId}`;
}

/** Version numbers in an ID: claude-sonnet-5-5 [5, 5], grok-4.20 [4, 20], deepseek-v4.1 [4, 1]. */
function versionOf(id: string): number[] {
  return id
    .split(/[-./@]/)
    .map((part) => part.replace(/^v(?=\d)/, ""))
    .filter((part) => /^\d+$/.test(part))
    .map(Number);
}

/**
 * Display order: by family in FAMILIES order (Claude Opus, Sonnet, ..., Gemini, then each
 * partner family), newest first within a family, then by name.
 */
export function modelOrder(a: string, b: string): number {
  const rank = (id: string) => {
    const i = FAMILIES.findIndex((f) => f.matches(id));
    return i === -1 ? FAMILIES.length : i;
  };
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  const [va, vb] = [versionOf(a), versionOf(b)];
  for (let i = 0; i < Math.max(va.length, vb.length); i++) {
    const d = (vb[i] ?? -1) - (va[i] ?? -1);
    if (d) return d;
  }
  return a.localeCompare(b);
}
