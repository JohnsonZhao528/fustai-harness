---
kind: upgrade-guide
description: "Bundled product plugins can no longer be uninstalled from the plugin manager page; disabling is the supported control."
---

# Product plugins disable but never uninstall

English | [中文](guide.zh.md)

## Change

The plugin manager reports bundled product plugins (`ds-harness-remote` today) with `removable: false`. Their cards appear in the built-in plugin settings section with a Beta badge, and the uninstall action is absent; the enable/disable switch keeps working. Profiles started from the CLI are not covered: `dsh plugin` forwards to pnpm, so a command-line `remove` still drops the bundle.

## Migration

1. Replace any uninstall step in your procedure with the disable switch; the bundle stays in the profile manifest and re-enables with one toggle.
2. Confirm the card shows no uninstall entry and that disabling stops the plugin after the next host restart.
