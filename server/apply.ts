// Keep Paseo's provider config in line with the saved settings.
//
// Each enabled target with a project and at least one model gets one agents.providers entry,
// written through the Paseo SDK's config.patch. The daemon applies it at once, without a
// restart. Entries the plugin wrote earlier under another ID (after a rename) are removed.

import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { VertexSettings } from "../shared/settings";
import { TARGETS } from "./targets";
import { BUILT_IN_PROVIDER_IDS } from "../shared/draft";
import { OWNERSHIP_MARKERS, modelsFor, options } from "./targets/types";

type ProviderEntry = Record<string, unknown>;
/**
 * The Paseo SDK client handlers receive. Taken from @getpaseo/plugin/server, not imported from
 * @getpaseo/client: Paseo compiles Git and registry installs without node_modules and supplies
 * only its own runtime packages, and its build rejects even a type-only import of anything else.
 */
type PaseoApi = PluginHandlerContext["paseo"];

export interface TargetState {
  target: string;
  label: string;
  providerId: string;
  enabled: boolean;
  /** Paseo's config has this plugin's provider under the target's ID. */
  present: boolean;
  /** The ID is taken by a provider this plugin did not write. */
  foreign: boolean;
  models: string[];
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
  try {
    const result = await Promise.race([
      paseo.providers.listAvailable(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
    ]);
    if (!result || result.error) return null;
    return new Set(result.providers.map((p) => p.provider));
  } catch {
    return null;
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

export async function providerEntries(paseo: PaseoApi): Promise<Record<string, ProviderEntry>> {
  const { config } = await paseo.config.get();
  return ((config as { providers?: Record<string, ProviderEntry> }).providers ?? {}) as Record<string, ProviderEntry>;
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
      : !settings.project
        ? "no project set"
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
    const entry = t.providerConfig(settings, models, baseOptions);
    if (!existing || stableJson(existing) !== stableJson(entry)) patch[o.providerId] = entry;
    notes.push(`${t.name}: provider "${o.providerId}" (${o.label}) with ${models.join(", ")}.`);
  }

  for (const [id, entry] of Object.entries(current)) {
    if (!owned.has(id) && isManaged(entry)) {
      remove.add(id);
      notes.push(`Removing "${id}", written earlier by this plugin under an ID no longer in use.`);
    }
  }
  return { patch, remove, notes };
}

/**
 * Whether Paseo's config differs from what the plugin would write now: an upgrade changed the
 * provider format, the user's base options changed, or the config was edited by hand.
 */
export async function needsApply(paseo: PaseoApi, settings: VertexSettings, known?: Set<string> | null): Promise<boolean> {
  const current = await providerEntries(paseo);
  const knownIds = known === undefined ? await knownProviderIds(paseo) : known;
  const p = plan(settings, current, takenIds(current, knownIds), knownIds !== null);
  return Object.keys(p.patch).length > 0 || p.remove.size > 0;
}

export async function apply(
  paseo: PaseoApi,
  settings: VertexSettings,
  known?: Set<string> | null,
): Promise<{ ok: boolean; notes: string[] }> {
  const current = await providerEntries(paseo);
  const knownIds = known === undefined ? await knownProviderIds(paseo) : known;
  const { patch, remove, notes } = plan(settings, current, takenIds(current, knownIds), knownIds !== null);
  if (Object.keys(patch).length === 0 && remove.size === 0) return { ok: true, notes };
  try {
    await paseo.config.patch({
      ...(Object.keys(patch).length ? { providers: patch } : {}),
      ...(remove.size ? { removeProviders: [...remove] } : {}),
    } as Parameters<PaseoApi["config"]["patch"]>[0]);
  } catch (e) {
    notes.push(`Paseo refused the config change: ${e instanceof Error ? e.message : String(e)}`);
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
