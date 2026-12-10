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
- A settings screen change: regenerate `assets/` with `npm run screenshots` and look at the images; the preview is the only way to see the screen without the Paseo app.
- Every user-visible change gets a line under **Unreleased** in `CHANGELOG.md`.
- Releases follow `docs/releasing.md`: version bump, changelog section, push, then a `vX.Y.Z` tag. Never move a published tag.
- A new failure mode users can hit gets a runbook in `docs/cookbook/` and a row in the README's runbook table: ground rules, steps, background, verify.
- Settings stay backward compatible: a stored version 1 document must still parse. A breaking schema change needs `version` raised and a `migrate`.

## Verified (2026-12-07)

- `claude -p --settings '<layer>'` with the layer `claudeSettingsLayer` builds answered from Vertex for Opus, Sonnet and Haiku 5.5, while `~/.claude/settings.json` pointed Claude Code at a local gateway. With `ANTHROPIC_BASE_URL` set to a dead port inside the layer it still answered, so the calls go to Vertex directly.
- Without the layer, the same user settings broke Vertex mode: the `ANTHROPIC_DEFAULT_*_MODEL` aliases and `modelOverrides` sent gateway model names to Vertex.
- A Paseo provider `{extends: "claude", command: ["claude", "--settings", "<layer>"], models: [...]}` in `~/.paseo/config.json` ran an agent that answered on `claude-sonnet-5-5`. So Paseo passes the extra `command` arguments to Claude Code.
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

An independent review found, and this release fixes: a Discover that saved a stale snapshot over newer edits; text edits lost on a save conflict or when Discover started; a draft that never reloaded after a change on another device; overlapping applies finishing out of order; discovery outliving the client's 60 s RPC timeout; a gcloud token cached past its expiry; discovery results shown for another project; the OpenCode hook touching a provider the plugin does not own; two harnesses sharing one provider ID; an unvalidated region in the API hostname; status calling a foreign provider ours; and the model sort misreading `v4.1`. Not changed: a provider ID is still autosaved mid-typing once it is valid, so a pause while renaming can create and remove intermediate providers.

### Bug review, second round (2026-12-10)

A second independent review found, and this round fixes: a provider ID two harnesses would share was saved after all and let one harness overwrite or remove the other's provider (now neither ID changes, `apply` and the hook leave a shared ID alone); a save after Discover that could undo edits made while it ran (removed); a skipped draft re-sync that was never retried (now re-checked when the save queue goes idle); `pendingRef` cleared although the user typed during the save; conflict retries that never reloaded the settings (now `reload()` first, and a lasting failure shows "not saved"); token refresh outside every timeout and repeated by each worker (now shared, with timeouts, inside the probe budget); a cached token outliving a switch of Google account (now tied to the ADC file); timeouts and rate limits shown as "Not callable any more" (now "not checked"); and an old stored region in capitals invalidating the whole document (now lowercased, falling back to global). Tests now cover the shared-ID cases, region normalisation and a real run of the probe retry with a stubbed network.

## Unverified

- The settings screen itself has not been looked at in the app yet: layout, dark theme, compact width, and the save, discover and apply flow from the UI.
- `service_account` credentials: the JWT path is written but not run.
- The screen has been seen only through the browser preview (`npm run screenshots`), which uses stand-ins for Paseo's settings controls, and in the user's own reports from the app.
- Gemini Pro and Flash families: matched by ID, not run on a project with access to them.
- Windows and Linux.
