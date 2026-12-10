// Keep Paseo's provider config in line with the saved settings.
//
// Each enabled target with a project and at least one model gets one agents.providers entry,
// written through the Paseo SDK's config.patch. The daemon applies it at once, without a
// restart. Entries the plugin wrote earlier under another ID (after a rename) are removed.

import type { PaseoApi } from "@getpaseo/client";
import type { VertexSettings } from "../shared/settings";
import { TARGETS } from "./targets";
import { OWNERSHIP_MARKERS, modelsFor, options } from "./targets/types";

type ProviderEntry = Record<string, unknown>;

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

export async function providerEntries(paseo: PaseoApi): Promise<Record<string, ProviderEntry>> {
  const { config } = await paseo.config.get();
  return ((config as { providers?: Record<string, ProviderEntry> }).providers ?? {}) as Record<string, ProviderEntry>;
}

export async function targetStates(paseo: PaseoApi, settings: VertexSettings): Promise<TargetState[]> {
  const current = await providerEntries(paseo);
  return TARGETS.map((t) => {
    const o = options(settings, t);
    const entry = current[o.providerId];
    const mine = !!entry && isManaged(entry);
    const models = mine && Array.isArray(entry.models) ? (entry.models as { id: string }[]).map((m) => m.id) : [];
    return { target: t.id, label: t.name, providerId: o.providerId, enabled: o.enabled, present: mine, foreign: !!entry && !mine, models };
  });
}

export async function apply(paseo: PaseoApi, settings: VertexSettings): Promise<{ ok: boolean; notes: string[] }> {
  const notes: string[] = [];
  const current = await providerEntries(paseo);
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
    if (existing && !isManaged(existing)) {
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
    patch[o.providerId] = t.providerConfig(settings, models);
    notes.push(`${t.name}: provider "${o.providerId}" (${o.label}) with ${models.join(", ")}.`);
  }

  for (const [id, entry] of Object.entries(current)) {
    if (!owned.has(id) && isManaged(entry)) {
      remove.add(id);
      notes.push(`Removing "${id}", written earlier by this plugin under an ID no longer in use.`);
    }
  }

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
