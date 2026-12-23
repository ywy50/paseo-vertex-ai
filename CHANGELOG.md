# Changelog

## [Unreleased]

## [0.2.0] - 2026-12-23

- Fix Claude Code subagents on Claude (Vertex) silently running on the agent's own model when your Claude Code settings have an `availableModels` list without the Vertex model IDs: a subagent asking for `sonnet` ran on Opus. The plugin's settings now allow every Claude model
- A Claude Code subagent asking for `fable` gets the selected Fable model, or the smallest selected model, like the other families
- The Status card says when the installed Claude Code needs an update: when it is older than the oldest version the plugin's Vertex routing was checked with, or when it does not know a selected model yet (Claude Code 2.1.347 and `claude-sonnet-5-6`, for example). Apply checks again after an update

## [0.1.5] - 2026-12-14

- Fix one failed OpenCode listing removing every effort picker until the next success: models now keep the levels they had, and the Status card says why.
- Fix a hung OpenCode command holding every apply and status request past Paseo's 30-second limit: only Apply waits for a listing now, everything else uses the last one and lists in the background, and a listing has a 10-second deadline that stops the command and its children.
- Fix a command half-typed in the settings screen being run by a save: a background listing runs only the default `opencode`, a command that listed before, or the saved command once an agent starts on the provider.
- Fix the reason for missing effort levels disappearing from the Status card while OpenCode still failed.
- Fix a user-defined OpenCode variant named like a JavaScript built-in (such as `constructor`) making Paseo refuse every provider change; variant names with spaces or symbols are left out.
- Fix a corrected OpenCode command still reporting the old command's failure.
- Apply in the Status card now reads OpenCode's effort levels again, for after changing or upgrading OpenCode.

## [0.1.4] - 2026-12-14

- OpenCode (Vertex) models get Paseo's effort picker, with the levels OpenCode offers for each model (for example low to max for Claude 5.5, low to xhigh for Gemini 4). The plugin reads them from the installed OpenCode; Default leaves OpenCode's own default.

## [0.1.3] - 2026-12-11

- The project and region take effect when you press Use or Discover, or leave the settings screen, never after a pause in typing: a valid prefix of a project ID can be another real project. A region must be a complete location, and an invalid one says so.
- Fix a provider entry keeping keys the plugin no longer writes, such as a removed base option or an `env` block added by hand: Paseo merges config changes, so such entries are now removed and written whole. Settings Paseo itself stores on the provider (switched off, shown models) and its metadata settings that name the provider are kept.
- Fix a save made while another was still writing the providers finishing first and leaving older settings live.
- Fix a second configured install of the plugin removing this one's providers on every automatic rewrite.
- Fix the plugin's launch hook blocking agents on every other provider when its settings or Paseo's config could not be read.
- Fix a stalled Google sign-in response blocking Discover until the plugin was reloaded.
- A saved project or model ID that is not a plain ID is never written into a provider.
- The settings screen no longer resets the text fields after its own saves, says which families were not discovered yet, shows a model as offered only when its harness is switched on, keeps the reason when a save keeps failing, and counts models not checked separately from failures.

## [0.1.2] - 2026-12-10

- Fix OpenCode (Vertex) sending Claude requests to another Google Cloud project when the Paseo daemon's environment sets `GOOGLE_CLOUD_LOCATION` to `us` or `eu`: OpenCode then built the request URL from `GOOGLE_CLOUD_PROJECT`. The plugin now sets the URL from the configured project.
- Fix OpenCode (Vertex) billing Gemini requests to the project of an API key when `GOOGLE_VERTEX_API_KEY` is set in the daemon's environment.
- Fix Claude (Vertex) agents leaving Vertex when another Claude Code provider (Bedrock, Foundry, Claude Code's gateway mode and others), `ANTHROPIC_VERTEX_BASE_URL`, `ANTHROPIC_UNIX_SOCKET` or a host-managed provider marker is set in the daemon's environment or in your own Claude Code settings.
- Fix Claude (Vertex) failing to authenticate when your own Claude Code settings skip Google authentication for a Vertex gateway.
- Use the correct hosts for the `us` and `eu` multi-regions.
- Fix typing being lost when the settings screen closes while another save is still running.
- Fix a second copy of the plugin, installed under another ID and never set up, removing the providers the first copy wrote.
- Add `npm run check:routing`, which runs both harnesses with hostile environment variables and settings and checks that every call stays on the configured project.

## [0.1.1] - 2026-12-10

- Fix installing from GitHub or the registry: the build failed with "Could not resolve type dependency @getpaseo/client". A test now checks every import against what Paseo supplies to plugins.
- Fix Claude (Vertex) on Opus 5.5 and other fast-mode models: Paseo's own settings replaced the plugin's Vertex settings, so those agents ran on the user's normal Claude Code setup instead of Vertex. The Vertex settings now reach Claude Code in a way Paseo merges with its own.
- Fix Discover timing out on slower projects: it now answers within Paseo's 30-second limit for a plugin request, and models not reached in time show as not checked.
- A provider ID can no longer take over a built-in provider or one from another plugin.
- OpenCode (Vertex) agents no longer get Google Cloud environment variables in their shell, and OpenCode's background model for titles and summaries stays on a selected Vertex model.
- Providers written by an earlier version are rewritten automatically the next time the settings screen or one of their agents opens, so the Opus fix needs no manual step.
- Claude (Vertex) keeps the options set on the built-in Claude provider, such as sandbox and allowed tools.
- Saving writes only the fields edited on the screen, so changes made on another device are kept; text that cannot be saved yet stays in its field; typing is saved when the screen closes; project IDs are checked.

## [0.1.0] - 2026-12-10

First release.

- Set a Google Cloud project and region inside Paseo, and discover which Vertex AI models that project can call. Each model gets one short test request and shows its response time, or the reason it is unavailable.
- Choose which model families Discover looks for, as chips in one card: Claude Opus, Sonnet, Haiku and Fable; Gemini 4, Pro and Flash; and partner models DeepSeek, Grok, Llama, Mistral, GLM, GPT-OSS, Qwen and Gemma. Pressing a group name switches the whole group.
- **Claude (Vertex)**: a provider that runs Claude Code in its own Vertex mode with the selected Claude models. It works even when the user's Claude Code settings point at a gateway.
- **OpenCode (Vertex)**: a provider that runs OpenCode with its Vertex providers and the selected Claude, Gemini and partner models, with or without the user's own OpenCode config.
- Every change saves itself and updates the providers in Paseo at once, without a restart. Half-typed or invalid values are not saved.
- A **Vertex AI** sidebar row and a Command Center item open the settings.
- Show the offered models in their own card above Discover, with or without a discovery. An offered model that is no longer callable keeps its switch and gets the same reason marker as unavailable models. Discovery results list only callable models not offered yet; switching one on moves it up, and a note counts the ones already offered.
- Mark each unavailable model with an icon and a colour for its reason: muted for not enabled, amber for models that need publisher data sharing (marked not recommended, with why), soft red for organization policy blocks and denied permissions. The Unavailable models row shows how many there are of each.
