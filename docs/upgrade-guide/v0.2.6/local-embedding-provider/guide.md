---
kind: upgrade-guide
description: "v0.2.6 publishes @deepseek-ai/dsh-embedding and @deepseek-ai/dsh-embedding-onnx, which expose ctx.embedding through the Web bundle and any host that mounts the provider."
---

# Local text embedding becomes an opt-in provider

English | [中文](guide.zh.md)

## Change

v0.2.6 adds two storage packages. `@deepseek-ai/dsh-embedding` declares the text embedding contract behind `ctx.embedding`: pinned `EmbeddingModel` identity, `EmbeddingRequest` and `EmbeddingResult` batches, the `EmbeddingAvailability` states `ready`, `absent`, `pending`, and `failed`, and `cosineSimilarity`. `@deepseek-ai/dsh-embedding-onnx` supplies that service from the `Xenova/bge-small-zh-v1.5` quantized ONNX weights running on the Host CPU.

The Web bundle mounts the provider, so `ctx.embedding` is available under the Web and Desktop profiles without host setup. Other profiles stay opt-in, reaching it only through a bundle patch or `cordis.yml` overlay, as with the experimental speech providers. Existing settings keys and stored data are unchanged.

## Migration

1. Add the plugin to a bundle patch or `cordis.yml` overlay with an absolute data root:

   ```yaml
   plugins:
     '@deepseek-ai/dsh-embedding-onnx':
       dataRoot: D:/harness/embedding
   ```

   A relative `dataRoot` fails at activation, as does an unparseable `modelOrigin`.
2. Leave `quantized` at its default `true`. Setting it to `false` reports `failed` with reason `unsupported`, because this release pins only `onnx/model_quantized.onnx`.
3. Set `modelOrigins` when the host cannot reach `https://hf-mirror.com` or `https://huggingface.co`, or `modelOrigin` to fix one source and skip mirror probing. Lower `maxBatchSize` and `maxInputChars` to match how a consumer chunks a corpus.
4. Confirm the mount by reading readiness: `ctx.embedding.status()` reports `pending` with step `downloading` or `loading` while activation prepares in the background, then `ready` with `dimensions: 512`. Verified files land under `<dataRoot>/models/Xenova/bge-small-zh-v1.5/`, and a later session reuses them without re-probing or re-downloading.
