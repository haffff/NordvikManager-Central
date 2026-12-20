---
sidebar_position: 5
title: Packaging and release
---

# Packaging and release

An addon is a zip of its `addon_files/` folder, with built card scripts in `Resources/`. GMs install it
from the addon registry, from a file or from a URL (*Addons → Addons*).

## info.json

The addon's own description, at the root of the zip:

```json
{
  "$schema": "https://raw.githubusercontent.com/haffff/NordvikManager-Addons/refs/heads/main/schemas/addon.json",
  "key": "dnd5e",
  "name": "Fifth Edition (SRD)",
  "description": "Fifth edition rules support for Nordvik Manager.",
  "version": "0.0.4",
  "author": "haffff",
  "license": "MIT",
  "repositoryUrl": "https://github.com/haffff/NordvikManager-5E"
}
```

| Field | Rules |
|---|---|
| `key` | Required. Lowercase letters and digits only. It prefixes the addon's resources (`dnd5e_index.html`) and actions (`dnd5e/roll_attribute`), so never change it after release. |
| `name` | Letters, digits, spaces and `- ( ) . , : ' &`. |
| `version` | Semantic version, e.g. `1.2.0`. **Raise it with every release**, so games can tell they're out of date. |
| `minAppVersion` | Optional. The lowest NordvikManager version the addon works on, e.g. `0.0.5`. Set it when you use a step, argument or Card API member that's new in that version. An older server refuses to install or update the addon and says which version it needs (servers before 0.0.5 ignore this field). |
| `network` | Where the addon's code connects outside NordvikManager: `{}` for nowhere; `"hosts": ["https://api.example.com"]` for fixed origins (scheme, host and port, no path or wildcard); `"userHosts": "Your Trilium server's address"` when it also connects to an address the user enters. The GM sees it before installing. Cards may then reach only listed hosts the GM allows, and Send Request / Download Resource only listed hosts (any public host with `userHosts`). The release workflow refuses a release without it, or with an action whose literal address isn't listed. Leave it out and the addon keeps the old rules but shows as "Doesn't say what it connects to". |
| `dependencies` | Optional: `[{ "key": "dnd5e", "version": "0.0.4" }]`. Addons from the registry, or `basics`, which ships with every server; they're installed first, and their install actions run before yours. `version` is the lowest version that works (`0.0.5` and `0.1.0` satisfy `0.0.4`); leave it out for any version. An older installed copy is updated, and if the registry's newest release is still too old the install stops before changing the game. Addons can't depend on each other in a circle, and an addon others depend on can't be uninstalled until they are. |

The `$schema` line gives you checking and completion in editors that support JSON Schema. Templates and
views use `schemas/card.json`, actions `schemas/action.json` and token files `schemas/token.json`, from the
same place.

:::tip[Start from the template]
The [starter template](https://github.com/haffff/NordvikManager-Addons/tree/main/template) has this layout,
a working card and action, the pack script and the release workflow. Copy the folder, change `key` and
`name` in `info.json`, and rename `myaddon` in the files.
:::

## Packing

Put the built scripts into `Resources/` and zip the folder. The Fifth Edition addon's `pnpm run pack` does it
in three steps:

1. Copies `addon_files/` to `packed/`.
2. Runs `pnpm install` and `pnpm run build` in each card's project, then copies its
   `dist/assets/*.js` (and `*.css`, if there is one) to `packed/Resources/<card project>.js`.
3. Zips `packed/` into `packed.zip`.

Templates refer to those files as `<key>_<card project>.js`, for example `dnd5e_dnd5e-nordvikcard.js`.

To try it, install `packed.zip` in *Addons → Addons*, on the **Install** tab. If the game already has
the addon, the file replaces it, whatever its version, like an update. Before 0.0.5 an installed addon was
kept, so it had to be uninstalled first (**Installed** tab).

:::warning[Don't commit build output]
`packed/`, `packed.zip` and each card's `dist/` are build output. Keep them out of git.
:::

## Releasing

Addon repositories release with a shared GitHub workflow. Add `.github/workflows/release.yml`:

```yaml
name: Release

on:
  workflow_dispatch:

jobs:
  release:
    uses: haffff/NordvikManager-Addons/.github/workflows/release-addon.yml@main
    permissions:
      contents: write
    with:
      pack-command: pnpm run pack
      zip-path: packed.zip
      asset-name: myaddon_{version}.zip
      tag: '{version}'
```

Then, for every release:

1. Raise `version` in `addon_files/info.json` and merge it.
2. Run **Actions → Release → Run workflow**.

The workflow reads the key and version from `info.json`, refuses a version that's already released,
packs the addon, checks that the zip's `info.json` matches, and publishes a GitHub Release with the zip.

## Getting into the registry

The registry is [NordvikManager-Addons](https://github.com/haffff/NordvikManager-Addons): `addons.json`
lists every addon GMs can install from the app.

- **First release:** open a pull request that adds your addon's entry (key, name, categories, version,
  author, `repositoryUrl`, `releaseUrl` and, if you like, `readme`).
- **Later releases:** nothing to do. A daily job finds new releases and updates the entries.

Listed addons show on the public [addons page](/addons) and in every game's **Addons → Browse**.

`releaseUrl` must be the release asset, `https://github.com/<you>/<repo>/releases/download/<tag>/<file>.zip`.
GitHub's "Source code" zip doesn't work: it contains the whole repository, not the packed addon. The
registry's checks refuse it.

### A readme

`readme` is optional: a markdown file shown with your addon on the [addons page](/addons) and in the
game's Browse and Installed tabs. The short `description` stays the one line in lists; the readme is the
long version: what it adds, how to use it, screenshots.

- Give its raw URL on `raw.githubusercontent.com`, pinned to the release's tag, so it describes the version
  people install: `https://raw.githubusercontent.com/<you>/<repo>/<tag>/README.md`.
- When the daily job moves your entry to a new release, it moves a readme on the old tag to the new tag.
- Relative links and images in it work as on GitHub: they're read from the readme's folder at that tag.
- Raw HTML in it is shown as text, and it can be at most 512 KB.
