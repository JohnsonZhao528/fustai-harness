# Agent Note: Separate the Desktop version from its bundled dsh and restage plugins by content

Status: implemented

English | [中文](2026-12-04-desktop-version-and-bundled-plugin-staging.zh.md)

## Problem

Each Desktop packaging run needs a version string no published installer has used: the update feed treats a version as available or consumed, and a published object is never replaced. The packaging gate additionally required the Desktop manifest version to equal the root `@deepseek-ai/dsh` version, so re-cutting an installer after a rebuilt bundled plugin forced edits to the dsh and Desktop Host manifests whose content had not changed.

The shipped mobile gateway bundle needs a second mechanism. The Host resolves bundle entries with Node's module lookup from the profile directory, so a package that exists only inside `app.asar` never mounts. Profile preparation copied the bundle into the profile's `node_modules` and refreshed that copy only when the copied `package.json` reported a different `version`. Rebuilding the bundle's code without editing its `version` left every existing profile running the previous bytes, and pnpm prunes a `node_modules` entry that the profile manifest does not declare, so the copy could also disappear during an unrelated plugin install.

## Decision

[Release metadata](../../../../apps/desktop/src/release.ts) carries two independent versions: `version` names the Electron shell, the installer, and the update feed entry, and `dshVersion` names the bundled dsh runtime that plugin compatibility and the core package set are checked against. [Release preparation](../../../../apps/desktop/scripts/prepare-dsh.ts) reads `version` from `apps/desktop/package.json` and `dshVersion` from the root manifest, and requires no equality between them. The runtime descriptor records both. `verifyDesktopRuntime` checks the descriptor's `version` against the Desktop version being qualified and the shared `@deepseek-ai/dsh` and Desktop Host entries against `dshVersion`. The mandatory-update policy report carries `dshVersion` as `bundledDshVersion`. One Desktop release still carries exactly one bundled dsh runtime, and neither build nor launch selects a different one.

[Profile preparation](../../../../apps/desktop/src/project-manager.ts) stages each shipped bundle into the profile's `vendor/` directory, which pnpm does not prune, links that directory into `node_modules`, and writes a `link:./vendor/<name>` dependency for each staged bundle the profile manifest does not already declare. Windows uses a junction and other platforms a directory symlink.

Re-staging keys on content rather than on an in-bundle version. The fingerprint is a SHA-256 over the descriptor's recorded `path`, `sha256`, and executable flag for every file under `node_modules/<name>/`, stored per bundle in `vendor/stage-record.json`. A different fingerprint, a missing staged manifest, or a `node_modules` entry that does not resolve to the staging directory re-stages that bundle. When the inventory has no rows for the bundle, the shipped `package.json` version becomes the fingerprint; when that version is also unreadable, preparation compares the staged and shipped versions directly and records no fingerprint.

The loader reads `dsh-plugin.json` while staging reads `package.json`. [Release validation](../../../../apps/desktop/src/runtime-tree.ts) therefore rejects a vendored bundle whose manifests are missing, unparseable, BOM-prefixed, or disagreeing on the version. Profile preparation tolerates a UTF-8 BOM while reading, because `readFileSync` retains it as U+FEFF, `JSON.parse` rejects it, and an unvalidated BOM would stop the Desktop from starting instead of failing the release that introduced it.

The [packaging decision](2026-08-25-electron-desktop-packaging-and-updates.md) owns release identity, signing, process ownership, and the update flow; its requirement that the Desktop and dsh versions be equal is superseded here. The [bundled-runtime decision](2026-09-08-desktop-bundled-runtime-and-external-plugins.md) owns core resource storage and external plugin dependencies; plugins installed from npm keep their own version-driven installation and are never staged here.

## Alternatives considered

- **Bump the bundled plugin version on every rebuild.** One comparison survives, but the version becomes a build counter, each release edits a vendored package, and a forgotten bump silently leaves every profile stale.
- **Hash the staged files at launch.** Reading every staged file on each launch costs I/O proportional to the bundle and repeats work the release builder already recorded. The descriptor inventory holds the per-file digests, so the fingerprint digests recorded values.
- **Copy the bundle straight into `node_modules`.** pnpm removes an entry its manifest does not declare, so an unrelated plugin install deletes the shipped bundle and leaves a selected bundle whose package is unreadable.
- **Run a package install during profile preparation.** Package-manager startup and network resolution on first launch contradict the offline startup requirement the [bundled-runtime decision](2026-09-08-desktop-bundled-runtime-and-external-plugins.md) records, and the bundled pnpm is not available at that point in every path.
- **Keep the Desktop and dsh versions equal.** This was the shipped rule. It qualified one combination per number at the cost of editing unrelated manifests for every installer re-cut, and it read a build sequence as a compatibility promise. Recording `dshVersion` separately keeps the compatibility claim explicit and the build sequence free.

## Consequences

An installer can be re-cut repeatedly without touching the dsh or Desktop Host manifests, and republishing a bundled plugin refreshes every profile within one release. The version number no longer signals that shipped plugin code changed, so the descriptor inventory and the stage record carry that signal.

Profiles created by an earlier release hold no stage record, so their first launch re-stages each shipped bundle and gains a `link:` dependency; the write is bounded to the staging directories and repeats harmlessly. Because a fingerprint digests content, two releases with identical bundle bytes skip re-staging even when their versions differ.

Bundled plugin code now reaches users without any version edit, so qualifying that code belongs to the plugin's own tests and the packaged runtime smoke instead of to a version bump.
