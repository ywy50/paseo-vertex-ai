# An OpenCode (Vertex) agent says "Model not found"

An agent on **OpenCode (Vertex)** fails at its first message with an error like `Model not found: google-vertex/gemini-4-argon. Did you mean: gemini-4-argon?`. OpenCode did not get the plugin's Vertex config, so it does not know the `google-vertex` provider's project or the model.

## Ground rules

1. **Do not restart the Paseo daemon.** Reloading the plugin is enough, and it does not interrupt a running turn.
2. **A Claude model working proves nothing.** If your own `opencode.jsonc` configures `google-vertex-anthropic`, Claude models work even without the plugin's config. Test with a Gemini or partner model.

## Steps

1. Make sure the plugin is running. The config travels through the plugin's `agent.open.before` hook, which runs only while the plugin does:

   ```bash
   paseo plugin ls
   ```

2. If it is disabled, enable it:

   ```bash
   paseo plugin enable vertex-ai
   ```

   If it failed, reload it:

   ```bash
   paseo plugin reload vertex-ai
   ```

3. Open **Vertex AI** and check that a project is saved and the model is switched on. The hook adds nothing without a project.

4. Check the **Status** card. If it says the OpenCode provider ID is taken, that ID belongs to a provider you created yourself, and the hook deliberately leaves it alone. Choose another provider ID under **OpenCode**.

5. Start a new agent on the model. An agent that was opened before the plugin ran keeps its old launch settings; Paseo reopens open agents before their next prompt when a plugin with an `agent.open.before` hook starts.

## Background

OpenCode reaches Vertex through its own `google-vertex` and `google-vertex-anthropic` providers. The plugin hands them the project, location and model names as an inline OpenCode config in `OPENCODE_CONFIG_CONTENT`.

That variable cannot live in the Paseo provider's own `env`. Paseo normally runs every OpenCode agent on one shared OpenCode server, and a provider's static `env` does not reach it. When an agent's launch environment carries extra variables, which the plugin's hook adds, Paseo starts a dedicated OpenCode server for that agent with them. Paseo also merges its own OpenCode plugin into the `OPENCODE_CONFIG_CONTENT` it finds, so both configs survive.

## Verify

While an OpenCode (Vertex) agent runs, a second `opencode serve` process exists, and only that one carries the Vertex config. The second command prints `1` for the process that has it:

```bash
pgrep -fl 'opencode.*serve'
```

```bash
for p in $(pgrep -f 'opencode.*serve'); do printf "%s " $p; ps eww -o command= -p $p | grep -c google-vertex; done
```
