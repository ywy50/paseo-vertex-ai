# Cutting a release

Releases follow the same tag-driven pattern as the Claude Auth Switch plugin. `package.json` is the version source; npm keeps the matching copies in `package-lock.json`. A `vX.Y.Z` tag on a commit contained in `main` runs the release workflow.

1. Choose the next version: patch for fixes, minor for compatible features, major for breaking changes. A breaking change here is one that needs users to redo their settings, or changes the provider IDs or model IDs that existing agents use. Update the package and lockfile together without creating a tag yet. This example increments the patch version:

   ```bash
   npm version patch --no-git-tag-version
   ```

2. Move entries from `CHANGELOG.md`'s **Unreleased** section into a dated version section. Leave **Unreleased** in place for future work. The version section becomes the GitHub release notes.

3. If `paseo-plugin.json` needs a newer Paseo for an API the release uses, raise `requirements.paseo`.

4. Run the same checks as CI:

   ```bash
   npm run typecheck
   npm test
   ```

   If Claude Code or OpenCode was upgraded since the last release, or the config the plugin writes for them changed, also run the routing check. It needs the plugin's settings saved with a project, and calls that project about 40 times with a one-word prompt:

   ```bash
   npm run check:routing
   ```

5. If the settings screen changed, regenerate the listing screenshots and commit them with the release:

   ```bash
   npm run screenshots
   ```

6. Commit and push the release changes to `main`, and wait for the Checks workflow to pass.

7. Tag the published main commit. These commands read its version rather than typing it again:

   ```bash
   git fetch origin
   version=$(git show origin/main:package.json | node -e 'let text="";process.stdin.on("data",chunk=>text+=chunk);process.stdin.on("end",()=>console.log(JSON.parse(text).version))')
   git tag -a "v$version" origin/main -m "Vertex AI (Gemini Platform) $version"
   git push origin "v$version"
   ```

8. Watch the release workflow:

   ```bash
   gh run list --workflow release.yml
   ```

The workflow checks main ancestry, matching versions in the package and lockfile, and a nonempty changelog section. It then installs locked dependencies, runs the full checks, archives the exact tagged tree, writes a SHA-256 checksum, attests the archive's provenance, and publishes a GitHub release. There are no platform binaries or npm publication steps.

Download the release's `.tar.gz` and `.sha256` into the same directory. Verify it, replacing the version below with the release you downloaded:

```bash
sha256sum -c paseo-vertex-ai-v0.1.0.tar.gz.sha256
```

Extract the archive and install its directory with `paseo plugin add`. Paseo supplies the runtime SDK libraries. `npm ci` is needed when developing or running tests, not for this plugin's Git or archive installation.

If a workflow fails transiently before publishing, rerun it. Fix source failures on main and choose a new patch version. Do not move a tag already used by a published release or a registry review.

## Submit the registry update

After verifying the release archive, open [Paseo's live issue chooser](https://github.com/getpaseo/plugins/issues/new/choose). Select the form Paseo currently offers for plugin submissions or registry updates. If the chooser directs submissions elsewhere, follow that route. The chooser lists the available forms even when their titles or filenames change.

Follow the selected form's current instructions, fields, categories, and labels. For a version update, identify the existing listing and provide the published tag, its full commit SHA, and a short change summary in the appropriate fields.

The first submission was getpaseo/plugins issue "Vertex AI (Gemini Platform)" for `v0.1.0`; later ones are titled "Update Vertex AI (Gemini Platform) to vX.Y.Z", and name the existing listing, the tag's full commit SHA and what changed, the same way as the Claude Auth Switch updates.

For CLI submissions, list the upstream templates at release time. This reads the registry repository's current default branch and prints links to the files it contains.

```bash
gh api repos/getpaseo/plugins/contents/.github/ISSUE_TEMPLATE --jq '.[] | select(.type == "file" and .name != "config.yml") | .html_url'
```

Open the applicable template from that output and use its current headings and labels. If the directory has moved or no submission template is listed, return to the live chooser for the current submission route.

`OVERVIEW.md` is the listing page. The registry validator rejects installation commands in it, so keep `paseo plugin add`, `npm install` and `npm i` out of that file.
