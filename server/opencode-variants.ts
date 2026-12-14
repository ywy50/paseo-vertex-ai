// OpenCode's effort levels for each model, as Paseo effort options.
//
// OpenCode calls them variants: per-model presets it applies to a request (Claude's adaptive
// thinking effort, Gemini's thinking level, a partner model's reasoning effort). Paseo's own
// OpenCode provider reads them from OpenCode and passes the chosen one back as the variant.
// The plugin writes a fixed model list instead (Paseo lists OpenCode models from its shared
// server, which never sees the plugin's Vertex config), so it asks the installed OpenCode for
// the variants itself: `opencode models --verbose`, with the plugin's inline config in the
// environment exactly as an agent gets it. The answer then matches what OpenCode accepts,
// including variants the user defines or disables in their own OpenCode config.

import { execCommand } from "@getpaseo/plugin/server";

/** Variant names by Paseo model ID ("<opencode provider>/<model>"). */
export type Variants = ReadonlyMap<string, readonly string[]>;

/** Listing every model takes about a second; a model change or an hour refreshes it. */
const CACHE_MS = 60 * 60_000;
/** A failed listing (OpenCode missing, too slow) is not retried on every agent open. */
const FAILURE_MS = 5 * 60_000;
const LIST_TIMEOUT_MS = 20_000;

/**
 * Parse `opencode models --verbose`: each model is a "provider/model" line followed by the model
 * as pretty-printed JSON, from a line "{" to a line "}". Anything else is skipped, so a change
 * in that format yields no variants rather than wrong ones.
 */
export function parseVariants(stdout: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  const lines = stdout.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] !== "{") continue;
    let end = i + 1;
    while (end < lines.length && lines[end] !== "}") end++;
    try {
      const model = JSON.parse(lines.slice(i, end + 1).join("\n")) as { providerID?: unknown; id?: unknown; variants?: unknown };
      if (typeof model.providerID === "string" && typeof model.id === "string") {
        const variants = model.variants && typeof model.variants === "object" ? Object.entries(model.variants as Record<string, unknown>) : [];
        found.set(
          `${model.providerID}/${model.id}`,
          variants.filter(([name, cfg]) => name !== "default" && !(cfg && typeof cfg === "object" && (cfg as { disabled?: unknown }).disabled === true)).map(([name]) => name),
        );
      }
    } catch {
      // not a model block
    }
    i = end;
  }
  return found;
}

type Exec = (command: string, args: string[], options: { env: NodeJS.ProcessEnv; timeout: number; maxBuffer: number }) => Promise<{ stdout: string }>;

interface Cache {
  command: string;
  at: number;
  variants: Map<string, string[]>;
  /** IDs asked for in that run, found or not, so an unknown model does not trigger a rerun. */
  asked: Set<string>;
}
let cache: Cache | null = null;
let failure: { command: string; at: number; note: string } | null = null;
let running: Promise<{ variants: Variants | null; note?: string }> | null = null;

/**
 * The variants of `wanted` models, from the cache when it covers them, else from a fresh
 * listing. Never throws: when OpenCode cannot be asked, `variants` is null and `note` says why,
 * and the models are written without effort options.
 */
export async function openCodeVariants(
  command: string,
  inlineConfig: string,
  wanted: readonly string[],
  exec: Exec = execCommand,
  now = Date.now(),
): Promise<{ variants: Variants | null; note?: string }> {
  if (cache && cache.command === command && now - cache.at < CACHE_MS && wanted.every((id) => cache!.asked.has(id) || cache!.variants.has(id))) {
    return { variants: cache.variants };
  }
  if (failure && failure.command === command && now - failure.at < FAILURE_MS) return { variants: null, note: failure.note };
  running ??= (async () => {
    try {
      const { stdout } = await exec(command, ["models", "--verbose"], {
        env: { ...process.env, OPENCODE_CONFIG_CONTENT: inlineConfig },
        timeout: LIST_TIMEOUT_MS,
        maxBuffer: 32 * 1024 * 1024,
      });
      const variants = parseVariants(stdout);
      if (variants.size === 0) throw new Error("it listed no models");
      cache = { command, at: now, variants, asked: new Set(wanted) };
      failure = null;
      return { variants };
    } catch (e) {
      const note = `OpenCode did not list its effort levels (${e instanceof Error ? e.message.split("\n")[0].slice(0, 120) : String(e)}); OpenCode (Vertex) models are offered without them.`;
      failure = { command, at: now, note };
      return { variants: null, note };
    } finally {
      running = null;
    }
  })();
  return running;
}

/** Forget cached listings (tests). */
export function resetOpenCodeVariants(): void {
  cache = null;
  failure = null;
  running = null;
}
