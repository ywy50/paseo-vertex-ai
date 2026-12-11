# A model is missing from Paseo's model picker

A model you switched on in **Vertex AI** does not appear under **Claude (Vertex)** or **OpenCode (Vertex)** when you choose a model for an agent. The plugin builds those providers from three things: the saved project, the selected models, and whether each harness is switched on. Each step below checks one link in that chain.

## Ground rules

1. **Do not restart the Paseo daemon.** Every fix here applies live. A restart stops every running agent.
2. **Check the right harness.** Claude (Vertex) offers only Claude models. Gemini and partner models (DeepSeek, Grok, ...) appear only under OpenCode (Vertex).

## Steps

1. Open **Vertex AI** in the sidebar and look at the **Status** card. Each harness says whether it is in Paseo's model picker and with which models. If it says "not in Paseo's model picker", its hint says why: turned off, no project, or no model it can run.

2. Ask the daemon which providers it has. A provider marked anything but `available` cannot be picked:

   ```bash
   paseo provider ls
   ```

3. List the models one provider offers, replacing the provider ID if you changed it in the settings:

   ```bash
   paseo provider models claude-vertex
   ```

4. If the Status card shows the model but the daemon does not, write the providers again with **Apply** at the bottom of the Status card, then repeat step 3.

5. If **Apply** reports an error, read the plugin's output:

   ```bash
   paseo plugin logs vertex-ai
   ```

6. If the plugin itself is not running, its row in this list shows the load error:

   ```bash
   paseo plugin ls
   ```

## Background

The plugin writes one entry per harness into `agents.providers` in Paseo's `config.json`, through the Paseo SDK, and marks each with the description prefix `Managed by the vertex-ai Paseo plugin`. Entries written by earlier builds start with `Managed by the paseo-vertex-models plugin`; the plugin still recognises them and rewrites them with the new prefix. It never touches an entry without one of these prefixes. If the provider ID you chose already belongs to another provider (one you created, another plugin's, or a Paseo built-in), the Status card says so, and nothing is written for that harness; choose another ID.

A model listed as callable during Discover can still be missing if it was switched on for a harness that cannot run it, as described in ground rule 2.

## Verify

Start an agent on the model from the CLI, in a scratch directory. A reply means the provider and the model work. Set `MODEL` to the provider and model you were missing, as `paseo provider models` lists them:

```bash
MODEL=claude-vertex/claude-sonnet-5-5
```

```bash
paseo run --provider "$MODEL" --title vertex-check "Reply with the single word ok"
```
