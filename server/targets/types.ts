import { MODEL_ID } from "../../shared/families";
import type { Variants } from "../opencode-variants";
import type { TargetKey, TargetOptions, VertexSettings } from "../../shared/settings";

/** Written into each provider the plugin owns, so it can find and remove its own entries. */
export const MANAGED_MARKER = "Managed by the vertex-ai Paseo plugin";

/**
 * Markers written by earlier builds, before the plugin was renamed from paseo-vertex-models
 * to vertex-ai. Providers carrying one are still the plugin's own: apply rewrites them with
 * MANAGED_MARKER, or removes them when their ID is no longer in use. Never written.
 */
export const LEGACY_MARKERS: readonly string[] = ["Managed by the paseo-vertex-models plugin"];

/** Every description prefix that marks a provider as this plugin's own. */
export const OWNERSHIP_MARKERS: readonly string[] = [MANAGED_MARKER, ...LEGACY_MARKERS];

/**
 * A harness that gets a Vertex-backed Paseo provider. Each target extends one of Paseo's
 * first-class providers (claude, opencode, ...) and points it at Vertex.
 * Add a target: implement this interface, add its options under `targets` in
 * shared/settings.ts, list it in server/targets/index.ts, and add its row to TARGETS in
 * client/settings-screen.tsx.
 */
export interface Target {
  /** Key under settings.targets. */
  id: TargetKey;
  /** Harness name shown in the settings screen. */
  name: string;
  /** The Paseo provider the entry extends; its configured options carry over. */
  base: "claude" | "opencode";
  /** Which selected models this harness can run. */
  supports(modelId: string): boolean;
  /**
   * Optional: environment variables added to each agent opened on this target's provider,
   * through the plugin's agent.open.before hook. For settings a provider's static `env`
   * cannot deliver, or that must be in place before the harness reads its own settings.
   * They also reach the agent's shell, so keep them to what the harness needs.
   */
  launchEnv?(settings: VertexSettings, models: string[]): Record<string, string>;
  /**
   * The agents.providers entry. Called only with at least one supported model selected.
   * `variants` are OpenCode's effort levels per model, when they could be listed.
   */
  providerConfig(settings: VertexSettings, models: string[], baseOptions?: Record<string, unknown>, variants?: Variants | null): Record<string, unknown>;
}

export function options(settings: VertexSettings, target: Target): TargetOptions {
  return settings.targets[target.id];
}

/** The saved models this target runs. IDs that are not plain model IDs never reach a config. */
export function modelsFor(settings: VertexSettings, target: Target): string[] {
  return settings.models.filter((m) => MODEL_ID.test(m) && target.supports(m));
}

export function modelLabel(settings: VertexSettings, id: string): string {
  return settings.modelLabel.replaceAll("{id}", id);
}

export function description(settings: VertexSettings): string {
  return `${MANAGED_MARKER}. Vertex AI, project ${settings.project}, region ${settings.region}.`;
}
