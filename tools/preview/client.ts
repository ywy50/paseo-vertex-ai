// Stand-in for @getpaseo/plugin/client: demo settings and canned RPC answers, no daemon.
import { useState } from "react";

const now = new Date("2026-12-10T03:00:00Z").toISOString();
const ok = (id: string, publisher: string, ms: number) => ({ id, publisher, kind: "ok", status: 200, detail: "callable", ms });
const no = (id: string, publisher: string) => ({ id, publisher, kind: "not_enabled", status: 404, detail: "not available to this project" });
export const demoModels = [
  ok("claude-opus-5-5", "anthropic", 1275), ok("claude-sonnet-5-5", "anthropic", 980), ok("claude-haiku-5-5", "anthropic", 640),
  no("claude-opus-5", "anthropic"), no("claude-sonnet-4-6", "anthropic"),
  { id: "claude-fable-5-2", publisher: "anthropic", kind: "data_sharing", status: 403, detail: "needs publisher data sharing" },
  ok("gemini-4-argon", "google", 2663), ok("gemini-4-hydrogen", "google", 936), no("gemini-4-neon", "google"),
  ok("deepseek-ai/deepseek-v4.1-flash-maas", "maas", 1768), ok("zai-org/glm-5.2-maas", "maas", 687),
  no("meta/llama-4-maverick-17b-128e-instruct-maas", "maas"),
  { id: "claude-fable-5-1", publisher: "anthropic", kind: "data_sharing", status: 403, detail: "needs publisher data sharing" },
  { id: "xai/grok-4.7", publisher: "maas", kind: "blocked", status: 400, detail: "blocked by an organization policy" },
];

export function useRpc(contract: { name: string }) {
  return async (input: Record<string, unknown>) => {
    if (contract.name === "vertex.discover") {
      await new Promise((r) => setTimeout(r, 150));
      return { ok: true, credentials: "ADC user credentials (~/.config/gcloud/application_default_credentials.json)", notes: [], models: demoModels };
    }
    if (contract.name === "vertex.status")
      return {
        targets: [
          { target: "claude", label: "Claude Code", providerId: "claude-vertex", enabled: true, present: true, foreign: false, models: ["claude-opus-5-5", "claude-sonnet-5-5"] },
          { target: "opencode", label: "OpenCode", providerId: "opencode-vertex", enabled: true, present: true, foreign: false, models: ["google-vertex-anthropic/claude-opus-5-5@default", "google-vertex-anthropic/claude-sonnet-5-5@default", "google-vertex/gemini-4-argon", "google-vertex/deepseek-ai/deepseek-v4.1-flash-maas"] },
        ],
        lastApply: [],
        discovery: undefined,
      };
    if (contract.name === "vertex.apply") return { ok: true, notes: [], targets: [] };
    throw new Error(`Unknown preview RPC ${contract.name} ${JSON.stringify(input)}`);
  };
}

export function useSettings(definition: { schema: { parse(value: unknown): any } }) {
  const [state, setState] = useState(() => ({
    values: definition.schema.parse({
      project: "demo-project",
      region: "global",
      families: ["claude-opus", "claude-sonnet", "claude-haiku", "claude-fable", "gemini-4", "deepseek", "glm", "grok"],
      models: ["claude-opus-5-5", "claude-sonnet-5-5", "gemini-4-argon", "gemini-4-neon", "deepseek-ai/deepseek-v4.1-flash-maas"],
    }),
    revision: 1,
  }));
  return {
    status: "ready" as const,
    values: state.values,
    revision: String(state.revision),
    saving: false,
    saveError: null,
    save: async (values: unknown, revision: string) => {
      if (revision !== String(state.revision)) return false;
      setState((s) => ({ values, revision: s.revision + 1 }));
      return true;
    },
    reset: async () => true,
    reload: async () => {},
  };
}
export const now_ = now;
