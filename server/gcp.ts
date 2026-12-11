// Google credentials, the Model Garden catalogs (Anthropic, Google and partner publishers, plus
// models.dev for partner IDs the catalogs miss), and a real call to each model.
//
// Credentials are Application Default Credentials, the same ones Claude Code's Vertex mode
// uses, so a model that answers here also answers there. The plugin reads the ADC file
// itself; gcloud is used only as a fallback for credential types it does not handle.

import { createSign } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { execCommand } from "@getpaseo/plugin/server";
import { MAAS_PUBLISHERS, maasEndpointModel, publisherOf } from "../shared/families";
import { vertexHost } from "../shared/vertex";
import type { DiscoveredModel, ProbeKind } from "../shared/rpc";

const SCOPE = "https://www.googleapis.com/auth/cloud-platform";
const TOKEN_URL = "https://oauth2.googleapis.com/token";

export interface AccessToken {
  token: string;
  /** Where it came from, for the settings screen. Never contains the secret. */
  source: string;
}

/** The current token, tied to the credentials it came from (`key`), until shortly before expiry. */
let cached: { token: AccessToken; expires: number; key: string } | null = null;
/** One refresh at a time: concurrent probes wait for the same token instead of each fetching. */
let refreshing: Promise<AccessToken> | null = null;
const TOKEN_TIMEOUT_MS = 15_000;

function adcPath(): string {
  return process.env.GOOGLE_APPLICATION_CREDENTIALS || join(homedir(), ".config", "gcloud", "application_default_credentials.json");
}

async function postForm(url: string, form: Record<string, string>): Promise<{ access_token: string; expires_in?: number }> {
  // The timeout covers the body too: a response whose headers arrive but whose body stalls would
  // otherwise hold the shared token refresh, and every sign-in after it, until a plugin reload.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TOKEN_TIMEOUT_MS);
  let res: Response;
  let body: { access_token?: string; expires_in?: number; error_description?: string; error?: string };
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
      signal: controller.signal,
    });
    body = (await res.json().catch(() => {
      if (controller.signal.aborted) throw new Error("Google did not finish answering the sign-in request in time");
      return {};
    })) as typeof body;
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok || !body.access_token) {
    throw new Error(`token exchange failed (HTTP ${res.status}): ${body.error_description || body.error || "no detail"}`);
  }
  return { access_token: body.access_token, expires_in: body.expires_in };
}

function serviceAccountAssertion(clientEmail: string, privateKey: string): string {
  const now = Math.floor(Date.now() / 1000);
  const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const unsigned = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ iss: clientEmail, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 })}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(privateKey).toString("base64url");
  return `${unsigned}.${signature}`;
}

/**
 * Identifies the credentials a token belongs to: the ADC file and when it last changed. After
 * `gcloud auth application-default login` as another account, the key changes and the cached
 * token is dropped, though Google would still accept it.
 */
async function credentialsKey(): Promise<string> {
  const path = adcPath();
  try {
    return `${path}:${(await stat(path)).mtimeMs}`;
  } catch {
    return `${path}:missing`;
  }
}

async function fromAdcFile(key: string): Promise<AccessToken | null> {
  const path = adcPath();
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    return null; // no file: gcloud may still know other credentials
  }
  let creds: Record<string, string>;
  try {
    creds = JSON.parse(text);
  } catch {
    throw new Error(`The Application Default Credentials file ${path} is not valid JSON. Run gcloud auth application-default login again.`);
  }
  if (creds.type === "authorized_user") {
    const r = await postForm(TOKEN_URL, {
      grant_type: "refresh_token",
      client_id: creds.client_id,
      client_secret: creds.client_secret,
      refresh_token: creds.refresh_token,
    });
    remember(r.access_token, r.expires_in, `ADC user credentials (${path})`, key);
  } else if (creds.type === "service_account") {
    const r = await postForm(TOKEN_URL, {
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: serviceAccountAssertion(creds.client_email, creds.private_key),
    });
    remember(r.access_token, r.expires_in, `service account ${creds.client_email}`, key);
  } else {
    return null; // external_account, impersonation and others: leave them to gcloud
  }
  return cached!.token;
}

async function fromGcloud(key: string): Promise<AccessToken | null> {
  try {
    const { stdout } = await execCommand("gcloud", ["auth", "application-default", "print-access-token"], { timeout: TOKEN_TIMEOUT_MS });
    const token = stdout.trim();
    if (!token) return null;
    // gcloud may hand back a cached token close to its expiry, and says nothing about when;
    // keep it only briefly.
    remember(token, 420, "gcloud auth application-default", key);
    return cached!.token;
  } catch {
    return null;
  }
}

function remember(token: string, expiresIn: number | undefined, source: string, key: string) {
  cached = { token: { token, source }, expires: Date.now() + Math.max(60, (expiresIn ?? 3600) - 120) * 1000, key };
}

export async function accessToken(): Promise<AccessToken> {
  const key = await credentialsKey();
  if (cached && cached.key === key && cached.expires > Date.now()) return cached.token;
  refreshing ??= (async () => {
    try {
      const token = (await fromAdcFile(key)) ?? (await fromGcloud(key));
      if (!token) {
        throw new Error(
          `No Application Default Credentials found at ${adcPath()}, and gcloud gave none. ` +
            "On the daemon machine run: gcloud auth application-default login",
        );
      }
      return token;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/** Forget the cached token, as after a 401. */
export function dropToken(): void {
  cached = null;
}

/** The API host for a location; see shared/vertex.ts. */
export function host(region: string): string {
  return vertexHost(region);
}

function errorMessage(body: unknown): string {
  const first = Array.isArray(body) ? body[0] : body;
  const err = (first as { error?: unknown } | undefined)?.error;
  if (err && typeof err === "object") return String((err as { message?: string }).message ?? "");
  return err ? String(err) : "";
}

/**
 * A model that never answers counts as failed after this long, its retry included, instead of
 * stalling discovery. The whole discovery also has a deadline (DISCOVERY_DEADLINE_MS in
 * index.server.ts) below Paseo's 30 s limit for a plugin request.
 */
const PROBE_TIMEOUT_MS = 12_000;

async function call(
  method: string,
  url: string,
  project: string,
  body?: unknown,
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<{ status: number; body: unknown; ms: number; timedOut?: boolean }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();
  try {
    // The token counts against this call's budget too, so a slow refresh cannot push the
    // discovery past its deadline.
    const token = await new Promise<string>((resolve, reject) => {
      controller.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      accessToken().then((t) => resolve(t.token), reject);
    });
    const res = await fetch(url, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "x-goog-user-project": project,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    // A 401 means the cached token is no longer accepted (expired, or the account changed).
    if (res.status === 401) dropToken();
    return { status: res.status, body: await res.json().catch(() => ({})), ms: Date.now() - started };
  } catch (e) {
    const timedOut = controller.signal.aborted;
    const message = timedOut ? `timed out after ${timeoutMs / 1000} s` : e instanceof Error ? e.message : String(e);
    return { status: 0, body: { error: { message } }, ms: Date.now() - started, timedOut };
  } finally {
    clearTimeout(timer);
  }
}

/** A publisher's model IDs in the Model Garden catalog. Listing does not mean callable. */
export async function listCatalog(project: string, region: string, publisher: string, timeoutMs = 15_000): Promise<string[]> {
  const ids: string[] = [];
  let page = "";
  for (;;) {
    const url = `https://${host(region)}/v1beta1/publishers/${publisher}/models?pageSize=100${page}`;
    const r = await call("GET", url, project, undefined, timeoutMs);
    if (r.status !== 200) {
      throw new Error(`Could not list the ${publisher} catalog (HTTP ${r.status}). ${errorMessage(r.body).slice(0, 200)}`);
    }
    const body = r.body as { publisherModels?: { name: string }[]; nextPageToken?: string };
    ids.push(...(body.publisherModels ?? []).map((m) => m.name.split("/").pop()!));
    if (!body.nextPageToken) return ids;
    page = `&pageToken=${encodeURIComponent(body.nextPageToken)}`;
  }
}

/**
 * Partner (model-as-a-service) model IDs. Model Garden's catalog lists only some of them
 * (Mistral, Grok); others, such as DeepSeek, are callable but missing from it. So the IDs
 * come from the catalogs plus models.dev, the public catalog OpenCode uses, limited to
 * models that support tool calls, which an agent needs. Either source may fail on its own.
 */
export async function listPartnerModels(
  project: string,
  region: string,
  deadline = Infinity,
): Promise<{ ids: string[]; notes: string[] }> {
  const budget = (ms: number) => Math.max(1, Math.min(ms, deadline - Date.now()));
  const ids = new Set<string>();
  const notes: string[] = [];
  // In parallel: each catalog is one or two quick requests, and they must not add up.
  const catalogs = await Promise.all(
    MAAS_PUBLISHERS.map((publisher) =>
      listCatalog(project, region, publisher, budget(8_000)).then(
        (list) => list.map((id) => (publisher === "mistralai" ? id : `${publisher}/${id}`)),
        // An empty or unknown publisher is not worth reporting; models.dev covers the rest.
        () => [] as string[],
      ),
    ),
  );
  catalogs.flat().forEach((id) => ids.add(id));
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), budget(6_000));
    let catalog: Record<string, { models?: Record<string, { tool_call?: boolean }> }>;
    try {
      const res = await fetch("https://models.dev/api.json", { signal: controller.signal });
      catalog = (await res.json()) as typeof catalog; // inside the timeout, like the request
    } finally {
      clearTimeout(timer);
    }
    for (const [id, model] of Object.entries(catalog["google-vertex"]?.models ?? {})) {
      if (publisherOf(id) === "maas" && model.tool_call !== false) ids.add(id);
    }
  } catch (e) {
    notes.push(`models.dev was not reachable (${e instanceof Error ? e.message : String(e)}); partner models come from Model Garden only.`);
  }
  return { ids: [...ids], notes };
}

export function classify(status: number, body: unknown, timedOut?: boolean): [ProbeKind, string] {
  if (status === 200) return ["ok", "callable"];
  if (timedOut) return ["error", "no answer in time"];
  const msg = errorMessage(body) || "no detail";
  if (/constraint/i.test(msg)) return ["blocked", "blocked by an organization policy"];
  if (status === 404) return ["not_enabled", "not available to this project"];
  if (status === 403 && msg.includes("requires data sharing")) return ["data_sharing", "needs publisher data sharing"];
  if (status === 403) return ["denied", `permission denied: ${msg.split(". ")[0].slice(0, 80)}`];
  if (status === 429) return ["error", "quota or rate limit"];
  return ["error", msg.split(". ")[0].slice(0, 100)];
}

/** A 400 that says the output budget is too small for the model's thinking. */
export function wantsMoreTokens(status: number, body: unknown): boolean {
  return status === 400 && /(thinking|budget|max_?tokens|maxOutputTokens|output tokens)/i.test(errorMessage(body));
}

const PROMPT = "Reply with the single word: ok";
const SMALL = 16;
/** Thinking models (Gemini 3 and later, Opus 5.5) may refuse a tiny budget; retry with this. */
const ROOMY = 2048;

function request(project: string, region: string, model: string, maxTokens: number): [string, unknown] {
  const publisher = publisherOf(model) ?? "anthropic";
  const root = `https://${host(region)}/v1/projects/${project}/locations/${region}`;
  if (publisher === "maas") {
    return [
      `${root}/endpoints/openapi/chat/completions`,
      { model: maasEndpointModel(model), messages: [{ role: "user", content: PROMPT }], max_tokens: maxTokens },
    ];
  }
  const base = `${root}/publishers/${publisher}/models/${model}`;
  if (publisher === "google") {
    return [
      `${base}:generateContent`,
      { contents: [{ role: "user", parts: [{ text: PROMPT }] }], generationConfig: { maxOutputTokens: maxTokens } },
    ];
  }
  return [
    `${base}:rawPredict`,
    { anthropic_version: "vertex-2023-10-16", max_tokens: maxTokens, messages: [{ role: "user", content: PROMPT }] },
  ];
}

/**
 * One small request; 200 means the model is callable. Claude takes Anthropic's format through
 * rawPredict, Gemini takes generateContent, partner models take the OpenAI-compatible
 * endpoint. A model that rejects the 16-token budget for its thinking gets one retry with
 * more room, so it is not reported as broken.
 */
export async function probe(project: string, region: string, model: string, deadline = Infinity): Promise<DiscoveredModel> {
  const publisher = publisherOf(model) ?? "anthropic";
  // One budget per model, shared by the first request and the retry, and never past the
  // discovery's own deadline.
  const until = Math.min(Date.now() + PROBE_TIMEOUT_MS, deadline);
  const send = (maxTokens: number) => {
    const [url, body] = request(project, region, model, maxTokens);
    return call("POST", url, project, body, Math.max(1, until - Date.now()));
  };
  let r = await send(SMALL);
  if (wantsMoreTokens(r.status, r.body) && until - Date.now() > 1000) r = await send(ROOMY);
  const [kind, detail] = classify(r.status, r.body, r.timedOut);
  return { id: model, publisher, kind, status: r.status, detail, ...(kind === "ok" ? { ms: r.ms } : {}) };
}

/**
 * Probe every model, eight at a time. A model whose turn comes after the deadline is reported
 * as not checked rather than delaying the answer past the client's RPC timeout.
 */
export async function probeAll(
  project: string,
  region: string,
  models: string[],
  deadline = Infinity,
  workers = 8,
): Promise<DiscoveredModel[]> {
  const out: DiscoveredModel[] = new Array(models.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(workers, models.length) }, async () => {
      while (next < models.length) {
        const i = next++;
        out[i] =
          deadline - Date.now() < 2000
            ? { id: models[i], publisher: publisherOf(models[i]) ?? "anthropic", kind: "error", status: 0, detail: "discovery ran out of time; discover fewer families" }
            : await probe(project, region, models[i], deadline);
      }
    }),
  );
  return out;
}
