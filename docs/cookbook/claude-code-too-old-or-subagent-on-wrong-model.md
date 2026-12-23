# Claude Code is too old, or a subagent runs on the wrong model

Two symptoms with one place to look. The **Status** card in **Vertex AI** says Claude Code needs an update, or a Claude (Vertex) agent starts a subagent on `sonnet` (or another family) and the subagent answers from the agent's own model instead. Claude Code reports neither one as an error.

## Ground rules

1. **Do not restart the Paseo daemon.** A Claude Code update and the plugin's rewrite of its providers both apply without one.
2. **Running agents keep their old setup.** An agent picks up a new Claude Code or new provider settings only when it starts. Start a new agent to check a fix.
3. **Update the copy Paseo runs.** The note names the command from the **Claude Code** row of the settings when it is not the default `claude`. Updating another copy on the machine changes nothing for Paseo.

## Steps

1. Open **Vertex AI** in the sidebar and read the **Status** card. A note starting with "Claude (Vertex): Claude Code" names the installed version and what is missing.

2. If the note says Claude Code is too old, or does not know a model yet, and the command is the default `claude`, update it on the machine running Paseo. For another command, or a Claude Code installed through a package manager, update it the way it was installed:

   ```bash
   claude update
   ```

3. Press **Apply** at the bottom of the Status card. It checks the command again, as the Paseo daemon finds it, and the note goes away once that copy is new enough. If the note stays, the daemon runs another copy than the one you updated: set its full path as the command in the **Claude Code** row, or update that copy.

4. If a subagent ran on the agent's own model, press **Apply** to rewrite the provider, then start a new agent. A provider written by a plugin version without the `availableModels` fix (see the changelog) has no `availableModels` list, so an allowlist in your own Claude Code settings sends such subagents to the agent's model.

5. If it still happens, check Claude Code's managed settings (set by an administrator) for an `availableModels` list. It ranks above the plugin's settings, and a subagent on a model it leaves out runs on the agent's own model.

## Background

`availableModels` is an allowlist. Claude Code resolves a subagent's model (`sonnet` becomes the selected Sonnet, such as `claude-sonnet-5-6`) and then checks it against that list. A model that is not on the list is not refused: the subagent silently runs on the agent's own model. A list written for a gateway names gateway IDs, never the plain Vertex IDs, so every subagent fell back. The highest settings source that sets the list owns it whole, so the plugin's list replaces your own. It names the Claude family prefixes (`claude-sonnet` matches every Sonnet ID), which allows every Claude model as if there were no list, and the selected IDs, which still count when your settings set `availableModelsMatch` to `exact`.

A subagent asking for a family (`opus`, `sonnet`, `haiku`, `fable`) gets the selected model of that family, or the smallest selected model when the family has none. A subagent pinned to a model ID that is not selected calls Vertex with that ID, and fails if the project cannot call it.

Claude Code also carries a table of the Claude models it knows. A model newer than the installed version still answers, but Claude Code logs it as `unrecognized_model` and treats it as unknown. Claude Code has no command that lists its models, so the plugin reads the executable the command resolves to for each selected model ID, and compares its `--version` with the oldest version the plugin's Vertex routing was checked with.

## Verify

Start an agent on an Opus model that starts one Sonnet subagent. Set `MODEL` to the Opus model as `paseo provider models claude-vertex` lists it:

```bash
MODEL=claude-vertex/claude-opus-5-5
```

```bash
paseo run --provider "$MODEL" --title vertex-subagent-check 'Call the Agent tool once with subagent_type general-purpose, model "sonnet", prompt "Reply with the word hi." Then reply DONE.'
```

Claude Code records the model each subagent ran on as `resolvedModel` in the agent's transcript, a `.jsonl` file under `~/.claude/projects/`. Right after the agent finishes, its transcript is the newest one there. This prints the models recorded in it, which must be the selected Sonnet model:

```bash
grep -h -o '"resolvedModel":"[^"]*"' "$(ls -t ~/.claude/projects/*/*.jsonl | head -1)"
```
