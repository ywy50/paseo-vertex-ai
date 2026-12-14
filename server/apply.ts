// Keep Paseo's provider config in line with the saved settings.
//
// Each enabled target with a project and at least one model gets one agents.providers entry,
// written through the Paseo SDK's config.patch. The daemon applies it at once, without a
// restart. Entries the plugin wrote earlier under another ID (after a rename) are removed.

import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { VertexSettings } from "../shared/settings";
import { TARGETS } from "./targets";
import { BUILT_IN_PROVIDER_IDS, PROJECT_ID } from "../shared/draft";
import type { TargetState } from "../shared/rpc";
import type { Variants } from "./opencode-variants";
import { LEGACY_MARKERS, OWNERSHIP_MARKERS, modelsFor, options } from "./targets/types";

type ProviderEntry = Record<string, unknown>;
/**
 * The Paseo SDK client handlers receive. Taken from @getpaseo/plugin/server, not imported from
 * @getpaseo/client: Paseo compiles Git and registry installs without node_modules and supplies
 * only its own runtime packages, and its build rejects even a type-only import of anything else.
 */
type PaseoApi = PluginHandlerContext["paseo"];

/**
 * Which providers the plugin wrote under an ID no longer in use may be removed: "all" (the
 * Apply button), or only the listed IDs (a save names the IDs it replaced; the automatic
 * rewrites name none). Entries with a legacy marker are always removed: they come from the
 * plugin's earlier name and nothing else writes them. A broader sweep would let a second install
 * of the plugin, with its own provider IDs, remove this one's providers and the other way round.
 */
export type Sweep = "all" | readonly string[];

/**
 * The top-level keys of a provider entry this plugin owns. Every other key is kept as it is:
 * Paseo's own app writes some into the entry (enabled, paseoTools, additionalModels,
 * shownModels in Paseo 0.19.3, and its schema allows more). The plugin never writes `env`, so an
 * `env` block there was added by hand and is dropped: it could hand the harness routing
 * variables the layer cannot override.
 */
const PLUGIN_KEYS = ["extends", "label", "description", "command", "options", "models", "env"];

/** A project the providers may be written for. Older versions saved any non-empty text. */
export function hasProject(settings: VertexSettings): boolean {
  return PROJECT_ID.test(settings.project);
}

/**
 * The plugin wrote this provider: its description is the current or a legacy marker, alone or
 * followed by ". " as the plugin writes it. A lookalike such as "...plugins" or "...plugin fork"
 * is not enough.
 */
export function isManaged(entry: unknown): boolean {
  const description = (entry as ProviderEntry | undefined)?.description;
  return (
    typeof description === "string" &&
    OWNERSHIP_MARKERS.some((marker) => description === marker || description.startsWith(`${marker}. `))
  );
}

/**
 * Every provider ID the daemon lists (built-ins, ACP providers, other plugins' providers), or
 * null when it cannot say. Asked once per request, with a short timeout: the daemon answers
 * after each provider has reported whether it is available, which a slow provider can delay.
 */
export async function knownProviderIds(paseo: PaseoApi, timeoutMs = 3_000): Promise<Set<string> | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      paseo.providers.listAvailable(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
    if (!result || result.error) return null;
    return new Set(result.providers.map((p) => p.provider));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Provider IDs that belong to someone else: every provider the daemon knows, every unmanaged
 * config entry, and Paseo's built-in names, minus this plugin's own entries. A target set to one
 * of them must never write it, or it would override that provider.
 */
function takenIds(current: Record<string, ProviderEntry>, known: Set<string> | null): Set<string> {
  const taken = new Set<string>([...BUILT_IN_PROVIDER_IDS, ...(known ?? [])]);
  for (const [id, entry] of Object.entries(current)) {
    if (isManaged(entry)) taken.delete(id);
    else taken.add(id);
  }
  return taken;
}

interface ConfigView {
  providers: Record<string, ProviderEntry>;
  /** Paseo removes entries naming a removed provider from here; see apply. */
  metadataGeneration: unknown;
}

async function readConfig(paseo: PaseoApi): Promise<ConfigView> {
  const { config } = await paseo.config.get();
  const c = config as { providers?: Record<string, ProviderEntry>; metadataGeneration?: unknown };
  return { providers: c.providers ?? {}, metadataGeneration: c.metadataGeneration };
}

export async function providerEntries(paseo: PaseoApi): Promise<Record<string, ProviderEntry>> {
  return (await readConfig(paseo)).providers;
}

export async function targetStates(
  paseo: PaseoApi,
  settings: VertexSettings,
  known?: Set<string> | null,
): Promise<TargetState[]> {
  const current = await providerEntries(paseo);
  const taken = takenIds(current, known === undefined ? await knownProviderIds(paseo) : known);
  return TARGETS.map((t) => {
    const o = options(settings, t);
    const entry = current[o.providerId];
    const mine = !!entry && isManaged(entry);
    const models = mine && Array.isArray(entry.models) ? (entry.models as { id: string }[]).map((m) => m.id) : [];
    return { target: t.id, label: t.name, providerId: o.providerId, enabled: o.enabled, present: mine, foreign: taken.has(o.providerId), models };
  });
}

/** JSON with object keys sorted, so entries that differ only in key order compare equal. */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}

interface Plan {
  patch: Record<string, ProviderEntry>;
  remove: Set<string>;
  notes: string[];
}

/** What the plugin's providers should look like now, compared with Paseo's config. Pure. */
function plan(
  settings: VertexSettings,
  current: Record<string, ProviderEntry>,
  taken: Set<string>,
  knownOk: boolean,
  sweep: Sweep,
  variants: Variants | null = null,
): Plan {
  const notes: string[] = [];
  const patch: Record<string, ProviderEntry> = {};
  const remove = new Set<string>();
  const owned = new Set<string>();

  // An ID two harnesses share is left completely alone: writing it for one harness would
  // overwrite the other's provider, and turning one harness off would remove the other's.
  const idCount = new Map<string, number>();
  for (const t of TARGETS) idCount.set(options(settings, t).providerId, (idCount.get(options(settings, t).providerId) ?? 0) + 1);

  for (const t of TARGETS) {
    const o = options(settings, t);
    const models = modelsFor(settings, t);
    owned.add(o.providerId);
    if ((idCount.get(o.providerId) ?? 0) > 1) {
      notes.push(`${t.name}: provider ID "${o.providerId}" is also used by another harness here; nothing is written for it until each harness has its own ID.`);
      continue;
    }
    const existing = current[o.providerId];
    if (taken.has(o.providerId)) {
      notes.push(`${t.name}: provider "${o.providerId}" exists and was not written by this plugin; left alone. Choose another provider ID.`);
      continue;
    }
    const why = !o.enabled
      ? "turned off"
      : !hasProject(settings)
        ? "no valid project set"
        : models.length === 0
          ? "no model it can run is selected"
          : "";
    if (why) {
      if (existing) {
        remove.add(o.providerId);
        notes.push(`${t.name}: ${why}; removing provider "${o.providerId}".`);
      } else {
        notes.push(`${t.name}: ${why}; no provider.`);
      }
      continue;
    }
    if (!existing && !knownOk) {
      // Without the daemon's provider list, an ID not yet in the config could belong to another
      // plugin's provider; only entries this plugin already owns are updated until it answers.
      notes.push(`${t.name}: provider "${o.providerId}" not created yet: Paseo did not list its providers in time. Press Apply to retry.`);
      continue;
    }
    // The base provider's options (the user's own for claude or opencode) carry over: a
    // provider entry with its own options no longer inherits them.
    const baseOptions = current[t.base]?.options as Record<string, unknown> | undefined;
    const kept = existing ? Object.fromEntries(Object.entries(existing).filter(([k]) => !PLUGIN_KEYS.includes(k))) : {};
    // Without a listing (OpenCode failed or was not asked), keep the effort levels the entry
    // already has, so one failed listing does not strip every picker until the next success.
    const entry = { ...kept, ...t.providerConfig(settings, models, baseOptions, variants ?? writtenVariants(existing)) };
    if (!existing || stableJson(existing) !== stableJson(entry)) patch[o.providerId] = entry;
    notes.push(`${t.name}: provider "${o.providerId}" (${o.label}) with ${models.join(", ")}.`);
  }

  for (const [id, entry] of Object.entries(current)) {
    const swept = sweep === "all" || sweep.includes(id) || isLegacy(entry);
    if (!owned.has(id) && isManaged(entry) && swept) {
      remove.add(id);
      notes.push(`Removing "${id}", written earlier by this plugin under an ID no longer in use.`);
    }
  }
  return { patch, remove, notes };
}

/** The effort levels an existing entry offers per model, as variants (without "default"). */
function writtenVariants(entry: ProviderEntry | undefined): Variants | null {
  if (!entry || !Array.isArray(entry.models)) return null;
  const found = new Map<string, string[]>();
  for (const m of entry.models as { id?: unknown; thinkingOptions?: unknown }[]) {
    if (typeof m?.id !== "string" || !Array.isArray(m.thinkingOptions)) continue;
    found.set(m.id, (m.thinkingOptions as { id?: unknown }[]).map((o) => o?.id).filter((id): id is string => typeof id === "string" && id !== "default"));
  }
  return found.size ? found : null;
}

function isLegacy(entry: ProviderEntry): boolean {
  const description = entry.description;
  return typeof description === "string" && LEGACY_MARKERS.some((m) => description === m || description.startsWith(`${m}. `));
}

/**
 * Whether writing `wanted` over `existing` would leave keys behind. Paseo merges a provider
 * patch into the existing entry (nested objects key by key, arrays replaced; verified on Paseo
 * 0.19.3), so a key the new entry no longer has, a base option the user removed or an `env`
 * block added by hand, would otherwise stay for good. A null value is stored as null, and in
 * extraArgs a null means a flag without a value, so null cannot remove a key either.
 */
function lingers(existing: unknown, wanted: unknown): boolean {
  const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  if (!isObject(existing) || !isObject(wanted)) return false;
  return Object.keys(existing).some((k) => !(k in wanted) || lingers(existing[k], wanted[k]));
}

/**
 * Whether Paseo's config differs from what the plugin would write now: an upgrade changed the
 * provider format, the user's base options changed, or the config was edited by hand.
 */
export async function needsApply(
  paseo: PaseoApi,
  settings: VertexSettings,
  known?: Set<string> | null,
  sweep: Sweep = [],
  variants: Variants | null = null,
): Promise<boolean> {
  const current = await providerEntries(paseo);
  const knownIds = known === undefined ? await knownProviderIds(paseo) : known;
  const p = plan(settings, current, takenIds(current, knownIds), knownIds !== null, sweep, variants);
  return Object.keys(p.patch).length > 0 || p.remove.size > 0;
}

type ConfigPatch = Parameters<PaseoApi["config"]["patch"]>[0];

export async function apply(
  paseo: PaseoApi,
  settings: VertexSettings,
  known?: Set<string> | null,
  sweep: Sweep = "all",
  variants: Variants | null = null,
): Promise<{ ok: boolean; notes: string[] }> {
  const config = await readConfig(paseo);
  const current = config.providers;
  const knownIds = known === undefined ? await knownProviderIds(paseo) : known;
  const { patch, remove, notes } = plan(settings, current, takenIds(current, knownIds), knownIds !== null, sweep, variants);
  if (Object.keys(patch).length === 0 && remove.size === 0) return { ok: true, notes };
  // An entry that would keep stale keys is removed first, then written whole. Removing a
  // provider also drops metadataGeneration entries that name it, so that block is put back.
  const rewrite = Object.keys(patch).filter((id) => lingers(current[id], patch[id]));
  let restore = false;
  try {
    if (rewrite.length) {
      await paseo.config.patch({ removeProviders: rewrite } as ConfigPatch);
      restore =
        config.metadataGeneration !== undefined &&
        JSON.stringify((await readConfig(paseo)).metadataGeneration) !== JSON.stringify(config.metadataGeneration);
    }
  } catch (e) {
    notes.push(`Paseo refused the config change: ${e instanceof Error ? e.message : String(e)}`);
    return { ok: false, notes };
  }
  try {
    await paseo.config.patch({
      ...(Object.keys(patch).length ? { providers: patch } : {}),
      ...(remove.size ? { removeProviders: [...remove] } : {}),
      ...(restore ? { metadataGeneration: config.metadataGeneration } : {}),
    } as ConfigPatch);
  } catch (e) {
    notes.push(`Paseo refused the config change: ${e instanceof Error ? e.message : String(e)}`);
    // Put back what the first step removed, so a refused rewrite never loses a provider.
    if (rewrite.length) {
      await paseo.config
        .patch({
          providers: Object.fromEntries(rewrite.map((id) => [id, current[id]])),
          ...(restore ? { metadataGeneration: config.metadataGeneration } : {}),
        } as ConfigPatch)
        .catch(() => notes.push(`Could not restore ${rewrite.join(", ")}; press Apply to write them again.`));
    }
    return { ok: false, notes };
  }
  // The daemon validates and may drop fields it does not support; check what it kept.
  const after = await providerEntries(paseo);
  for (const [id, wanted] of Object.entries(patch)) {
    const kept = after[id];
    const missing = Object.keys(wanted).filter((k) => kept?.[k] === undefined);
    if (missing.length) {
      notes.push(`Paseo did not keep ${missing.join(", ")} on "${id}".`);
      return { ok: false, notes };
    }
  }
  return { ok: true, notes };
}
