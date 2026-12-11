// Checks that Claude (Vertex) and OpenCode (Vertex) agents stay on the configured Google Cloud
// project when the daemon's environment or the user's settings point somewhere else.
//
// It runs the real harness binaries (the commands set in the plugin's settings) with the config
// this checkout writes, once with each hostile variable, once with all of them, and for Claude
// Code once with all of them in the user's own settings file. Every call must answer from Vertex.
// Each call is one tiny prompt billed to the configured project. Run it before a release when
// Claude Code or OpenCode was upgraded, or the config the plugin writes changed:
// npm run check:routing
//
// With --controls it also runs every case without the plugin's pins. A variable that "bites"
// there is one the pins must stop; one that is "ignored" has no effect in the installed version,
// so its protected row proves nothing for that version.
//
// The project, region and models come from the plugin's saved settings in the Paseo home
// ($PASEO_HOME or ~/.paseo). Override them with --project, --region, --claude, --gemini and
// --partner (a model ID, or "" to skip that kind).

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { claudeSettingsLayer, claudeTarget, CLEARED_AT_LAUNCH, OTHER_ROUTES } from "../server/targets/claude.ts";
import { openCodeConfig, openCodeTarget, smallModelOf } from "../server/targets/opencode.ts";
import { publisherOf } from "../shared/families.ts";
import { vertexSettingsSchema } from "../shared/settings.ts";

const { values: args } = parseArgs({
  options: {
    project: { type: "string" },
    region: { type: "string" },
    claude: { type: "string" },
    gemini: { type: "string" },
    partner: { type: "string" },
    jobs: { type: "string", default: "6" },
    controls: { type: "boolean", default: false },
  },
});

const settingsFile = join(process.env.PASEO_HOME ?? join(homedir(), ".paseo"), "plugin-settings", "vertex-ai", "vertex.json");
const stored = existsSync(settingsFile) ? JSON.parse(readFileSync(settingsFile, "utf8")).values ?? {} : {};
const base = vertexSettingsSchema.parse({ ...stored, ...(args.project ? { project: args.project } : {}), ...(args.region ? { region: args.region } : {}) });
if (!base.project) {
  console.error(`No project: save one in the plugin's settings screen, or pass --project.\n(looked in ${settingsFile})`);
  process.exit(2);
}

/** The model to test for a kind: the flag if given ("" skips the kind), else the cheapest selected one. */
function pick(flag, kind) {
  if (flag !== undefined) return flag || undefined;
  return smallModelOf(base.models.filter((id) => publisherOf(id) === kind));
}
const claudeModel = pick(args.claude, "anthropic");
const geminiModel = pick(args.gemini, "google");
const partnerModel = pick(args.partner, "maas");
const s = { ...base, models: [...new Set([...base.models, claudeModel, geminiModel, partnerModel].filter(Boolean))] };

const PROMPT = "Reply with the single word ok";
const BAD_PROJECT = "no-such-project-zz9";
const DEAD_URL = "http://127.0.0.1:9/v1";
const TIMEOUT_MS = 120_000;
const CONTROL_TIMEOUT_MS = 45_000; // a control that hangs this long is biting
const scratch = resolve(".scratch", "check-routing");
rmSync(scratch, { recursive: true, force: true });
mkdirSync(scratch, { recursive: true });

// Claude Code: each case sets variables that would fail, hang, or answer from another provider
// if they were honoured.
const claudeHostile = {
  ...Object.fromEntries(OTHER_ROUTES.filter((n) => n !== "ANTHROPIC_UNIX_SOCKET").map((n) => [n, { [n]: "1" }])),
  ANTHROPIC_UNIX_SOCKET: { ANTHROPIC_UNIX_SOCKET: "/nonexistent/claude.sock" },
  CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: { CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "1" },
  CLAUDE_CODE_HOST_AUTH_ENV_VAR: { CLAUDE_CODE_HOST_AUTH_ENV_VAR: "CHECK_ROUTING_TOKEN", CHECK_ROUTING_TOKEN: "not-a-token" },
  CLAUDE_CODE_SKIP_VERTEX_AUTH: { CLAUDE_CODE_SKIP_VERTEX_AUTH: "1" },
  ANTHROPIC_VERTEX_BASE_URL: { ANTHROPIC_VERTEX_BASE_URL: DEAD_URL },
  ANTHROPIC_VERTEX_PROJECT_ID: { ANTHROPIC_VERTEX_PROJECT_ID: BAD_PROJECT },
  CLOUD_ML_REGION: { CLOUD_ML_REGION: "nowhere-zz9" },
  GOOGLE_CLOUD_QUOTA_PROJECT: { GOOGLE_CLOUD_QUOTA_PROJECT: BAD_PROJECT },
};
// OpenCode: the Google variables its providers and the auth library read.
const openCodeHostile = {
  "GOOGLE_CLOUD_PROJECT, GOOGLE_CLOUD_LOCATION=us": { GOOGLE_CLOUD_PROJECT: BAD_PROJECT, GOOGLE_CLOUD_LOCATION: "us" },
  "GOOGLE_VERTEX_PROJECT, GOOGLE_VERTEX_LOCATION": { GOOGLE_VERTEX_PROJECT: BAD_PROJECT, GOOGLE_VERTEX_LOCATION: "eu" },
  "GCLOUD_PROJECT, GCP_PROJECT, VERTEX_LOCATION": { GCLOUD_PROJECT: BAD_PROJECT, GCP_PROJECT: BAD_PROJECT, VERTEX_LOCATION: "us" },
  GOOGLE_VERTEX_API_KEY: { GOOGLE_VERTEX_API_KEY: "AIzaSyBogusKeyForTestingOnly000000000" },
  GOOGLE_CLOUD_QUOTA_PROJECT: { GOOGLE_CLOUD_QUOTA_PROJECT: BAD_PROJECT },
};
const merge = (groups) => Object.assign({}, ...Object.values(groups));

// The inherited environment loses every variable a case sets, and any per-model region, so a
// value in the developer's own shell cannot make a baseline or single-variable case pass or fail.
const scrubbed = Object.fromEntries(
  Object.entries(process.env).filter(
    ([k]) => !(k in merge(claudeHostile)) && !(k in merge(openCodeHostile)) && k !== "ANTHROPIC_BASE_URL" && !k.startsWith("VERTEX_REGION_"),
  ),
);

const cases = [];
const add = (c) => {
  cases.push({ ...c, control: false });
  if (args.controls && c.label !== "baseline") cases.push({ ...c, ...c.bare, control: true });
};

if (claudeModel) {
  const models = s.models.filter(claudeTarget.supports);
  const pinned = claudeSettingsLayer(s, models);
  const bareLayer = structuredClone(pinned);
  for (const k of [...OTHER_ROUTES, "ANTHROPIC_VERTEX_BASE_URL", "CLAUDE_CODE_SKIP_VERTEX_AUTH"]) delete bareLayer.env[k];
  // The plugin's agent.open.before hook puts the target's launch env on top of the daemon's
  // environment, so it goes last here too. Rows for those variables say so.
  const launch = claudeTarget.launchEnv(s, models);
  const command = (layer) => [s.targets.claude.command, "-p", "--no-session-persistence", "--output-format", "json", "--settings", JSON.stringify(layer), "--model", claudeModel, PROMPT];
  const claudeCase = (label, env, userSettings) => ({
    harness: "claude",
    model: claudeModel,
    label: Object.keys(env).some((k) => CLEARED_AT_LAUNCH.includes(k)) && !userSettings ? `${label} (emptied at launch)` : label,
    command: command(pinned),
    env: { ...env, ...launch },
    userSettings,
    judge: judgeClaude,
    bare: { command: command(bareLayer), env },
  });
  add(claudeCase("baseline", {}));
  for (const [label, env] of Object.entries(claudeHostile)) add(claudeCase(label, env));
  add(claudeCase("all of the above", merge(claudeHostile)));
  // The same values in the user's own settings file, with a gateway URL and a model override.
  add(
    claudeCase("all of the above, in the user's settings", {}, {
      env: { ...merge(claudeHostile), ANTHROPIC_BASE_URL: DEAD_URL.replace(/\/v1$/, "") },
      modelOverrides: { [claudeModel]: "not-a-model" },
    }),
  );
}

const pinnedConfig = openCodeConfig(s, s.models.filter(openCodeTarget.supports));
const bareConfig = structuredClone(pinnedConfig);
for (const p of Object.values(bareConfig.provider)) {
  delete p.options.baseURL;
  delete p.options.apiKey;
}
for (const model of [claudeModel, geminiModel, partnerModel].filter(Boolean)) {
  const id = openCodeTarget.providerConfig(s, [model]).models[0].id;
  const command = [s.targets.opencode.command, "run", "--print-logs", "--log-level", "ERROR", "-m", id, PROMPT];
  for (const [label, env] of [["baseline", {}], ...Object.entries(openCodeHostile), ["all of the above", merge(openCodeHostile)]]) {
    add({
      harness: "opencode",
      model,
      label,
      command,
      env: { ...env, OPENCODE_CONFIG_CONTENT: JSON.stringify(pinnedConfig) },
      isolate: true,
      judge: judgeOpenCode,
      bare: { env: { ...env, OPENCODE_CONFIG_CONTENT: JSON.stringify(bareConfig) } },
    });
  }
}

/** Claude Code's JSON result: answered, and every model it used reports the Vertex provider. */
function judgeClaude(out) {
  const line = out.trim().split("\n").reverse().find((l) => l.startsWith("{"));
  if (!line) return { ok: false, detail: firstLine(out) || "no answer" };
  try {
    const result = JSON.parse(line);
    const providers = [...new Set(Object.values(result.modelUsage ?? {}).map((u) => u.provider))];
    const answered = result.is_error === false && providers.length > 0;
    if (answered) return { ok: providers.every((p) => p === "vertex"), detail: `answered from ${providers.join(", ")}` };
    return { ok: false, detail: firstLine(String(result.result ?? "")) || "no answer" };
  } catch {
    return { ok: false, detail: firstLine(out) };
  }
}

/** OpenCode prints the model's answer; anything else is the error it hit. */
function judgeOpenCode(raw) {
  const out = raw.replace(/\x1b\[[0-9;]*m/g, "");
  if (/^\s*ok\.?\s*$/im.test(out)) return { ok: true, detail: "answered" };
  const message = out.match(/"message":\s*"([^"]{0,140})/)?.[1] ?? out.match(/(?:Error|error)[:=]\s*(.{0,140})/)?.[1];
  return { ok: false, detail: message ?? (firstLine(out) || "no answer") };
}

function firstLine(text) {
  return text.replace(/\x1b\[[0-9;]*m/g, "").trim().split("\n").find((l) => l.trim())?.slice(0, 140) ?? "";
}

// Every harness runs in its own process group; all of them die with this script.
const live = new Set();
function killAll() {
  for (const pid of live) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {}
  }
  live.clear();
}
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    killAll();
    rmSync(scratch, { recursive: true, force: true });
    process.exit(130);
  });
}
process.on("exit", killAll);

function run(c, index) {
  const cwd = join(scratch, String(index));
  mkdirSync(cwd, { recursive: true });
  const env = { ...scrubbed, ...c.env };
  // Each OpenCode run gets an empty config and data home, so only the plugin's inline config applies.
  if (c.isolate) Object.assign(env, { XDG_CONFIG_HOME: join(cwd, "config"), XDG_DATA_HOME: join(cwd, "data") });
  if (c.userSettings) {
    const dir = join(cwd, "claude-config");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "settings.json"), JSON.stringify(c.userSettings));
    env.CLAUDE_CONFIG_DIR = dir;
  }
  const limit = c.control ? CONTROL_TIMEOUT_MS : TIMEOUT_MS;
  return new Promise((done) => {
    const child = spawn(c.command[0], c.command.slice(1), { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    if (child.pid) live.add(child.pid);
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
    }, limit);
    const finish = (result) => {
      clearTimeout(timer);
      live.delete(child.pid);
      done(result);
    };
    child.on("error", (e) => finish({ ok: false, detail: e.message }));
    child.on("close", (_code, signal) => finish(signal === "SIGKILL" ? { ok: false, detail: `no answer in ${limit / 1000} s` } : c.judge(out)));
  });
}

console.log(`Project from ${args.project ? "--project" : "saved settings"}, region ${s.region}. ${cases.length} calls.\n`);
const results = new Array(cases.length);
let next = 0;
await Promise.all(
  Array.from({ length: Math.max(1, Number(args.jobs) || 6) }, async () => {
    while (next < cases.length) {
      const i = next++;
      results[i] = await run(cases[i], i);
    }
  }),
);
rmSync(scratch, { recursive: true, force: true });

const width = (key) => Math.max(...cases.map((c) => String(c[key]).length), key.length);
const [h, m, e] = [width("harness"), width("model"), width("label")];
const row = (c, result) => `${c.harness.padEnd(h)}  ${c.model.padEnd(m)}  ${c.label.padEnd(e)}  ${result}`;
const header = `${"HARNESS".padEnd(h)}  ${"MODEL".padEnd(m)}  ${"ENVIRONMENT".padEnd(e)}  RESULT`;

console.log(header);
cases.forEach((c, i) => {
  if (!c.control) console.log(row(c, `${results[i].ok ? "ok" : "FAIL"}  ${results[i].detail}`));
});
if (args.controls) {
  console.log(`\nCONTROLS, without the plugin's pins\n${header}`);
  cases.forEach((c, i) => {
    if (c.control) console.log(row(c, `${results[i].ok ? "ignored" : "bites"}  ${results[i].detail}`));
  });
}
const checked = cases.filter((c) => !c.control).length;
const failed = cases.filter((c, i) => !c.control && !results[i].ok).length;
console.log(failed ? `\n${failed} of ${checked} calls did not stay on Vertex.` : `\nAll ${checked} calls stayed on Vertex.`);
process.exit(failed ? 1 : 0);
