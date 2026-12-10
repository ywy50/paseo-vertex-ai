# paseo-vertex-ai: agent notes

## Purpose

A Paseo plugin that adds Vertex AI-backed providers to Paseo, configured entirely inside Paseo: Google project, region, and models. It is independent of any other Vertex setup on the machine. It does not read or write `~/.claude/settings.json`, a gateway's `routing.json`, or the claude-code-vertex-harness.

## Rules

- Never commit or push without an explicit request. Commit with the repository's own identity (`ywy50 <84476743+ywy50@users.noreply.github.com>`, set in `.git/config`).
- Commit messages contain only the description of the change. No AI or tool attribution, no `Co-authored-by` trailers.
- Typecheck before every install or reload: `npm run typecheck`.
- Do not restart the Paseo daemon to load changes. Use `paseo plugin reload vertex-ai`.
- Client code is React Native only. No DOM, no HTML elements, colors from `theme.colors`.
- The plugin only edits providers whose `description` starts with `MANAGED_MARKER` or one of `LEGACY_MARKERS` (`server/targets/types.ts`), checked in one place, `isManaged()` in `server/apply.ts`. New entries always get `MANAGED_MARKER`. Keep it that way.
- Never log a token, a refresh token, or a private key.
- Picker labels in Paseo and OpenCode are the bare model ID (`vertex-claude-opus-5-5`), never long display names such as `[VERTEX] Claude Opus 5.5`. The owner's rule: long names get cut off in those pickers.

## Workflow

- Checks: `npm run typecheck` and `npm test`, the same as `.github/workflows/checks.yml`. Add a test to `test.mjs` for any change to server logic, model IDs or the settings schema.
- Routing: `npm run check:routing` (`tools/check-routing.mjs`) whenever Claude Code or OpenCode is upgraded, or the config the plugin writes for them changes. It runs both harnesses with hostile environment variables against the configured project. A new variable that routes a harness elsewhere gets pinned in the target and added to the check.
- A settings screen change: regenerate `assets/` with `npm run screenshots` and look at the images; the preview is the only way to see the screen without the Paseo app.
- Every user-visible change gets a line under **Unreleased** in `CHANGELOG.md`.
- Releases follow `docs/releasing.md`: version bump, changelog section, push, then a `vX.Y.Z` tag. Never move a published tag.
- A new failure mode users can hit gets a runbook in `docs/cookbook/` and a row in the README's runbook table: ground rules, steps, background, verify.
- Settings stay backward compatible: a stored version 1 document must still parse. A breaking schema change needs `version` raised and a `migrate`.

## Verified (2026-12-07)

- `claude -p --settings '<layer>'` with the layer `claudeSettingsLayer` builds answered from Vertex for Opus, Sonnet and Haiku 5.5, while `~/.claude/settings.json` pointed Claude Code at a local gateway. With `ANTHROPIC_BASE_URL` set to a dead port inside the layer it still answered, so the calls go to Vertex directly.
- Without the layer, the same user settings broke Vertex mode: the `ANTHROPIC_DEFAULT_*_MODEL` aliases and `modelOverrides` sent gateway model names to Vertex.
- A Paseo provider `{extends: "claude", command: ["claude", "--settings", "<layer>"], models: [...]}` in `~/.paseo/config.json` ran an agent that answered on `claude-sonnet-5-5`. So Paseo passes the extra `command` arguments to Claude Code. **Superseded 2026-12-10:** for fast-mode models (Opus 5.5) Paseo adds its own `--settings` and the layer in the command is dropped; the layer now goes in `options.extraArgs.settings`. See "Release 0.1.1" below.
- `server/gcp.ts` read `authorized_user` ADC without gcloud, listed 13 catalog models and classified them like the harness's probe.
- On Paseo 0.19.3, the plugin's `apply()` (run with a `@getpaseo/client` client, the same `config.patch` call the plugin makes) wrote `claude-vertex`. The daemon kept `extends`, `command`, `models` and `description`, listed the three models at once, and an agent on `claude-vertex/claude-haiku-5-5` answered. With the target turned off, `apply()` removed the provider.
- Installed from the local checkout with plugins enabled, no daemon restart: `paseo plugin ls` shows it `running`.

## Verified (2026-12-10)

- Discovery with the family filter on the test project: Claude Sonnet and Haiku 5.5 answer; Gemini `gemini-4-argon`, `-carbon`, `-hydrogen` and `-neon` answer through `generateContent`. Earlier the same day every Gemini model returned 404 "not found or your project does not have access to it" on that project; access appeared during the session.
- OpenCode 1.19.5 with an empty `XDG_CONFIG_HOME` and only `OPENCODE_CONFIG_CONTENT` set ran `google-vertex-anthropic/claude-haiku-5-5@default` and `google-vertex/gemini-4-argon` on Vertex, so the inline config is enough on its own.
- In Paseo 0.19.3, a provider `{extends: "opencode", env: {OPENCODE_CONFIG_CONTENT, ...}}` did not reach OpenCode. The agent ran on Paseo's shared OpenCode server, which had only Paseo's own `OPENCODE_CONFIG_CONTENT` (its plugin) and none of the provider's env, so `google-vertex/gemini-4-argon` was "Model not found". A Claude model worked there only because the user's own `opencode.jsonc` configures `google-vertex-anthropic`.
- A wrapper command (a script that sets `OPENCODE_CONFIG` and execs opencode) did not help either: the provider kept using the existing shared server.
- Paseo's OpenCode code (`acquireServer`, `requiresDedicatedOpenCodeServer`) gives a session a dedicated server when its launch env has keys outside the session set, and `decorateServerEnv` merges Paseo's plugin into an existing `OPENCODE_CONFIG_CONTENT`. With the plugin's `agent.open.before` hook adding the env, an agent on `opencode-vertex/google-vertex/gemini-4-argon` answered; a new `opencode serve` process carried the Vertex config while the shared one did not.

### Discovery improvements (2026-12-10)

Ideas taken from a reference availability script (litellm-based, read only, not adopted as a dependency): partner publishers through the OpenAI-compatible endpoint, a thinking-budget retry, an org-policy reason, a per-model timeout, and response time. Not taken: its hard-coded service account and its hand-written partner model list.

- Model Garden catalogs on the test project: `mistralai` and `xai` list models; `deepseek-ai`, `meta`, `qwen` and others return `{}`. Yet `deepseek-ai/deepseek-v4.1-flash-maas` answered on `endpoints/openapi/chat/completions`. So partner IDs also come from models.dev (`google-vertex` provider), the list OpenCode uses.
- Full discovery of Claude Opus, Gemini 4 and Flash and all partner families: 34 models in 7.8 s. Callable: Claude Opus 5.5; Gemini 3-flash-preview, 3.1/3.5-flash-lite, 3.5/3.7/3.8-flash, all four Gemini 4; Grok 4.20 (reasoning and non-reasoning), GPT-OSS 120B, GLM 5.2, Gemma 4 26B, both DeepSeek V4.1 Flash.
- OpenCode with only the plugin's generated `OPENCODE_CONFIG_CONTENT` (empty `XDG_CONFIG_HOME`) answered on `google-vertex/deepseek-ai/deepseek-v4.1-flash-maas` and `google-vertex/zai-org/glm-5.2-maas`.
- The thinking-budget retry and the org-policy reason have not been triggered by a real model yet.

### Bug review (2026-12-10)

An independent review found, and this release fixes: a Discover that saved a stale snapshot over newer edits; text edits lost on a save conflict or when Discover started; a draft that never reloaded after a change on another device; overlapping applies finishing out of order; discovery outliving the client's request timeout (then thought to be 60 s; it is 30 s, see "Release 0.1.1"); a gcloud token cached past its expiry; discovery results shown for another project; the OpenCode hook touching a provider the plugin does not own; two harnesses sharing one provider ID; an unvalidated region in the API hostname; status calling a foreign provider ours; and the model sort misreading `v4.1`. Not changed: a provider ID is still autosaved mid-typing once it is valid, so a pause while renaming can create and remove intermediate providers.

### Bug review, second round (2026-12-10)

A second independent review found, and this round fixes: a provider ID two harnesses would share was saved after all and let one harness overwrite or remove the other's provider (now neither ID changes, `apply` and the hook leave a shared ID alone); a save after Discover that could undo edits made while it ran (removed); a skipped draft re-sync that was never retried (now re-checked when the save queue goes idle); `pendingRef` cleared although the user typed during the save; conflict retries that never reloaded the settings (now `reload()` first, and a lasting failure shows "not saved"); token refresh outside every timeout and repeated by each worker (now shared, with timeouts, inside the probe budget); a cached token outliving a switch of Google account (now tied to the ADC file); timeouts and rate limits shown as "Not callable any more" (now "not checked"); and an old stored region in capitals invalidating the whole document (now lowercased, falling back to global). Tests now cover the shared-ID cases, region normalisation and a real run of the probe retry with a stubbed network.

### Release 0.1.1 (2026-12-10)

Found by a user report and a third independent review, all fixed in 0.1.1:

- **Install from GitHub failed.** `server/apply.ts` imported a type from `@getpaseo/client`. Paseo compiles Git, npm and registry installs without node_modules and rejects any import outside what it supplies, type-only ones included (`checkSourceImports` in its plugin compiler). A checkout with node_modules hides this. The type now comes from `PluginHandlerContext["paseo"]`. Reproduced and verified by installing a copy without node_modules under a temporary ID. `test.mjs` now checks every import against Paseo's lists (`PLUGIN_SDK_SPECIFIERS`, zod, react, react-native, @tanstack/react-query, node builtins, per runtime).
- **Claude (Vertex) lost its Vertex layer on Opus 5.5.** Paseo's Claude provider sets flag settings (`fastMode`, also ultracode and internal agents) for fast-mode models, and the Agent SDK then passes a second `--settings`; Claude Code keeps only the last. Shown with `claude -p --settings <layer> --settings '{"fastMode":false}'`: the request went `firstParty` through the user's gateway. Through Paseo, with a layer naming a non-existent project: as `--settings` in the command the agent still answered (layer dropped); as `options.extraArgs.settings` it failed with a Google Cloud authentication error (layer applied). Paseo folds `extraArgs.settings` into its own flag settings (`buildSettingsOptions`).
- **Discovery hit Paseo's 30 s plugin request limit** (`REQUEST_TIMEOUT_MS = 30000` in the plugin runtime). The whole discovery, sign-in and listing included, now answers within 24 s, 12 s per probe, eight at a time.
- **A provider ID could override a built-in or another plugin's provider.** `apply` now treats every provider the daemon lists (`providers.listAvailable()`), plus the built-in names, as taken unless it carries the plugin's marker.
- **OpenCode agents got `GOOGLE_VERTEX_PROJECT`, `GOOGLE_VERTEX_LOCATION` and `GOOGLE_CLOUD_PROJECT`** in their shell. Only `OPENCODE_CONFIG_CONTENT` is added now; any key outside `PASEO_AGENT_ID`, `PASEO_AGENT_CWD` and `PASEO_WORKSPACE_ID` is enough for a dedicated server (`OPENCODE_SESSION_ENV_KEYS`).
- **OpenCode's background model** is pinned with `small_model` to a selected model (Haiku, then Flash-Lite, Flash, Sonnet, otherwise the first selected). With OpenCode 1.19.5 the title agent ran on it through `google-vertex-anthropic`.
- **Stale providers heal themselves.** `needsApply` compares Paseo's config with what `plan` would write now (key order ignored); the status RPC and the `agent.open.before` hook rewrite a stale entry, but only with a project saved. Without the daemon's provider list, `plan` updates only entries the plugin already owns and creates none.
- **Inherited options.** A provider entry with its own `options` stops inheriting the base provider's (`configuredProviderOptions(override) ?? base`), so the Claude target copies `providers.claude.options` in and merges an inline-JSON `extraArgs.settings` under the layer.
- Also: only fields edited on the screen overlay the saved settings (`touched`, cleared per field once its text is saved, kept while rejected), typing is saved when the screen closes, project IDs are validated, zod is pinned to the host's 4.4.3, and the save line is a screen-reader live region.

Subagents, verified the same day with `claude -p` and the plugin's layer, gateway URL on a dead port: a Task subagent on `haiku` ran on Vertex Haiku; a subagent pinned to an unselected model (`claude-sonnet-5`) ran on the agent's Vertex model; every `modelUsage` entry reported `provider: vertex`. OpenCode's built-in `general` subagent ran on the agent's Vertex model. Paseo child agents (`create_agent`) always name their own provider; Paseo does not inherit the parent's.

### Release 0.1.2 (2026-12-10)

- **OpenCode's Claude calls could go to another project.** OpenCode 1.19.5's loader for `google-vertex-anthropic` reads `GOOGLE_CLOUD_PROJECT` and `GOOGLE_CLOUD_LOCATION` from the environment and, for `us` or `eu`, returns a `baseURL` built from the environment's project; the inline config set only `project` and `location`, so that URL won. Reproduced with `GOOGLE_CLOUD_LOCATION=us GOOGLE_CLOUD_PROJECT=no-such-project-zz9`: "Permission denied on resource project no-such-project-zz9". The inline config now sets an explicit `baseURL` (`anthropicBaseURL` in shared/vertex.ts); the same run then answered from the configured project. `GCLOUD_PROJECT`, `GCP_PROJECT` and `VERTEX_LOCATION` had the same effect before the fix. `google-vertex` takes `options.project` before the environment, for Gemini and for partner-model URL templates alike.
- **OpenCode's Gemini calls could go to an API key's project.** `createVertex` reads `GOOGLE_VERTEX_API_KEY` when `options.apiKey` is unset and switches to API-key ("Express") mode, whose URL has no project. With a bogus key in the environment Gemini failed with "API keys are not supported by this API"; with `apiKey: ""` in the `google-vertex` options Gemini and DeepSeek both answered. No `baseURL` there: it would replace OpenCode's partner-model URL template.
- **Claude Code agents could leave Vertex.** Claude Code 2.1.341 checks `CLAUDE_CODE_USE_BEDROCK`, `_MANTLE`, `_ANTHROPIC_AWS`, `_ANTHROPIC_GOOGLE_CLOUD`, `_FOUNDRY` and `_GATEWAY` before `CLAUDE_CODE_USE_VERTEX`. Each set to 1 in the environment, with the old layer: the first five failed with their own provider's error; `_GATEWAY` answered with `provider: "gateway"` through the user's `ANTHROPIC_BASE_URL`. `ANTHROPIC_VERTEX_BASE_URL` pointing at a dead port and `ANTHROPIC_UNIX_SOCKET` pointing at a missing socket both left the call hanging. The layer now empties the six switches (`OTHER_ROUTES` in server/targets/claude.ts) and pins `ANTHROPIC_VERTEX_BASE_URL` to the region's API root. The socket is read before settings apply: an empty value in the layer did not stop it, an empty value in the process environment did, so the Claude target's `launchEnv` empties it through the hook. An independent review then found two more variables of that kind: `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST` and `CLAUDE_CODE_HOST_AUTH_ENV_VAR` make Claude Code ignore settings-sourced provider configuration; with either set, the call answered from `firstParty` despite the layer. Emptied at launch, it stayed on Vertex; set only in the user's settings file they had no effect. All three are `CLEARED_AT_LAUNCH`. `CLAUDE_CODE_SKIP_VERTEX_AUTH=1` (a Vertex gateway recipe) made every call fail against the pinned Google host ("Google Cloud credentials expired or invalid"); the layer now empties it. In Paseo 0.19.3, agents on `claude-vertex` started with `paseo run --env` and those values (the socket alone; then the socket, Bedrock, Foundry, a dead base URL and a wrong project) answered; the same socket on the built-in `claude` provider failed with "Not logged in · Please run /login", so `--env` reaches the process and the hook's empty value wins.
- **No effect:** `ANTHROPIC_VERTEX_PROJECT_ID` and `CLOUD_ML_REGION` in the environment (the layer wins), `GOOGLE_CLOUD_QUOTA_PROJECT` naming a project that does not exist (both harnesses answered), `GOOGLE_VERTEX_PROJECT` and `GOOGLE_VERTEX_LOCATION` for OpenCode.
- **A second, unconfigured install removed the providers.** The ownership marker is shared, the settings are per plugin ID, so a copy installed under another ID planned "no project set" in its launch-hook and status heals and removed `claude-vertex` and `opencode-vertex`. Both heals now run only with a project saved; clearing the project on purpose still removes the providers through the save. Test: "an install with no project never rewrites or removes ...", which fails on the old code.
- **`npm run check:routing`** repeats all of the above with the real binaries, including every hostile value in a user settings file (a temporary `CLAUDE_CONFIG_DIR`). It scrubs those variables from the inherited environment, runs the commands set in the plugin's settings, and kills its process groups on exit. With `--controls --partner deepseek-ai/deepseek-v4.1-flash-maas`: 38 calls, all on Vertex, plus 34 controls without the pins, about two minutes. The controls bite for every Claude Code switch, marker, skipped auth, base URL, socket and the settings file; for OpenCode, the project variables on Claude models and the API key on Gemini. Ignored in these versions: `ANTHROPIC_VERTEX_PROJECT_ID`, `CLOUD_ML_REGION` and `GOOGLE_CLOUD_QUOTA_PROJECT` for Claude Code (the base layer already pins the first two), and the rest of the OpenCode rows.
- **Multi-region hosts.** `us` and `eu` now use `aiplatform.<loc>.rep.googleapis.com`, as Google's SDKs do; the plugin's own calls used `us-aiplatform.googleapis.com`.
- **A save queued as the screen closed could be lost.** The save queue now reads the newest settings and revision from Paseo's React Query cache (`SETTINGS_QUERY_KEY`, `["plugin-settings", <settings id>]`, written by `useSettings` after every save), which stays current after unmount; it falls back to the rendered snapshot. This relies on that internal cache key in Paseo 0.19.3; re-check it when raising `requirements.paseo`.

## Known limitations

- A per-agent `providerOptions.settings` on a model without fast mode still replaces the layer inside Paseo itself.
- Claude Code's per-model region variables (`VERTEX_REGION_CLAUDE_5_5_SONNET`, `VERTEX_REGION_CLAUDE_4_0_OPUS`, ...) are not pinned. They come from a table inside Claude Code that changes between versions. With the host pinned they change only the location in that model's request path; the global host answered such a request with HTTP 501, a regional host is untested. The project stays the configured one.
- Claude Code's managed settings (enforced by an administrator) rank above the layer and can still route agents elsewhere.
- A Private Service Connect endpoint in `ANTHROPIC_VERTEX_BASE_URL` is replaced by the public host.
- OpenCode 1.19.5 builds partner-model URLs with `<location>-aiplatform.googleapis.com`, which for `us` and `eu` is not Google's multi-region host. Partner models in those two locations are untested.

## Unverified

- The settings screen itself has not been looked at in the app yet: layout, dark theme, compact width, and the save, discover and apply flow from the UI.
- `service_account` credentials: the JWT path is written but not run.
- The screen has been seen only through the browser preview (`npm run screenshots`), which uses stand-ins for Paseo's settings controls, and in the user's own reports from the app.
- Gemini Pro and Flash families: matched by ID, not run on a project with access to them.
- Windows and Linux.
