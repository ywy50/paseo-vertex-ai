// Vertex AI hostnames and URLs, the way Google's SDKs build them. Plain functions, shared by the
// plugin's own API calls and the OpenCode config it writes.

import { REGION } from "./settings";

/**
 * The API host for a location: the global endpoint, a multi-region endpoint for "us" and "eu",
 * or a regional one. The location becomes part of the hostname the access token is sent to, so
 * anything that is not a plain location name is refused.
 */
export function vertexHost(region: string): string {
  if (!REGION.test(region)) throw new Error(`Not a Vertex region: ${JSON.stringify(region)}`);
  if (region === "global") return "aiplatform.googleapis.com";
  if (region === "us" || region === "eu") return `aiplatform.${region}.rep.googleapis.com`;
  return `${region}-aiplatform.googleapis.com`;
}

/** The versioned API root for a location, as Anthropic's Vertex SDK builds it by default. */
export function vertexApiBase(region: string): string {
  return `https://${vertexHost(region)}/v1`;
}

/** Base URL for Claude models on Vertex, as @ai-sdk/google-vertex/anthropic builds it by default. */
export function anthropicBaseURL(project: string, region: string): string {
  return `${vertexApiBase(region)}/projects/${project}/locations/${region}/publishers/anthropic/models`;
}
