// The settings screen's text-field draft and how it becomes a settings document. Plain
// functions, shared so they can be tested without React Native.

import { REGION, type TargetKey, type VertexSettings } from "./settings";

export const PROVIDER_ID = /^[a-z][a-z0-9-]*$/;
export const TARGET_KEYS: TargetKey[] = ["claude", "opencode"];

export interface TargetDraft {
  providerId: string;
  label: string;
  command: string;
}

export interface Draft {
  project: string;
  region: string;
  modelLabel: string;
  targets: Record<TargetKey, TargetDraft>;
}

export function draftOf(v: VertexSettings): Draft {
  const targets = {} as Record<TargetKey, TargetDraft>;
  for (const key of TARGET_KEYS) {
    const t = v.targets[key];
    targets[key] = { providerId: t.providerId, label: t.label, command: t.command };
  }
  return { project: v.project, region: v.region, modelLabel: v.modelLabel, targets };
}

/** Lowercase and trimmed, as Vertex locations are written. */
export function normalizeRegion(text: string): string {
  return text.trim().toLowerCase();
}

/**
 * The document the text fields describe. A field that is empty or invalid keeps its saved
 * value, so a half-typed entry never reaches Paseo's config (clearing the project while
 * typing a new one must not remove the provider).
 *
 * Provider IDs: each harness takes its typed ID only if it is valid, and only if the final IDs
 * are all different. If an edit would give two harnesses the same ID, every harness keeps its
 * saved ID, because a shared ID would make one harness overwrite or remove the other's provider.
 */
export function fromDraft(values: VertexSettings, d: Draft): VertexSettings {
  const keep = (text: string, saved: string) => text.trim() || saved;
  const wanted = Object.fromEntries(
    TARGET_KEYS.map((key) => {
      const typed = d.targets[key].providerId.trim();
      return [key, PROVIDER_ID.test(typed) ? typed : values.targets[key].providerId];
    }),
  ) as Record<TargetKey, string>;
  const unique = new Set(Object.values(wanted)).size === TARGET_KEYS.length;
  const targets = { ...values.targets };
  for (const key of TARGET_KEYS) {
    const saved = values.targets[key];
    const t = d.targets[key];
    targets[key] = {
      ...saved,
      providerId: unique ? wanted[key] : saved.providerId,
      label: keep(t.label, saved.label),
      command: keep(t.command, saved.command),
    };
  }
  const region = normalizeRegion(d.region);
  return {
    ...values,
    project: keep(d.project, values.project),
    region: REGION.test(region) ? region : values.region,
    modelLabel: d.modelLabel.includes("{id}") ? d.modelLabel.trim() : values.modelLabel,
    targets,
  };
}

/** Provider IDs that two harnesses would share if the draft were saved as typed. */
export function clashingIds(d: Draft): Set<string> {
  const seen = new Map<string, number>();
  for (const key of TARGET_KEYS) {
    const id = d.targets[key].providerId.trim();
    seen.set(id, (seen.get(id) ?? 0) + 1);
  }
  return new Set([...seen].filter(([, n]) => n > 1).map(([id]) => id));
}
