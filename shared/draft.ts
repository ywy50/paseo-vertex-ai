// The settings screen's text-field draft and how it becomes a settings document. Plain
// functions, shared so they can be tested without React Native.

import { type TargetKey, type VertexSettings, vertexSettingsSchema } from "./settings";

export const PROVIDER_ID = /^[a-z][a-z0-9-]*$/;
/** Paseo's own provider IDs. A plugin provider with one of these would override the built-in. */
export const BUILT_IN_PROVIDER_IDS = ["claude", "codex", "copilot", "opencode", "pi", "omp", "acp", "antigravity", "muse"];

/** A provider ID this plugin may write: valid, and not one of Paseo's built-in providers. */
export function usableProviderId(id: string): boolean {
  return PROVIDER_ID.test(id) && !BUILT_IN_PROVIDER_IDS.includes(id);
}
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
  /**
   * The fields edited here since the last save that took them, as "project", "region",
   * "modelLabel" or "<target>.<field>". Only these overlay the saved settings, so a field changed
   * on another device and not touched here is never written back with its old text.
   */
  touched: string[];
}

/**
 * A Google Cloud project ID: 6 to 30 lowercase letters, digits and dashes, starting with a letter
 * and not ending with a dash, optionally after an older domain prefix such as "example.com:".
 */
export const PROJECT_ID = /^(?:[a-z][a-z0-9.-]*[a-z0-9]:)?[a-z][a-z0-9-]{4,28}[a-z0-9]$/;

/**
 * A location the screen may save: global, the us and eu multi-regions, or a region such as
 * us-east5 or europe-west4. Stricter than the stored REGION rule, which older documents must
 * still pass, so a half-typed "us-e" is never taken for a location.
 */
export const LOCATION = /^(?:global|us|eu|[a-z]+-[a-z]+[0-9]+)$/;

/** The text a draft field holds, by its touched name ("project", "claude.label", ...). */
export function textOf(d: Draft, field: string): string {
  if (field === "project" || field === "region" || field === "modelLabel") return d[field];
  const [key, name] = field.split(".") as [TargetKey, keyof TargetDraft];
  return d.targets[key]?.[name] ?? "";
}

/** The saved value a draft field stands for. */
function savedOf(values: VertexSettings, field: string): string {
  if (field === "project" || field === "region" || field === "modelLabel") return values[field];
  const [key, name] = field.split(".") as [TargetKey, keyof TargetDraft];
  return values.targets[key]?.[name] ?? "";
}

/** The text as it would be saved: trimmed, and the region also lowercased. */
function normalized(field: string, text: string): string {
  return field === "region" ? normalizeRegion(text) : text.trim();
}

/**
 * Whether the project or region typed here differs from the saved one. Those two are saved
 * only on purpose (Use, Discover, or leaving the screen), never while typing: a pause after
 * "acme-dev" while typing "acme-dev-sandbox" would otherwise point every provider at another
 * real project.
 */
export function placeEdited(d: Draft, values: VertexSettings): boolean {
  return (["project", "region"] as const).some((f) => d.touched.includes(f) && normalized(f, d[f]) !== values[f]);
}

export function draftOf(v: VertexSettings): Draft {
  const targets = {} as Record<TargetKey, TargetDraft>;
  for (const key of TARGET_KEYS) {
    const t = v.targets[key];
    targets[key] = { providerId: t.providerId, label: t.label, command: t.command };
  }
  return { project: v.project, region: v.region, modelLabel: v.modelLabel, targets, touched: [] };
}

/**
 * The draft with every untouched field taken from the saved settings. A field whose text
 * already saves as the stored value keeps its text, so a trailing space or capitals typed here
 * are not replaced (and the input not reset) after this screen's own save.
 */
export function refreshDraft(current: Draft, values: VertexSettings): Draft {
  const fresh = draftOf(values);
  const pick = (field: string, mine: string, theirs: string) =>
    current.touched.includes(field) || normalized(field, mine) === theirs ? mine : theirs;
  const targets = {} as Record<TargetKey, TargetDraft>;
  for (const key of TARGET_KEYS) {
    const mine = current.targets[key];
    const theirs = fresh.targets[key];
    targets[key] = {
      providerId: pick(`${key}.providerId`, mine.providerId, theirs.providerId),
      label: pick(`${key}.label`, mine.label, theirs.label),
      command: pick(`${key}.command`, mine.command, theirs.command),
    };
  }
  return {
    project: pick("project", current.project, fresh.project),
    region: pick("region", current.region, fresh.region),
    modelLabel: pick("modelLabel", current.modelLabel, fresh.modelLabel),
    targets,
    touched: current.touched,
  };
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
export function fromDraft(values: VertexSettings, d: Draft, opts: { place?: boolean } = {}): VertexSettings {
  const place = opts.place ?? true;
  const touched = (field: string) => d.touched.includes(field);
  const keep = (field: string, text: string, saved: string) => (touched(field) ? text.trim() || saved : saved);
  const wanted = Object.fromEntries(
    TARGET_KEYS.map((key) => {
      const typed = d.targets[key].providerId.trim();
      return [key, touched(`${key}.providerId`) && usableProviderId(typed) ? typed : values.targets[key].providerId];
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
      label: keep(`${key}.label`, t.label, saved.label),
      command: keep(`${key}.command`, t.command, saved.command),
    };
  }
  const region = normalizeRegion(d.region);
  const project = d.project.trim();
  return {
    ...values,
    project: place && touched("project") && PROJECT_ID.test(project) ? project : values.project,
    region: place && touched("region") && LOCATION.test(region) ? region : values.region,
    modelLabel: touched("modelLabel") && d.modelLabel.includes("{id}") ? d.modelLabel.trim() : values.modelLabel,
    targets,
  };
}

/**
 * The touched fields whose text is not yet what `values` holds: rejected entries (a half-typed
 * project ID, an emptied label, a clashing provider ID) and anything typed after the save was
 * built. They stay touched, so a re-sync does not replace text the user is still working on.
 */
export function stillTouched(d: Draft, values: VertexSettings): string[] {
  return d.touched.filter((field) => normalized(field, textOf(d, field)) !== savedOf(values, field));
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

/**
 * The newest saved settings: the cached document if it is a complete, valid one, else the
 * fallback. See freshSettings in client/settings-screen.tsx for why the cache is newer.
 */
export function newestSettings(
  cached: unknown,
  fallback: { values: VertexSettings; revision: string },
): { values: VertexSettings; revision: string } {
  const entry = cached as { revision?: unknown; values?: unknown } | undefined;
  if (typeof entry?.revision === "string" && entry.values !== undefined) {
    const parsed = vertexSettingsSchema.safeParse(entry.values);
    if (parsed.success) return { values: parsed.data, revision: entry.revision };
  }
  return fallback;
}
