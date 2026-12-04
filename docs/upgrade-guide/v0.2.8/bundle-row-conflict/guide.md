---
kind: upgrade-guide
description: "Installing or enabling a bundle whose patch reuses a preset row another selected bundle inserts is now refused with `row-conflict` instead of silently taking the row."
---

# Reused preset rows are refused with `row-conflict`

English | [中文](guide.zh.md)

## Change

A bundle declares preset rows in the patch files named by `dsh.bundle` in its `package.json`. The Cordis Loader keeps one entry per row id, so two selected bundles that declare the same id with the same module cannot both own it: the bundle declared later took the row. Installing or enabling that bundle used to succeed silently. The displaced bundle then failed to uninstall with `bundle-in-use`, and its mode appeared in the built-in group instead of the custom one.

Installing and enabling through the plugin manager now compare each inserted row against every other selected bundle and refuse a reuse:

- `installBundle` lets pnpm fetch the package, refuses it, restores `package.json` and `pnpm-lock.yaml`, and leaves the bundle unselected and uninstalled.
- `setBundleEnabled(name, true)` refuses before the profile manifest is saved, so the selection keeps its previous value.

`dsh plugin --profile <name> add <package>` forwards its arguments to pnpm and applies the same comparison as it selects what pnpm added, but it warns instead of refusing: the conflicting bundle stays installed and is left unselected, and stderr names the reused row. Only the plugin manager page answers `row-conflict`.

The refusal carries `code: 'row-conflict'` and a diagnostic naming each reused row and the bundle that already inserts it, for example `bundle '@local/other-mode' already inserts row 'coding'`. The plugin manager page shows the localized sentence with that detail. Rows that the profile's own `cordis.patch.yml` overrides are not compared, because that layer is the person's own edit.

Nothing is rewritten retrospectively: a conflicting bundle that is already installed and selected stays as it is, so affected people see the change only when they install or enable it again.

## Migration

1. Read the diagnostic and identify the pair: the bundle you are installing or enabling, the named row id, and the other selected bundle that already inserts it. Any reused id is refused; the built-in ids `standard`, `ptc`, `minimal`, `cordis`, `coding`, and `computer` are the usual case.
2. Let one bundle own the row. If the other bundle is unwanted, uninstall it from the plugin manager page, or run `dsh plugin --profile <name> remove <package>`; then install or enable the bundle you want.
3. If both bundles are wanted, rename the row in the bundle you control: change the entry `id` in the patch file its `dsh.bundle` list names so it no longer collides, then install or enable that bundle again.
4. Confirm the install or enable reports no error, `dsh plugin --profile <name> why <package>` resolves the package, and the Agent presets page lists the mode under the custom group with its uninstall action available.
