# Vertex AI (Gemini Platform) for Paseo

A Paseo plugin that runs Claude, Gemini and partner models (DeepSeek, Grok, GLM, GPT-OSS, Gemma, ...) from your own Google Cloud project on Gemini Platform (Vertex AI). You set the project in Paseo, choose which model families to discover, pick the models the project can call, and get a Claude Code provider and an OpenCode provider for them. It needs nothing else on the machine but the harness and Google credentials.

## Quick start

Sign in to Google on the daemon machine. The harnesses' Vertex modes and the plugin all use these credentials:

```bash
gcloud auth application-default login
```

Plugins must be enabled on the daemon first: **Settings → Plugins → Enable plugins**.

Install a released version from GitHub. Replace the tag with the release you want:

```bash
paseo plugin install github:ywy50/paseo-vertex-ai --ref v0.2.0
```

Or, to work on the plugin, install it from a checkout. Run this inside the checkout:

```bash
paseo plugin install "$PWD"
```

Then, in Paseo:

1. Choose **Vertex AI** in the sidebar. **Settings → Plugins** (the cog) and **Vertex AI (Gemini Platform) settings** in the Command Center open the same screen.
2. Enter the **Project ID** and **Region** (`global` works for most projects). They take effect when you press **Discover** or **Use**, or leave the screen; never while you are still typing.
3. In **Discover models**, pick the families to look for (the chips; a group name switches the whole group), then choose **Discover**.
4. Switch on the models to offer. They move up into **Offered models**, which lists what is live in Paseo.
5. Pick **Claude (Vertex)** or **OpenCode (Vertex)** as the provider for a new agent, with a model such as `vertex-claude-sonnet-5-5` or `vertex-gemini-4-argon`.

Everything below is detail.

## Interface previews

The settings screen after **Discover**: the offered models on top (one of them no longer callable), then the filter, the new callable models and the unavailable models, folded out:

![Vertex AI (Gemini Platform) settings: project, family chips, discovered models, harnesses and status](assets/settings.png)

Discover up close: the family chips, the new callable models, and why the rest are unavailable. Models that need publisher data sharing are marked not recommended:

![The Discover models card with family chips, results and reason markers](assets/discover.png)

On a phone, text fields stack under their labels:

![The same screen at phone width](assets/settings-compact.png)

These previews render the plugin's real settings component with demo data and a demo project. The settings controls around it are stand-ins drawn by `tools/preview`, not a full Paseo window. They contain no real project, credentials or session content.

## Runbooks

Recipes for problems people hit, one per file in `docs/cookbook/`: ground rules, steps, background, verify.

| Problem | Recipe |
|---|---|
| A selected model does not show up when choosing a model for an agent | [A model is missing from Paseo's model picker](docs/cookbook/a-model-is-missing-from-the-picker.md) |
| An OpenCode (Vertex) agent fails with "Model not found" | [An OpenCode (Vertex) agent says "Model not found"](docs/cookbook/opencode-says-model-not-found.md) |
| Discover fails with a credentials or token error | [Fixing Google credentials](docs/cookbook/fixing-credentials.md) |
| The Status card says Claude Code needs an update, or a Claude Code subagent runs on the agent's own model instead of the one it asked for | [Claude Code is too old, or a subagent runs on the wrong model](docs/cookbook/claude-code-too-old-or-subagent-on-wrong-model.md) |
| You want the plugin and its providers gone | [Removing the plugin cleanly](docs/cookbook/removing-the-plugin-cleanly.md) |

---

## How it works

The plugin owns one provider per harness in Paseo's configuration:

| Harness | Provider (default ID) | Models it offers |
|---|---|---|
| Claude Code | `claude-vertex`, extends `claude` | Claude only. Claude Code speaks only Anthropic's API |
| OpenCode | `opencode-vertex`, extends `opencode` | Claude, Gemini and partner models |

Each selected model goes to every harness that can run it.

### Claude Code

The Claude Code provider looks like this, with the settings layer shortened (the full layer is in the table below):

```json
{
  "extends": "claude",
  "label": "Claude (Vertex)",
  "description": "Managed by the vertex-ai Paseo plugin. Vertex AI, project my-project, region global.",
  "command": ["claude"],
  "options": { "extraArgs": { "settings": "{\"env\":{\"CLAUDE_CODE_USE_VERTEX\":\"1\"},\"modelOverrides\":{\"claude-sonnet-5-5\":\"claude-sonnet-5-5\"}}" } },
  "models": [{ "id": "claude-sonnet-5-5", "label": "vertex-claude-sonnet-5-5", "isDefault": true }]
}
```

`extends: "claude"` reuses Paseo's built-in Claude Code integration. Only the settings layer and the model list differ.

### Why a settings layer instead of `env`

Claude Code applies the `env` block of `~/.claude/settings.json` over its process environment. A Vertex switch set in the provider's `env` would lose to a user setup that points Claude Code at something else, such as a gateway.

A settings layer sits above the user's settings, so it wins. It travels as the provider option `extraArgs.settings`, never as `--settings` in the command: Paseo passes its own `--settings` for some models (fast mode on Opus 5.5, ultracode), and Claude Code keeps only the last one, so a layer in the command was silently dropped for those models and the agent ran on the user's normal setup. Paseo merges `extraArgs.settings` into its own flag settings instead. Because the entry now has `options` of its own, it would no longer inherit the built-in `claude` provider's options, so the plugin copies them in (sandbox, allowed tools and so on) and merges a `claude` `extraArgs.settings` given as inline JSON under the layer; one given as a file path is not carried over. The layer holds:

| Key | Value | Why |
|---|---|---|
| `env.CLAUDE_CODE_USE_VERTEX` | `1` | Claude Code's own Vertex mode |
| `env.ANTHROPIC_VERTEX_PROJECT_ID`, `env.CLOUD_ML_REGION` | the project and region | Where the calls go |
| `env.ANTHROPIC_VERTEX_BASE_URL` | the Vertex API root for the region, such as `https://aiplatform.googleapis.com/v1` | Claude Code sends its calls to this host whenever the variable is set. Pinned, so a value in the daemon's environment or the user's settings cannot send them elsewhere |
| `env.CLAUDE_CODE_USE_BEDROCK`, `_MANTLE`, `_ANTHROPIC_AWS`, `_ANTHROPIC_GOOGLE_CLOUD`, `_FOUNDRY`, `_GATEWAY` | empty, which means off | Claude Code checks these providers before Vertex, so any of them switched on elsewhere would take the agent off Vertex |
| `env.ANTHROPIC_UNIX_SOCKET` | empty | Covers a socket set in the user's settings; one in the environment is emptied at launch, see below |
| `env.CLAUDE_CODE_SKIP_VERTEX_AUTH` | empty | A Vertex gateway setup in the user's settings skips Google authentication; with the host pinned to Google every call would fail |
| `env.ANTHROPIC_DEFAULT_{FABLE,OPUS,SONNET,HAIKU}_MODEL` | the newest selected model of each family | Claude Code resolves these aliases internally, for example for its background Haiku calls and a subagent asking for `fable`. A family with no selected model falls back to the smallest selected model |
| `modelOverrides` | each model mapped to itself | Neutralises a user-level override for the same ID, such as one that maps it to a gateway's model name |
| `availableModels` | the Claude family prefixes (`claude-opus`, `claude-sonnet`, `claude-haiku`, `claude-fable`), then every selected model and alias target | `availableModels` is an allowlist, and the highest settings source that sets it owns it whole, so this list replaces the user's. A subagent whose model is not on the list is not refused: it silently runs on the agent's own model. With a user list naming only gateway IDs, a subagent on `sonnet` ran on Opus. An entry matches every model ID that begins with it, so the prefixes allow every Claude model, as with no list. The exact IDs keep the selected models allowed when the user's settings set `availableModelsMatch` to `exact` |

The rest of the user's Claude Code settings, such as permissions, hooks, skills and the status line, stay in effect.

Three variables are read from Claude Code's starting environment, before any settings apply, so no layer can reach them:

| Variable | What it does when set |
|---|---|
| `ANTHROPIC_UNIX_SOCKET` | Sends every request through a local socket |
| `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST` | Tells Claude Code its host manages provider routing, so it ignores the whole layer; the call then goes to the first-party provider |
| `CLAUDE_CODE_HOST_AUTH_ENV_VAR` | The same, through the host's authentication |

The plugin's `agent.open.before` hook sets these three to empty values in each Claude (Vertex) agent's launch environment, on top of the daemon's own. They are the only variables the plugin adds to a Claude agent.

### Subagents

Paseo's **Subagents** track shows two different things:

- **The harness's own subagents**, such as Claude Code's Task tool. They run inside the agent's process, so they stay on Vertex. On Claude (Vertex) the whole Claude Code process is in Vertex mode: a subagent on another model (`haiku`, `sonnet`, `opus`, `fable`) gets the selected Vertex model of that family, or the smallest selected one. A subagent pinned to a model ID that is not selected, such as `claude-sonnet-5`, calls Vertex with that ID; if the project cannot call it, the subagent fails. A model blocked by an allowlist in Claude Code's managed settings runs on the agent's own model instead, without a word; the subagent's `resolvedModel` in the agent's transcript shows which model ran. OpenCode's built-in subagents use the agent's Vertex model; an agent definition in the user's own OpenCode config that names a model from another provider goes to that provider, by OpenCode's design.
- **Paseo child agents**, started with Paseo's `create_agent` tool or `paseo run`. They are separate agents and name their own provider, which can be any provider on the host. Paseo does not make them inherit the parent's provider.

### OpenCode

The OpenCode provider extends `opencode` and lists models by OpenCode's IDs: `google-vertex-anthropic/claude-sonnet-5-5@default` for Claude, `google-vertex/gemini-4-argon` for Gemini, `google-vertex/deepseek-ai/deepseek-v4.1-flash-maas` for a partner model. OpenCode reaches Vertex with those two providers of its own, using Application Default Credentials. They need the project and location, which the plugin hands over as an inline OpenCode config in `OPENCODE_CONFIG_CONTENT`. It also pins OpenCode's background model (`small_model`, for titles and summaries) to a selected model, preferring Haiku, then Flash-Lite, Flash and Sonnet, otherwise the first selected, so those calls stay on Vertex and on a model the project can call:

```json
{
  "provider": {
    "google-vertex-anthropic": {
      "options": { "project": "my-project", "location": "global", "baseURL": "https://aiplatform.googleapis.com/v1/projects/my-project/locations/global/publishers/anthropic/models" },
      "models": { "claude-sonnet-5-5@default": { "name": "vertex-claude-sonnet-5-5" } }
    },
    "google-vertex": {
      "options": { "project": "my-project", "location": "global", "apiKey": "" },
      "models": { "gemini-4-argon": { "name": "vertex-gemini-4-argon" } }
    }
  },
  "small_model": "google-vertex-anthropic/claude-sonnet-5-5@default"
}
```

OpenCode merges that over the user's own config files, so the provider works with or without an `opencode.jsonc`.

Two options keep the calls on the configured project, whatever the daemon's environment says:

- `google-vertex-anthropic` gets an explicit `baseURL` built from the configured project and region. Without it, OpenCode's loader builds one from `GOOGLE_CLOUD_PROJECT` (or `GCLOUD_PROJECT`, `GCP_PROJECT`) whenever the environment sets the location to `us` or `eu`, and that URL wins over the configured project.
- `google-vertex` gets an empty `apiKey`. Without it, the Vertex SDK reads `GOOGLE_VERTEX_API_KEY` and switches Gemini to API-key ("Express") mode, whose URL names no project, so usage lands on the key's project. It gets no `baseURL`, because OpenCode builds partner-model URLs from a template of its own, which a `baseURL` would replace.

#### Effort levels

Each OpenCode (Vertex) model gets Paseo's effort picker with OpenCode's own levels for that model: OpenCode calls them variants, presets it applies to the request (Claude's adaptive thinking effort, Gemini's thinking level, a partner model's reasoning effort). Paseo passes the chosen level to OpenCode as the variant, exactly as for its built-in OpenCode provider; **Default** sends none and leaves OpenCode's default. The levels differ per model, for example low to max for Claude 5.5, low to xhigh for Gemini 4, high and max for GLM 5.2, and none for Grok 4.20 reasoning.

Paseo cannot read them from OpenCode for this provider, because it lists OpenCode models from its shared server, which never sees the plugin's Vertex config. So the plugin runs `opencode models --verbose` itself, with that config in the environment as an agent gets it, and writes each model's variants into the provider as `thinkingOptions` (`server/opencode-variants.ts`). One listing takes about a second and holds every model OpenCode knows, so it rarely needs repeating. Only **Apply** in the Status card waits for a fresh listing; press it after changing or upgrading OpenCode. Everything else (saves, opening the screen, an agent starting) uses the last listing, or the levels the provider already has, and starts a new listing in the background when one is due: after an hour of the machine's awake time, when a model the listing was not asked about is selected, or five minutes after a failure. The providers are rewritten when it finishes.

A background listing runs only a command Paseo itself would run for an agent: the default `opencode`, a command already listed successfully, or the saved command once an agent starts on the provider. A command half-typed in the settings screen is never run by a save; the Status card says when such a command will be read. A listing must finish within 10 seconds; then the whole command, children included, gets SIGTERM and a second later SIGKILL.

Variants you define or disable in your user-level OpenCode config are included; a workspace's own `opencode.json` is not read, because the listing does not run in a workspace. If OpenCode cannot be run, the models keep the effort levels they already had, and the Status card says why until a listing succeeds.

`OPENCODE_CONFIG_CONTENT` is the only variable the plugin adds to an OpenCode agent; nothing else reaches the agent's shell, so the user's own `gcloud` and Google SDK calls are unaffected. It cannot sit in the provider's `env`. Paseo runs OpenCode agents on one shared OpenCode server, and a provider's static `env` did not reach it. Instead, the plugin's `agent.open.before` hook adds the variable to each agent opened on `opencode-vertex`. Paseo gives a session whose launch environment has extra variables a dedicated OpenCode server started with that environment, and merges its own OpenCode plugin into the `OPENCODE_CONFIG_CONTENT` it finds there.

### What the environment cannot change

`npm run check:routing` runs the real harness binaries with the config this checkout writes and expects every call to answer from the configured project. It sets each variable below on its own, then all of them together, and for Claude Code also puts all of them in the user's own settings file. It reads the project and models from the plugin's saved settings and makes about 40 one-word calls. With `--controls` it repeats every case without the plugin's pins, which shows which variables take effect in the installed versions.

| Harness | Variables it sets to hostile values |
|---|---|
| Claude Code | the provider switches, `ANTHROPIC_UNIX_SOCKET`, `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST`, `CLAUDE_CODE_HOST_AUTH_ENV_VAR`, `CLAUDE_CODE_SKIP_VERTEX_AUTH`, `ANTHROPIC_VERTEX_BASE_URL`, `ANTHROPIC_VERTEX_PROJECT_ID`, `CLOUD_ML_REGION`, `GOOGLE_CLOUD_QUOTA_PROJECT` |
| OpenCode | `GOOGLE_CLOUD_PROJECT` with `GOOGLE_CLOUD_LOCATION`, `GOOGLE_VERTEX_PROJECT` with `GOOGLE_VERTEX_LOCATION`, `GCLOUD_PROJECT`, `GCP_PROJECT`, `VERTEX_LOCATION`, `GOOGLE_VERTEX_API_KEY`, `GOOGLE_CLOUD_QUOTA_PROJECT` |

What still applies:

- Claude Code's managed settings, which an administrator enforces on the machine, rank above the plugin's layer.
- Claude Code's per-model region variables, such as `VERTEX_REGION_CLAUDE_5_5_SONNET`, are not pinned: their names change between Claude Code versions. With the host pinned, such a variable changes only the location in the request for that one model. On the global host that request fails (HTTP 501); the project stays the configured one.
- The calls go to Google's public Vertex hosts. A Private Service Connect endpoint set in `ANTHROPIC_VERTEX_BASE_URL` is replaced.
- A network proxy (`HTTPS_PROXY` and the like) still carries the calls; they keep their destination.
- A per-agent `providerOptions.settings` on a model without fast mode replaces the layer inside Paseo itself, and that agent then runs on the user's normal Claude Code setup.
- The plugin checks the installed Claude Code: `claude --version` against the oldest version the routing was checked with (`MIN_CLAUDE_CODE` in `server/claude-code.ts`), and whether its executable names each selected model. The **Status** card says when Claude Code needs an update. A command that is a wrapper script, not Claude Code itself, gets only the version check
- An `availableModels` list in Claude Code's managed settings ranks above the layer. A subagent on a model it leaves out runs on the agent's own model
- Partner models in the `us` and `eu` locations are untested: OpenCode builds their URLs with `<location>-aiplatform.googleapis.com`, which is not Google's multi-region host.

### Discovery

Discovery covers the families picked in the **Discover models** card (`shared/families.ts`). Each group is one row of chips; pressing a group name switches all its families on or off:

| Group | Families | Where the IDs come from | Probe |
|---|---|---|---|
| Claude | Opus, Sonnet, Haiku, Fable | Model Garden catalog of `anthropic` | `rawPredict`, Anthropic's format |
| Gemini | Gemini 4, Pro, Flash | Model Garden catalog of `google` | `generateContent` |
| Partner models | DeepSeek, Grok, Llama, Mistral, GLM, GPT-OSS, Qwen, Gemma | Model Garden catalogs of the partner publishers, plus models.dev | Vertex's OpenAI-compatible endpoint, `endpoints/openapi/chat/completions` |

Partner ("model as a service") models need a second source because Model Garden's catalog lists only some of them: on the test project it listed Mistral and Grok, while the callable DeepSeek, GLM, GPT-OSS and Gemma models were missing. models.dev is the public catalog OpenCode itself uses; discovery takes its `google-vertex` partner models that support tool calls. If models.dev is unreachable, discovery says so and continues with the catalogs alone.

Each model gets one request of at most 16 output tokens. A model that rejects that budget for its thinking (a 400 that mentions thinking or the token budget) gets one retry with 2048 tokens, so it is not reported as broken. Each model has 12 seconds, its retry included, eight run at a time, and the whole discovery, sign-in and catalog listing included, answers within 24 seconds: Paseo cuts off any plugin request after 30. A model not reached in time is reported as not checked. A callable model shows its response time. Gemini's speech, image, embedding and live models are not chat models and never listed.

A publisher's catalog holds every model, enabled or not. The screen splits the result in two. **Offered models** lists the saved selection, with or without a discovery; an offered model the last Discover found not callable keeps its switch and gets a reason marker. The **Discover models** card lists only callable models that are not offered yet, plus a note counting the ones already offered. Both lists sort by family, newest first. The rest fold out under **Unavailable models**, each with the reason. Discover saves the project and region before it runs, and the plugin process keeps the last result, so reopening the screen does not probe again:

| Result | Meaning |
|---|---|
| Callable (200) | The project can use it |
| Not enabled (404) | The project cannot use it: not enabled in Model Garden, or not available to the project |
| Needs publisher data sharing (403) | The model requires a data-sharing agreement |
| Permission denied (403) | The credentials lack Vertex AI permissions on the project |
| Blocked by an organization policy | An org policy constraint forbids the model |
| No answer in time | The model did not answer within its 12 seconds, or discovery ran out of time before reaching it |

### Credentials

The server side reads Application Default Credentials itself: `GOOGLE_APPLICATION_CREDENTIALS`, or `~/.config/gcloud/application_default_credentials.json`. It handles `authorized_user` and `service_account` files. Any other type falls back to `gcloud auth application-default print-access-token`. Tokens stay in memory and are never logged.

### Applying changes

The screen has no Save buttons. Switches save at once and most text fields about a second after typing pauses. An empty or invalid field keeps its saved value and shows why. The project and region are the exception: a valid prefix of a project ID can be another real project ("acme-dev" while typing "acme-dev-sandbox"), so they are used only when you press **Use** or **Discover**, or leave the screen, and a region must be a complete location (`global`, `us`, `eu`, or a region such as `us-east5`). The project cannot be cleared from the screen, only replaced. A provider ID is still saved once it is valid, so a pause while renaming one can briefly create the intermediate provider. Saves run through one queue, and each builds its document from the latest saved settings when it runs, so a slow Discover or quick clicks never write back stale values. A save writes only the fields edited on this screen, so a change made on another device to a field not touched here is never written back; when nothing is waiting to be saved, the fields reload with it. Typing not yet saved when the screen closes is saved then.

Every save calls the plugin's `vertex.apply` RPC, which writes the providers through the Paseo SDK's `config.patch`. Applies run one at a time, and the daemon applies each at once, with no restart. Opening the settings screen, or opening an agent on one of the plugin's providers, also checks whether the providers in Paseo's config still match what this version would write, and rewrites them if not, so an upgrade takes effect without a save. The plugin never creates a provider while Paseo cannot list its providers, because the ID might belong to another plugin. Turning a harness off, or deselecting every model that harness can run, removes its provider.

The plugin recognises its own provider by the description prefix `Managed by the vertex-ai Paseo plugin`. It also recognises `Managed by the paseo-vertex-models plugin`, the prefix written by earlier builds, and rewrites such a provider with the new prefix on the next apply. It never edits or removes a provider without one of these prefixes. If the chosen provider ID is already taken by another provider, it says so and leaves that provider alone.

## Adding a harness

Each harness is a target in `server/targets/`. A target extends one of Paseo's first-class providers, says which models it supports, and returns its `agents.providers` entry. A target whose settings cannot travel in the provider entry returns them from `launchEnv`, which the `agent.open.before` hook adds at launch:

1. Implement `Target` from `server/targets/types.ts`, like `server/targets/claude.ts` or `server/targets/opencode.ts`.
2. Add its options under `targets` in `shared/settings.ts`.
3. List it in `server/targets/index.ts`, and add it to `TARGETS` in `client/settings-screen.tsx`. The screen builds its section from that list.

## Adding a model family

Add an entry to `FAMILIES` in `shared/families.ts`: an ID, the heading it is listed under, a label, the publisher, and a `matches` test on the Vertex model ID. A partner family needs nothing else: its models are found through models.dev and the partner catalogs, and OpenCode runs them through `google-vertex`. A new publisher type needs its probe in `server/gcp.ts` and its provider mapping in each target that can run it.

## Development

Install the locked dependencies:

```bash
npm ci
```

Typecheck and run the tests, the same checks CI runs:

```bash
npm run typecheck
npm test
```

Load a change into Paseo without restarting the daemon:

```bash
paseo plugin reload vertex-ai
```

Regenerate the listing images after a change to the settings screen. It renders the real screen with demo data in headless Chromium:

```bash
npm run screenshots
```

The first run needs Playwright's browser:

```bash
npx playwright install chromium-headless-shell
```

Read the plugin's output:

```bash
paseo plugin logs vertex-ai
```

## Releasing

Releases are tag-driven, the same way as the [Claude Auth Switch plugin](https://github.com/ywy50/paseo-claude-auth-switch): bump the version, move the changelog's **Unreleased** notes into a version section, push, then tag. The release workflow checks, packages and publishes it. The steps are in [docs/releasing.md](docs/releasing.md).

## Layout

| Path | Is |
|---|---|
| `index.server.ts` | Server entry: settings document, the three RPCs, the `agent.open.before` hook |
| `server/gcp.ts` | Credentials, Model Garden catalogs and models.dev, probes for Claude, Gemini and partner models |
| `server/apply.ts` | Writes and removes the providers through `config.patch` |
| `server/targets/` | One file per harness |
| `index.client.tsx`, `client/settings-screen.tsx` | The settings screen, a sidebar row and a Command Center item that open it |
| `shared/families.ts` | The model families Discover can look for |
| `shared/` | Zod contracts for the settings and RPCs |
| `OVERVIEW.md` | The plugin's listing page |
| `CHANGELOG.md` | Release notes; each version section becomes a GitHub release |
| `docs/releasing.md`, `tools/release.mjs` | The release steps, and the check the release workflow runs |
| `docs/cookbook/` | Runbooks |
| `.github/workflows/` | `checks.yml` on every push and pull request, `release.yml` on a `v*` tag |
| `test.mjs`, `test-release.mjs` | Tests (`npm test`) |
| `tools/preview/`, `tools/screenshots.mjs` | The browser preview behind `npm run screenshots` |
| `assets/` | Icon and listing screenshots: `settings.png`, `discover.png`, `settings-compact.png` |
