---
kind: upgrade-guide
description: "An `llm-pi-ai` route that omits `defaultInput` now grants image input to every model its catalog does not describe, so a text-only gateway starts receiving image requests."
---

# Route `defaultInput` now defaults to `text` and `image`

English | [中文](guide.zh.md)

## Change

`llm-pi-ai` resolves a model's accepted input modalities in order: the model's own `input`, then the installed catalog entry, then the route's `defaultInput`. The last term used to default to `[text]`, so a route declaring neither `input` nor `defaultInput` counted as text-only. It now defaults to `[text, image]`.

This affects anyone whose endpoint serves text only while its models carry no explicit `input`. Those models now report image capability, the composer accepts attachments for them, and the request carries image content parts, which a text-only gateway rejects.

`defaultInput` remains a fallback, never an override. A catalog entry keeps the capability it states, so a route default can neither grant nor remove image support for a model the installed catalog describes. `defaultInput` must keep at least one modality.

The custom-provider editor seeds its **Input** choices from the route's configured `defaultInput` instead of a fixed list, so a new model shows the value its route will actually apply. When the route's configuration declares no such value, the editor falls back to `text` and `image`.

## Migration

1. For a route that serves text only, set the fallback once in `cordis.patch.yml`:

```yaml
- id: llm-pi-ai
  config:
    providers:
      text-gateway:
        defaultInput: [text]
```

2. When only some of its models are text-only, keep the route default and narrow those models with their own `input: [text]`. A built-in provider with no explicit `models` list takes that field under `modelOverrides`, keyed by model id.
3. Through the settings page instead, open **Settings → Models**, choose the provider, and clear **Image** in that model's options; it writes the same `input`.
4. Confirm in a new session. An attachment already recorded in the session log is re-sent on every turn until the conversation moves past it, so the old session keeps failing after the fix. In the new session the composer rejects an attachment for that model and the gateway accepts the request.
