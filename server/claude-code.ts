// Whether the installed Claude Code is new enough for Claude (Vertex).
//
// Two things can make it too old:
// - It is older than MIN_CLAUDE_CODE, the oldest version the plugin's routing pins were checked
//   with (npm run check:routing). An older one may honour a variable that takes agents off Vertex.
// - It does not know a selected model. Claude Code carries a table of the Claude models it knows;
//   a model newer than the installed version still answers, but Claude Code logs it as
//   `unrecognized_model` and treats it as unknown. Verified 2026-12-23: Claude Code 2.1.347 printed
//   `[claude-code:unrecognized_model] {"model":"claude-sonnet-5-6"}`; 2.1.356 knows the model.
//
// Claude Code has no command that lists the models it knows, so the check reads its executable:
// every known model ID is a plain string in it. 2.1.339 to 2.1.347 contain "claude-opus-5-5" but
// not "claude-sonnet-5-6"; 2.1.356 contains both. Reading a 320 MB executable takes about 0.6 s.
// The file must also contain MARKER, a model every Claude Code of this generation knows; a file
// without it (a wrapper script set as the command, say) is not Claude Code itself, and then no
// model is reported missing.
//
// This module only checks and caches. When a check may run, and whether anyone waits for it, is
// decided in index.server.ts.

import { createReadStream, realpathSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { runListing, type Runner } from "./opencode-variants";

/** The oldest Claude Code the routing pins were verified with; raise it with check:routing. */
export const MIN_CLAUDE_CODE = "2.1.341";
/** A model every Claude Code of this generation knows; its absence means "not Claude Code". */
export const MARKER = "claude-opus-4-1";
/** How to update, shown in every note; names the configured command when it is not the default. */
export function updateHint(command: string): string {
  return command === "claude"
    ? "Update it with `claude update`, then press Apply."
    : `Update the Claude Code that "${command}" runs, then press Apply.`;
}
/** A check is redone after this, or at once when the executable or the models change. */
const CACHE_MS = 10 * 60_000;
/** `claude --version` must answer within this. */
const VERSION_DEADLINE_MS = 5_000;

/** Which of `ids` the file contains, read in chunks; null when it does not contain MARKER. */
export type Scanner = (file: string, ids: readonly string[]) => Promise<Set<string> | null>;

/** The executable a command runs, symlinks resolved, with its size and change time; null if not found. */
export type Locator = (command: string) => { path: string; fingerprint: string } | null;

/** Bytes after a match that make it part of a longer model ID: "-" and a one- or two-digit version. */
const LONGER_ID = /^-\d{1,2}(?!\d)/;
/** Bytes kept after a match to judge LONGER_ID: "-", two digits, and one more. */
const LOOKAHEAD = 4;

/**
 * Whether `buf` holds `needle` as a whole model ID, not as the start of a longer one:
 * "claude-opus-5" inside "claude-opus-5-5" does not count; "claude-sonnet-4-5" inside a dated
 * "claude-sonnet-4-5-20250929" or "claude-sonnet-4-5@20250929" does. Matches whose following bytes
 * are cut off by the end of the buffer are left to the next chunk, which overlaps it.
 */
function holdsId(buf: Buffer, needle: Buffer, final: boolean): boolean {
  for (let at = buf.indexOf(needle); at !== -1; at = buf.indexOf(needle, at + 1)) {
    const end = at + needle.length;
    if (!final && end + LOOKAHEAD > buf.length) break;
    if (!LONGER_ID.test(buf.subarray(end, end + LOOKAHEAD).toString("latin1"))) return true;
  }
  return false;
}

export const scanFile: Scanner = async (file, ids) => {
  const wanted = [...new Set([MARKER, ...ids])];
  const needles = wanted.map((id) => Buffer.from(id));
  const overlap = Math.max(...needles.map((n) => n.length)) - 1 + LOOKAHEAD;
  const found = new Set<string>();
  const look = (buf: Buffer, final: boolean) =>
    needles.forEach((n, i) => {
      if (!found.has(wanted[i]) && holdsId(buf, n, final)) found.add(wanted[i]);
    });
  let tail: Buffer = Buffer.alloc(0);
  for await (const chunk of createReadStream(file, { highWaterMark: 4 << 20 })) {
    const buf: Buffer = tail.length ? Buffer.concat([tail, chunk as Buffer]) : (chunk as Buffer);
    look(buf, false);
    if (found.size === wanted.length) break;
    tail = buf.subarray(Math.max(0, buf.length - overlap));
  }
  if (found.size < wanted.length) look(tail, true);
  if (!found.has(MARKER)) return null;
  // The marker is reported like any other ID only when it was asked for.
  if (!ids.includes(MARKER)) found.delete(MARKER);
  return found;
};

/** Find a command the way a shell would: as a path, or in each PATH directory (with PATHEXT on Windows). */
export const locate: Locator = (command) => {
  const exts = process.platform === "win32" ? ["", ...(process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";")] : [""];
  const candidates = isAbsolute(command) || command.includes("/") || command.includes("\\")
    ? exts.map((e) => command + e)
    : (process.env.PATH ?? "").split(delimiter).filter(Boolean).flatMap((dir) => exts.map((e) => join(dir, command + e)));
  for (const candidate of candidates) {
    try {
      const path = realpathSync(candidate);
      const st = statSync(path);
      if (st.isFile()) return { path, fingerprint: `${path}\u0000${st.size}\u0000${st.mtimeMs}` };
    } catch {
      // not here
    }
  }
  return null;
};

/** "2.1.356 (Claude Code)" to [2, 1, 356]; null when there is no version in it. */
export function parseVersion(text: string): number[] | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(text);
  return m ? m.slice(1).map(Number) : null;
}

export function older(a: number[], b: number[]): boolean {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}

export interface ClaudeCodeCheck {
  /** What the Status card should say; empty when Claude Code is new enough. */
  notes: string[];
}

interface Cache {
  at: number;
  key: string;
  notes: string[];
}

/** Where index.server.ts gets the check from; tests pass their own. */
export interface ClaudeCodeSource {
  /** The last check's notes for this command and these models, and whether a new check is due. */
  cached(command: string, models: readonly string[]): { notes: string[] | null; due: boolean };
  check(command: string, models: readonly string[], opts?: { force?: boolean }): Promise<ClaudeCodeCheck>;
  /** Whether this command has answered `--version`, so it is known to be the user's Claude Code. */
  hasChecked(command: string): boolean;
}

export function createClaudeCodeSource(
  deps: { run?: Runner; find?: Locator; scan?: Scanner; clock?: () => number } = {},
): ClaudeCodeSource {
  const run = deps.run ?? runListing;
  const find = deps.find ?? locate;
  const scan = deps.scan ?? scanFile;
  const clock = deps.clock ?? (() => performance.now());
  let cache: Cache | null = null;
  const answered = new Set<string>();
  const running = new Map<string, Promise<ClaudeCodeCheck>>();

  // The executable is part of the key, so `claude update` (a new file behind the same command)
  // makes the check due at once.
  const keyOf = (command: string, models: readonly string[]) =>
    `${command}\u0000${find(command)?.fingerprint ?? "?"}\u0000${[...models].sort().join(",")}`;

  async function checkNow(command: string, models: readonly string[], key: string): Promise<ClaudeCodeCheck> {
    const started = clock();
    const notes: string[] = [];
    let version: number[] | null = null;
    try {
      version = parseVersion(await run(command, ["--version"], process.env, VERSION_DEADLINE_MS));
      if (!version) throw new Error("it printed no version");
      answered.add(command);
    } catch (e) {
      const why = e instanceof Error ? e.message.split("\n")[0].slice(0, 120) : String(e);
      notes.push(`Claude (Vertex): "${command} --version" failed (${why}). Its agents need Claude Code installed on the machine running Paseo.`);
    }
    if (version) {
      const shown = version.join(".");
      if (older(version, parseVersion(MIN_CLAUDE_CODE)!)) {
        notes.push(`Claude (Vertex): Claude Code ${shown} is older than ${MIN_CLAUDE_CODE}, the oldest version this plugin's Vertex routing was checked with. ${updateHint(command)}`);
      }
      const file = find(command);
      const known = file ? await scan(file.path, models).catch(() => null) : null;
      const missing = known ? models.filter((id) => !known.has(id)) : [];
      if (missing.length) {
        const list = missing.join(", ");
        notes.push(`Claude (Vertex): Claude Code ${shown} does not know ${list} yet; it still runs ${missing.length > 1 ? "them" : "it"}, but as an unknown model. ${updateHint(command)}`);
      }
    }
    // A slower check started earlier (a background one, say) never replaces a newer result.
    if (!cache || started >= cache.at) cache = { at: started, key, notes };
    return { notes };
  }

  return {
    cached(command, models) {
      const key = keyOf(command, models);
      const age = cache ? clock() - cache.at : -1;
      const fresh = !!cache && cache.key === key && age >= 0 && age < CACHE_MS;
      return { notes: cache?.key === key ? cache.notes : null, due: !fresh };
    },

    check(command, models, opts = {}) {
      const key = keyOf(command, models);
      const joined = opts.force ? undefined : running.get(key);
      if (joined) return joined;
      const checking = checkNow(command, models, key);
      running.set(key, checking);
      void checking.finally(() => {
        if (running.get(key) === checking) running.delete(key);
      });
      return checking;
    },

    hasChecked: (command) => answered.has(command),
  };
}
