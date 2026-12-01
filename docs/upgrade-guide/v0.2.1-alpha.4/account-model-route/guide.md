---
kind: upgrade-guide
description: "Desktop profiles no longer seed preset providers, and signing in rewrites the llm-pi-ai route list from the account endpoint."
---

# The account endpoint owns the model route

English | [中文](guide.zh.md)

## Change

A profile created for a new Desktop install, and any profile recreated after the disable-all-plugins reset, starts with an empty `llm-pi-ai` provider list; release updates no longer append the seven vendor presets. When `deepseek-account` runs with `modelRoute`, each successful sign-in, shared-key alignment, or local-key upload writes the models listed by the account's inference endpoint into that list as the `account` route, or refreshes the route already serving the same endpoint. `agent-default-model` moves to the first listed model only when the previous selection names a provider or model the account does not serve, so a still-mounted choice survives. Existing profiles keep their provider entries, and signing in adds or refreshes the account route beside them, so the Models page shows the account models as soon as the sign-in completes.

## Migration

1. Keep any provider entries you added yourself in `$DSH_HOME/profiles/<profile>/cordis.patch.yml`; existing profiles need no edit.
2. Sign in, or restart while signed in, and open the Models page. The `account` route lists the endpoint's models, and the default model uses one of them unless you already selected another mounted provider.
3. To keep model routes fully user-owned, set `modelRoute: null` on the `deepseek-account` entry and configure `llm-pi-ai` providers by hand.