# Removing the plugin cleanly

Removes the plugin and the providers it wrote. `paseo plugin remove` alone deletes the plugin and its saved settings, but leaves **Claude (Vertex)** and **OpenCode (Vertex)** in Paseo's `config.json`. Those leftovers still appear in the model picker, and OpenCode (Vertex) no longer works without the plugin's hook.

## Ground rules

1. **Turn the providers off before removing the plugin.** While the plugin runs, it removes its own providers. After removal nothing does.
2. **Never remove an entry by hand without its marker.** The plugin's entries have a description starting with `Managed by the vertex-ai Paseo plugin`. Entries written by earlier builds start with `Managed by the paseo-vertex-models plugin` instead; the plugin still recognises them as its own.

## Steps

1. Open **Vertex AI** and switch off **Add a Claude Code provider** and **Add an OpenCode provider**. The Status card then says both are not in Paseo's model picker.

2. Remove the plugin. This also deletes its saved settings:

   ```bash
   paseo plugin remove vertex-ai
   ```

## If the plugin is already gone

Remove the leftover entries from Paseo's config by hand. Back the file up first:

```bash
cp ~/.paseo/config.json ~/.paseo/config.json.bak-$(date +%Y%m%d-%H%M%S)
```

Delete every provider whose description starts with either marker, the current one or the one from earlier builds. Providers without one of these prefixes, including ones that only mention the words later in their description, are kept:

```bash
jq 'if .agents.providers then .agents.providers |= with_entries(select(((.value.description // "") | tostring) as $d | ["Managed by the vertex-ai Paseo plugin", "Managed by the paseo-vertex-models plugin"] | any(. as $m | $d == $m or ($d | startswith($m + ". "))) | not)) else . end' ~/.paseo/config.json > ~/.paseo/config.json.new && mv ~/.paseo/config.json.new ~/.paseo/config.json
```

The new file is created with your default permissions. The config can hold secrets in provider `env` blocks, so make it readable by you only again:

```bash
chmod 600 ~/.paseo/config.json
```

Apply the change without restarting the daemon:

```bash
paseo reload
```

## Verify

Neither provider is listed any more:

```bash
paseo provider ls
```
