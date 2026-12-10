import { claudeTarget } from "./claude";
import { openCodeTarget } from "./opencode";
import type { Target } from "./types";

/** Every harness the plugin can wire to Vertex. */
export const TARGETS: Target[] = [claudeTarget, openCodeTarget];
