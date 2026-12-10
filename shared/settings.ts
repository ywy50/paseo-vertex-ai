import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { DEFAULT_FAMILIES } from "./families";

/** A Vertex location: "global" or a region such as "us-east5". */
export const REGION = /^[a-z][a-z0-9-]*$/;

const providerIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]*$/, "lowercase letters, digits and dashes, starting with a letter");

/** One harness that gets a Vertex-backed Paseo provider. */
function targetSchema(defaults: { providerId: string; label: string; command: string }) {
  return z.object({
    enabled: z.boolean().default(true),
    /** agents.providers key the plugin owns. */
    providerId: providerIdSchema.default(defaults.providerId),
    label: z.string().min(1).default(defaults.label),
    /** The harness executable, resolved on the daemon's PATH. */
    command: z.string().min(1).default(defaults.command),
  });
}

export const vertexSettingsSchema = z.object({
  /** GCP project that is billed and whose Model Garden access counts. */
  project: z.string().default(""),
  /** "global", or a region such as "us-east5". It becomes part of the API hostname, so only
   * lowercase letters, digits and dashes are accepted. */
  // Lowercased first, so a region stored in capitals by an earlier version still loads; a
  // stored value that is still invalid falls back to global instead of invalidating the
  // whole document (which would leave the screen only a Reset).
  region: z
    .string()
    .trim()
    .toLowerCase()
    .regex(REGION, "lowercase letters, digits and dashes, such as global or us-east5")
    .default("global")
    .catch("global"),
  /** Families (shared/families.ts) that Discover lists and probes. */
  families: z.array(z.string()).default(DEFAULT_FAMILIES),
  /** Vertex model IDs to offer, such as claude-sonnet-5-5 or gemini-4-argon. */
  models: z.array(z.string().min(1)).default([]),
  /** Picker label for each model. {id} is the Vertex model ID. */
  modelLabel: z.string().min(1).default("vertex-{id}"),
  targets: z
    .object({
      claude: targetSchema({ providerId: "claude-vertex", label: "Claude (Vertex)", command: "claude" }).prefault({}),
      opencode: targetSchema({ providerId: "opencode-vertex", label: "OpenCode (Vertex)", command: "opencode" }).prefault({}),
    })
    .prefault({}),
});

export type VertexSettings = z.output<typeof vertexSettingsSchema>;
export type TargetKey = keyof VertexSettings["targets"];
export type TargetOptions = VertexSettings["targets"][TargetKey];

export const vertexSettings = defineSettings({
  id: "vertex",
  scope: "host",
  version: 1,
  schema: vertexSettingsSchema,
});
