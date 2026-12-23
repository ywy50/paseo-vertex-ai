Runs Claude, Gemini and partner models such as DeepSeek, Grok, GLM, GPT-OSS and Gemma from your own Google Cloud project on Gemini Platform (Vertex AI), inside Paseo. You choose the project and region in the plugin's settings, pick which model families to look for, see which of those models the project can call, and pick the ones to offer. The plugin then adds a Claude Code provider and an OpenCode provider for them.

## How it works

The plugin adds providers that extend Paseo's built-in ones. No proxy or gateway is involved.

- **Claude (Vertex)** runs your installed Claude Code in its own Vertex AI mode, with the Claude models you selected. The Vertex settings reach Claude Code as a command-line settings layer above your own Claude Code settings, so it works even when your normal setup points somewhere else, such as a gateway. Claude Code's usual settings, skills and permissions stay in effect.
- **OpenCode (Vertex)** runs your installed OpenCode with its own Vertex providers, with the Claude, Gemini and partner models you selected. The project and models reach OpenCode as an inline config added when each agent starts, so it works with or without your own OpenCode config.

## Setup

- Claude Code, OpenCode, or both installed on the daemon machine. The Status card says when the installed Claude Code is too old for the plugin or does not know a selected model yet.
- Application Default Credentials on the daemon machine, from `gcloud auth application-default login` or a service account key in `GOOGLE_APPLICATION_CREDENTIALS`. The plugin reads user and service account credentials itself. For other credential types it asks `gcloud`.
- A Google Cloud project with the Vertex AI API on and access to the models you want, through Model Garden.

Choose Vertex AI in the sidebar. Enter the project ID and region, switch on the families to look for, then choose Discover.

## Settings

- **Project ID and region.** `global` uses the global endpoint. Any other value is a Vertex region.
- **Offered models.** The models you switched on, live in Paseo, shown whether or not you have run Discover. One that stops answering is marked with the reason and can be switched off.
- **Discover models.** Chips for the families to look for, one row per group: Claude Opus, Sonnet, Haiku and Fable; Gemini 4, Pro and Flash; and partner models DeepSeek, Grok, Llama, Mistral, GLM, GPT-OSS, Qwen and Gemma. Pressing a group name switches the whole group. Discover sends each model one short request, to show whether your project can call it and how fast it answered. A model that needs more room to think gets one larger retry; each model has 12 seconds, and the whole discovery answers within 24, inside Paseo's 30-second limit for a plugin request. The results list the callable models you have not offered yet, with which harnesses can run them; switching one on moves it to Offered models. The rest, such as models not enabled in Model Garden, fold out under Unavailable models, each marked with its reason. Models that need publisher data sharing are marked not recommended. Discover saves the project and region before it runs.
- **Claude Code and OpenCode.** Turn each provider on or off, and set its ID, its label, and the command.
- **Name in Paseo's model picker.** How each model is named when you choose a model for an agent. The default is `vertex-` followed by the model ID, which stays readable when the picker shortens long names.

Every change saves itself: switches at once, most text fields a moment after you stop typing. The project and region take effect when you press Use or Discover, or leave the screen, so a pause while typing a project ID never points the providers at another project. An empty or invalid entry is not saved, and the field says why. Each save writes the providers into Paseo's configuration at once. No restart is needed. Turning a provider off, or deselecting every model it can run, removes it.

## Data and permissions

The plugin talks to Google: the OAuth token endpoint, to turn your credentials into an access token, and the Vertex AI API, for the catalogs and the test requests. When a partner family is switched on, it also downloads the public model list from models.dev, because Google's catalog misses some partner models. That request carries nothing about you or your project. To read OpenCode's effort levels, the plugin runs the configured OpenCode command on the daemon machine to list its models: when you press Apply, and otherwise in the background at most once an hour (sooner for a newly selected model the last listing did not cover, or five minutes after a failure). In the background it runs only the default command, a command that has listed before, or the saved command once an agent starts on the provider, never text still being typed. OpenCode reads its own configuration and model catalog then, as whenever it starts. To tell you when Claude Code needs an update, the plugin runs the configured Claude Code command with `--version` and reads its executable for the selected model IDs: every time you press Apply; when the settings screen opens, when a change is saved, and when an agent starts on Claude (Vertex), at most once every ten minutes unless Claude Code or the selected models change. The same rule decides which command may run. Agents send their prompts to Vertex AI through Claude Code or OpenCode. Usage is billed to your project.

The plugin changes Paseo's configuration only for the providers it owns. It finds them by their description, so it never edits or removes another provider. It adds to an agent's launch environment only what the harness needs: the Vertex config for OpenCode agents, and three empty routing variables for Claude Code agents.

Agents stay on your project when something else on the machine points elsewhere: another Claude Code provider switched on in the environment or in your own Claude Code settings, a Vertex address or project in the environment, or a Vertex API key in `GOOGLE_VERTEX_API_KEY`. Settings an administrator enforces for Claude Code still take precedence.

## Limits

- Claude Code runs only the Claude models. Gemini and partner models are offered through OpenCode.
- Effort levels: Claude (Vertex) has Claude Code's levels, and each OpenCode (Vertex) model has the levels OpenCode offers for it, read from the installed OpenCode. A model OpenCode offers none for has no picker.
- Subagents that Claude Code starts inside an agent stay on Vertex, whichever model they ask for. One that asks for a family (Opus, Sonnet, Haiku, Fable) gets the selected model of that family, or the smallest selected one; one pinned to a model that is not selected calls Vertex with that model and fails if your project cannot call it. OpenCode's built-in subagents use the agent's Vertex model; an agent definition in your own OpenCode config that names another provider's model goes to that provider. Child agents started through Paseo's own tools choose their provider themselves.
- The context window of each model is the harness's own value for that model. The plugin does not set it.
- A per-agent settings override (`providerOptions.settings`) on a Claude model without fast mode replaces the plugin's Vertex settings for that agent.
- Partner models in the `us` and `eu` locations are untested.
- Requires Paseo 0.19.3 or later. Tested on macOS.
