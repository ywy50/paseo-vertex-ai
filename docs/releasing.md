# Cutting a release

Releases follow the same tag-driven pattern as the [Claude Auth Switch plugin](https://github.com/ywy50/paseo-claude-auth-switch). `package.json` is the version source; npm keeps the matching copies in `package-lock.json`. A `vX.Y.Z` tag on a commit contained in `main` runs the release workflow.

1. Choose the next version: patch for fixes, minor for compatible features, major for breaking changes. A breaking change here is one that needs users to redo their settings, or changes the provider IDs or model IDs that existing agents use. Update the package and lockfile together without creating a tag yet. This example increments the patch version:

   ```bash
   npm version patch --no-git-tag-version
   ```

2. Move entries from `CHANGELOG.md`'s **Unreleased** section into a dated version section. Leave **Unreleased** in place for future work. The version section becomes the GitHub release notes. Change the tag in the README's install command (`--ref vX.Y.Z`) to the new version; `npm test` fails until it matches `package.json`.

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

Download the release's `.tar.gz` and `.sha256` into an empty directory. Check the checksum there:

```bash
sha256sum -c paseo-vertex-ai-v*.tar.gz.sha256
```

Check that the archive was built by this repository's release workflow:

```bash
gh attestation verify paseo-vertex-ai-v*.tar.gz --repo ywy50/paseo-vertex-ai
```

Extract the archive and install its directory with `paseo plugin add`. Paseo supplies the runtime SDK libraries. `npm ci` is needed when developing or running tests, not for this plugin's Git or archive installation.

If a workflow fails transiently before publishing, rerun it. Fix source failures on main and choose a new patch version. Do not move a tag already used by a published release or a registry review.

## Submit the registry update

Paseo's registry pins each plugin to one reviewed Git commit, and its bot never changes a review PR once it exists ("Once a PR exists, the reviewer owns it", [registry README](https://github.com/getpaseo/plugins/blob/main/README.md)). A new release reaches the registry in one of two ways, depending on whether the plugin is listed yet.

While the first submission's review PR is still open, reply on that review PR, as [Paseo's publishing docs](https://paseo.sh/docs/plugins/publishing.md) say: "reply on the review PR with the corrected version/revision ... The reviewer updates the pin and listing."

1. Comment on the review PR (getpaseo/plugins#5171 for this plugin) with the new tag, its full commit SHA, the test count and a short summary of what changed.
2. Edit the submission issue (#5170) so its **Source** link names the same tag, and update the version, commit SHA and test count in its summary. The reviewer reads the issue too.
3. Do not open another submission issue while that PR is open: it would give the reviewer a second PR for the same plugin.

Once the plugin is listed, each release is a new submission issue: "Git updates are manual: open a new submission with the desired reference". After verifying the release archive, open [Paseo's live issue chooser](https://github.com/getpaseo/plugins/issues/new/choose) and select the form Paseo currently offers for plugin submissions. If the chooser directs submissions elsewhere, follow that route.

Title it "Update Vertex AI (Gemini Platform) to vX.Y.Z". In **Source**, give the repository URL at the tag and a `Commit:` line with the tag's full SHA. Tick the same categories, and in the description name the existing listing and its current pin and summarise what changed, the same way as other Git update issues in the registry (for example "Update Workspace Notepad").

For CLI submissions, list the upstream templates at release time. This reads the registry repository's current default branch and prints links to the files it contains.

```bash
gh api repos/getpaseo/plugins/contents/.github/ISSUE_TEMPLATE --jq '.[] | select(.type == "file" and .name != "config.yml") | .html_url'
```

Open the applicable template from that output and use its current headings and labels. If the directory has moved or no submission template is listed, return to the live chooser for the current submission route.

`OVERVIEW.md` is the listing page. The registry validator rejects installation commands in it, so keep `paseo plugin add`, `npm install` and `npm i` out of that file.
