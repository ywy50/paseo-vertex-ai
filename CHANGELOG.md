# Changelog

## [Unreleased]

## [0.1.2] - 2026-12-10

- Fix OpenCode (Vertex) sending Claude requests to another Google Cloud project when the Paseo daemon's environment sets `GOOGLE_CLOUD_LOCATION` to `us` or `eu`: OpenCode then built the request URL from `GOOGLE_CLOUD_PROJECT`. The plugin now sets the URL from the configured project.
- Fix OpenCode (Vertex) billing Gemini requests to the project of an API key when `GOOGLE_VERTEX_API_KEY` is set in the daemon's environment.
- Fix Claude (Vertex) agents leaving Vertex when another Claude Code provider (Bedrock, Foundry, the Cloud gateway and others), `ANTHROPIC_VERTEX_BASE_URL`, `ANTHROPIC_UNIX_SOCKET` or a host-managed provider marker is set in the daemon's environment or in your own Claude Code settings.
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
