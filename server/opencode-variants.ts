// OpenCode's effort levels for each model, as Paseo effort options.
//
// OpenCode calls them variants: per-model presets it applies to a request (Claude's adaptive
// thinking effort, Gemini's thinking level, a partner model's reasoning effort). Paseo's own
// OpenCode provider reads them from OpenCode and passes the chosen one back as the variant.
// The plugin writes a fixed model list instead (Paseo lists OpenCode models from its shared
// server, which never sees the plugin's Vertex config), so it asks the installed OpenCode for
// the variants itself: `opencode models --verbose`, with the plugin's inline config in the
// environment exactly as an agent gets it. The answer then matches what OpenCode accepts,
// including variants the user defines or disables in their user-level OpenCode config.
//
// This module only lists and caches. When a listing may run, and whether anyone waits for it,
// is decided in index.server.ts.

import { spawnProcess, terminateProcess } from "@getpaseo/plugin/server";

/** Variant names by Paseo model ID ("<opencode provider>/<model>"). */
export type Variants = ReadonlyMap<string, readonly string[]>;

/**
 * A listing holds every model OpenCode knows, so it stays good for an hour of the machine's
 * awake time (performance.now() does not count sleep), unless a model it was not asked about
 * turns up or Apply asks again.
 */
const CACHE_MS = 60 * 60_000;
/** After a failed listing (OpenCode missing, too slow), the next one is due in five minutes. */
const FAILURE_MS = 5 * 60_000;
/**
 * The whole listing, start to exit, must finish within this. Only the Apply button waits for it,
 * and that request must answer within Paseo's 30-second plugin limit.
 */
const LIST_DEADLINE_MS = 10_000;
/** After SIGTERM, how long a command gets to exit before SIGKILL. */
const KILL_GRACE_MS = 1_000;
const MAX_OUTPUT = 32 * 1024 * 1024;

/**
 * A variant name Paseo can carry unchanged: Paseo trims names and treats an empty one as its
 * own Default, so anything with spaces, symbols or no characters is left out, and "default"
 * itself is the plugin's own Default option.
 */
const VARIANT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Parse `opencode models --verbose`: each model is a "provider/model" line followed by the model
 * as pretty-printed JSON, from a line "{" to a line "}". Anything else is skipped, so a change
 * in that format yields no variants rather than wrong ones; a stray "{" line costs nothing.
 */
export function parseVariants(stdout: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  const lines = stdout.replace(/^﻿/, "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] !== "{") continue;
    let end = i + 1;
    while (end < lines.length && lines[end] !== "}") end++;
    let model: { providerID?: unknown; id?: unknown; variants?: unknown };
    try {
      model = JSON.parse(lines.slice(i, end + 1).join("\n"));
    } catch {
      continue; // not a model block: look for the next "{" from the next line
    }
    if (typeof model.providerID === "string" && typeof model.id === "string") {
      const variants = model.variants && typeof model.variants === "object" ? Object.entries(model.variants as Record<string, unknown>) : [];
      found.set(
        `${model.providerID}/${model.id}`,
        variants
          .filter(([name, cfg]) => VARIANT_NAME.test(name) && name !== "default" && !(cfg && typeof cfg === "object" && (cfg as { disabled?: unknown }).disabled === true))
          .map(([name]) => name),
      );
    }
    i = end;
  }
  return found;
}

/** Runs a command and resolves with its stdout; rejects on failure or after `deadlineMs`. */
export type Runner = (command: string, args: string[], env: NodeJS.ProcessEnv, deadlineMs: number) => Promise<string>;

/**
 * Run a command with a hard deadline. On POSIX the command gets its own process group, and at
 * the deadline (or on a failure) the whole group gets SIGTERM, then SIGKILL a second later, so
 * a wrapper script cannot leave OpenCode running and OpenCode gets a moment to stop cleanly. On
 * Windows Paseo's terminateProcess stops the command and the children behind a .cmd launcher.
 * The promise settles at the deadline even if the process ignores every signal.
 */
export const runListing: Runner = (command, args, env, deadlineMs) =>
  new Promise<string>((resolve, reject) => {
    const posix = process.platform !== "win32";
    let child: ReturnType<typeof spawnProcess>;
    try {
      child = spawnProcess(command, args, { env, stdio: ["ignore", "pipe", "pipe"], detached: posix });
    } catch (e) {
      reject(e);
      return;
    }
    let out = "";
    let size = 0;
    let settled = false;
    const signalGroup = (signal: NodeJS.Signals) => {
      try {
        if (child.pid) process.kill(-child.pid, signal);
      } catch {
        // the group is gone
      }
    };
    const stop = () => {
      if (posix) {
        signalGroup("SIGTERM");
        setTimeout(() => signalGroup("SIGKILL"), KILL_GRACE_MS).unref();
      } else if (child.exitCode === null && child.signalCode === null) {
        void terminateProcess(child).catch(() => undefined);
      }
    };
    const finish = (error: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        stop();
        child.stdout?.destroy();
        child.stderr?.destroy();
        reject(error);
      } else resolve(out);
    };
    const timer = setTimeout(() => finish(new Error(`no answer within ${deadlineMs / 1000} s`)), deadlineMs);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_OUTPUT) finish(new Error("its output was too large"));
      else out += chunk;
    });
    child.stderr?.resume();
    child.on("error", (e) => finish(e));
    child.on("close", (code, signal) => finish(code === 0 ? null : new Error(signal ? `stopped by ${signal}` : `exit code ${code}`)));
  });

interface Cache {
  at: number;
  variants: Map<string, string[]>;
  /** IDs asked for in that run, found or not, so an unknown model does not make it due again. */
  asked: Set<string>;
}

export interface CachedVariants {
  /** The last good listing for the command, or null. */
  variants: Variants | null;
  /** Why the latest listing failed, while that failure is newer than the last good listing. */
  note?: string;
  /** Whether a new listing should be started. */
  due: boolean;
}

/** Where index.server.ts gets variants from; tests pass their own. */
export interface VariantSource {
  cached(command: string, wanted: readonly string[]): CachedVariants;
  list(command: string, inlineConfig: string, wanted: readonly string[], opts?: { force?: boolean }): Promise<{ variants: Variants | null; note?: string }>;
  /** Whether this command has been listed successfully, so it is known to be the user's OpenCode. */
  hasListed(command: string): boolean;
}

/** Caches and listings, kept for one command at a time: the one last listed. */
export function createVariantSource(run: Runner = runListing, clock: () => number = () => performance.now()): VariantSource {
  const caches = new Map<string, Cache>();
  const failures = new Map<string, { at: number; note: string }>();
  const running = new Map<string, Promise<{ variants: Variants | null; note?: string }>>();

  return {
    cached(command, wanted) {
      const now = clock();
      const cache = caches.get(command);
      const failed = failures.get(command);
      const fresh = !!cache && now - cache.at >= 0 && now - cache.at < CACHE_MS && wanted.every((id) => cache.asked.has(id) || cache.variants.has(id));
      const failedRecently = !!failed && now - failed.at >= 0 && now - failed.at < FAILURE_MS;
      return {
        variants: cache?.variants ?? null,
        ...(failed && (!cache || failed.at >= cache.at) ? { note: failed.note } : {}),
        due: !fresh && !failedRecently,
      };
    },

    list(command, inlineConfig, wanted, opts = {}) {
      const key = `${command}\u0000${inlineConfig}`;
      // A forced listing (Apply, after the user changed OpenCode) never joins an older one.
      const joined = opts.force ? undefined : running.get(key);
      if (joined) return joined;
      const listing = (async () => {
        const started = clock();
        try {
          const stdout = await run(command, ["models", "--verbose"], { ...process.env, OPENCODE_CONFIG_CONTENT: inlineConfig }, LIST_DEADLINE_MS);
          const variants = parseVariants(stdout);
          if (variants.size === 0) throw new Error("it listed no models");
          caches.clear();
          failures.clear();
          caches.set(command, { at: started, variants, asked: new Set(wanted) });
          return { variants };
        } catch (e) {
          const note = `OpenCode did not list its effort levels (${e instanceof Error ? e.message.split("\n")[0].slice(0, 120) : String(e)}); OpenCode (Vertex) models keep the effort levels they had, if any.`;
          failures.clear();
          failures.set(command, { at: started, note });
          return { variants: caches.get(command)?.variants ?? null, note };
        }
      })();
      running.set(key, listing);
      void listing.finally(() => {
        if (running.get(key) === listing) running.delete(key);
      });
      return listing;
    },

    hasListed: (command) => caches.has(command),
  };
}
