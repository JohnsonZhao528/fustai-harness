---
description: "ONNX text embedding provider (ctx.embedding) for hosts that configure a local model cache, mirror selection, and request limits."
kind: "package-reference"
---

# @deepseek-ai/dsh-embedding-onnx

English | [中文](README.zh.md)

## Summary

This plugin provides `ctx.embedding` with the pinned `Xenova/bge-small-zh-v1.5` weights running on the Host CPU through `@huggingface/transformers` and `onnxruntime-node`. Activation inspects the platform and cache, then prepares weights in the background into an explicit `dataRoot`: each file is verified against its pinned size and SHA-256 before publication, and every missing, corrupt, offline, or unsupported case reports readiness instead of failing the host.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the plugin with an absolute `dataRoot`; a relative path fails at activation. Files are cached under `<dataRoot>/models/<repo>` in repository layout, are never bundled, and are reused across sessions and restarts. `quantized` defaults to `true` and selects the pinned `onnx/model_quantized.onnx`; `false` requests the full-precision weights, which this release does not pin, so the provider reports `failed` instead of downloading unverified bytes.

| Field | Default | Meaning |
|---|---|---|
| `dataRoot` | required | Absolute directory that holds verified model files under `models/`. |
| `modelOrigins` | `['https://hf-mirror.com', 'https://huggingface.co']` | Hugging Face-compatible origins compared for each missing asset; the first responder is preferred. |
| `modelOrigin` | unset | Single explicit origin; skips probing and public fallback. |
| `modelProbeTimeoutMs` | `3000` | Deadline for the concurrent HEAD probes that choose a source. |
| `quantized` | `true` | Serve the release-pinned quantized weights. |
| `requestTimeoutMs` | `60000` | Deadline for one embedding call once the model is loaded. |
| `prepareTimeoutMs` | `600000` | Deadline for downloading and verifying files during background preparation. |
| `maxBatchSize` | `32` | Maximum texts accepted in one request. |
| `maxInputChars` | `2000` | Maximum UTF-16 length of one input text. |

Before each missing asset is downloaded, the plugin sends concurrent HEAD requests for the pinned path on every configured origin through the Host's fetch and prefers the first 2xx response; the others stay available as download fallbacks. When every probe fails, downloads use the configured order. An origin that returns an HTTP error, a mismatched digest, or a network failure never supplies accepted bytes: the partial file is discarded and the next source is tried. Cache and probe deadlines bound the whole preparation, not the first byte.

Readiness is observable without side effects. `status()` returns `failed` with the reason `onnxruntime-node publishes no binary for <platform>-<arch>` on an unsupported platform, which is decided from a checked-in platform list before any model load. A provider that can never serve reports `failed` and never starts preparation. Otherwise activation has already begun preparing, so `status()` returns `pending` with step `downloading` or `loading`, then `ready` once weights are loaded, then `failed` with the download reason (`http`, `integrity`, `timeout`, `network`, `storage`, `unsupported`, or `unknown`) after a preparation failure. A failed preparation is logged once and leaves the host running; the next `embed` retries, reusing already verified files without re-probing them. Teardown cancels an in-flight download or load without reporting a failure. Requests over `maxBatchSize` or with an input over `maxInputChars` are rejected before embedding.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

`runtime/assets.json` is the checked-in lock: repository, revision, license, dimensionality, and the pinned `path`, `bytes`, and `sha256` of every required file. The fp32 `onnx/model.onnx` is deliberately absent because no digest is pinned for it, and `requiredFiles` therefore yields an empty set for `quantized: false`, which `prepareRuntime` turns into an `unsupported` failure.

`src/runtime.ts` owns verification and download: size-only `cacheComplete` for synchronous status, streaming `verifyRuntime` for hash checks, and `downloadFile`, which writes to a `.<uuid>.part` file with `wx` and mode `0600`, hashes the stream while writing, refuses more bytes than pinned, and publishes with `rename`. `src/model-sources.ts` orders candidate URLs by HEAD probe. `src/model.ts` loads the verified cache with `env.allowRemoteModels = false` and encodes with CLS pooling and normalization, and `src/index.ts` wires the service, single-flights preparation so concurrent requests share one download, and provides `ctx.embedding` through `ctx.effect`.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Embedding service definition](../embedding/README.md) — the contract this plugin satisfies and the readiness states it reports.
- [Storage package map](../README.md) — where this provider sits in the group.

-----

<a id="model-experience"></a>
## Model Experience

### Local embedding inference

#### What the model sees

Nothing. The plugin registers no tools, injects no prompts, and appends no session events; it answers `ctx.embedding` calls on the Host, and retrieved text reaches a model only through the consumer that renders it.

#### Token effect

Zero: no text from this package enters any model request. Its downloads and inference are host-side work.

#### KV Cache effect

Independent: preparation and inference never touch a request prefix, so a cold first call cannot invalidate provider cache reuse.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when this provider is a poor fit or needs operational care. They are current package constraints, not a task backlog.

- **Quantized weights only** — the release pins `onnx/model_quantized.onnx` (about 24 MB) and its auxiliary files; `quantized: false` fails with reason `unsupported` until the fp32 digests are pinned and reviewed.
- **Chinese-tuned model** — `bge-small-zh-v1.5` is ranked for Chinese and short mixed English input; other languages and long documents need a separately pinned model behind the same contract.
- **ONNX Runtime payload is pruned only at build time** — `onnxruntime-node` installs binaries for all supported platforms (about 287 MB unpacked) and `@huggingface/transformers` pulls `sharp` for image preprocessing this text-only provider never calls. The package's build step deletes every `onnxruntime-node/bin/<api>/<platform>/<arch>` directory except the platforms the Desktop release ships, `darwin-arm64` and `win32-x64` (`DSH_EMBEDDING_ONNX_RUNTIME_PLATFORMS` overrides that set); `darwin-x64` is absent, because `onnxruntime-node` publishes no darwin-x64 binary, so Intel macOS stays on the keyword and alias path. A plain npm install, which never runs this build, still receives every platform.
- **CPU inference only** — no CUDA or DirectML execution provider is configured, and one process loads one model into memory until disposal.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The default Web bundle, and the Desktop build that embeds it, mounts this plugin with a `dataRoot` under the harness home, so the knowledge base reaches semantic recall without extra setup. A host outside that bundle still reaches the provider only through an explicit bundle patch that supplies `dataRoot`.

</details>
