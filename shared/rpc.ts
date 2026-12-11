import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const probeKind = z.enum(["ok", "not_enabled", "data_sharing", "denied", "blocked", "error"]);
export type ProbeKind = z.output<typeof probeKind>;

export const discoveredModel = z.object({
  id: z.string(),
  publisher: z.enum(["anthropic", "google", "maas"]),
  kind: probeKind,
  status: z.number(),
  detail: z.string(),
  /** Response time of the probe, for callable models. */
  ms: z.number().optional(),
});
export type DiscoveredModel = z.output<typeof discoveredModel>;

/** List the selected families' models in Model Garden and send each a 16-token request. */
export const discoverRpc = defineRpc({
  name: "vertex.discover",
  input: z.object({ project: z.string().min(1), region: z.string().min(1), families: z.array(z.string()) }),
  output: z.object({
    ok: z.boolean(),
    error: z.string().optional(),
    credentials: z.string().optional(),
    notes: z.array(z.string()).optional(),
    models: z.array(discoveredModel),
  }),
});

export const targetState = z.object({
  target: z.string(),
  label: z.string(),
  providerId: z.string(),
  enabled: z.boolean(),
  /** Whether Paseo's config currently has this plugin's provider under the ID. */
  present: z.boolean(),
  /** The ID is taken by a provider this plugin did not write. */
  foreign: z.boolean(),
  models: z.array(z.string()),
});
export type TargetState = z.output<typeof targetState>;

/**
 * Write (or remove) the Paseo provider of every target from the saved settings. Providers this
 * plugin wrote under an ID no longer in use are removed only when named in `renamed` (the IDs a
 * save just replaced) or with `sweep` (the Apply button), never by the automatic rewrites: a
 * second install of the plugin would otherwise remove this one's providers.
 */
export const applyRpc = defineRpc({
  name: "vertex.apply",
  input: z.object({ renamed: z.array(z.string()).optional(), sweep: z.boolean().optional() }),
  output: z.object({
    ok: z.boolean(),
    notes: z.array(z.string()),
    targets: z.array(targetState),
  }),
});

export const discoveryResult = z.object({
  project: z.string(),
  region: z.string(),
  families: z.array(z.string()),
  at: z.string(),
  credentials: z.string().optional(),
  models: z.array(discoveredModel),
});
export type DiscoveryResult = z.output<typeof discoveryResult>;

/** What Paseo's config holds for each target right now, and the last discovery. */
export const statusRpc = defineRpc({
  name: "vertex.status",
  input: z.object({}),
  output: z.object({
    targets: z.array(targetState),
    lastApply: z.array(z.string()),
    /** Kept in the plugin process, so reopening the screen does not probe again. */
    discovery: discoveryResult.optional(),
  }),
});
