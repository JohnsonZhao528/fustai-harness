---
description: "Text embedding Service Definition (ctx.embedding) for consumers that need vectors and providers that supply them."
kind: "package-reference"
---

# @deepseek-ai/dsh-embedding

English | [中文](README.zh.md)

## Summary

Use this package to reach a text embedding provider through `ctx.embedding`. It declares the contract only: pinned model identity, one batch request and result, four readiness states, and `cosineSimilarity`. It downloads nothing, loads no weights, and runs no inference, so consumers compile without pulling a runtime into the host. Mount a provider such as `@deepseek-ai/dsh-embedding-onnx` to obtain vectors.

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

Consumers read `ctx.embedding.model` once to learn which model produced the vectors they store, then call `status()` before scheduling work: `ready` serves now, `pending` names the preparation step in progress, `absent` means no preparation has started and something must trigger it, and `failed` carries a machine-readable reason. `embed({ texts, signal })` returns `vectors` in the same order and length as `texts`, together with the model name and the shared `dimensions`. Compare stored vectors with `cosineSimilarity(a, b)`, which returns a value in `[-1, 1]` and `0` when either vector has zero magnitude.

Providers implement `EmbeddingService` and supply it as an effect: `ctx.effect(() => ctx.provide('embedding', service))`. A provider declares its model identity up front, even before weights exist on disk, so a consumer can reconcile previously stored vectors with the weights that would produce them again. The service definition keeps `EmbeddingModel.revision`, `dimensions`, `license`, and `quantized` required: a stored vector is only interpretable together with all four. It also declares `maxInputChars`, the longest single text `embed` accepts, so a consumer embedding stored documents cuts its text instead of failing a whole batch.

```text
const availability = ctx.embedding.status()
if (availability.state === 'ready') {
  const { vectors } = await ctx.embedding.embed({ texts: query })
}
```

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

The package contains two source modules and no runtime dependencies beyond type imports. `types.ts` holds the plain data: `EmbeddingModel`, `EmbeddingVector`, `EmbeddingRequest`, `EmbeddingResult`, and the `EmbeddingAvailability` union discriminated on `state`. `index.ts` augments Cordis `Context` with `embedding` through declaration merging, declares `EmbeddingService`, and exports the one function it owns, `cosineSimilarity`.

`EmbeddingVector` is a `readonly number[]` rather than a fixed-length tuple because dimensionality is a runtime fact about the mounted model, not a type parameter; `EmbeddingResult.dimensions` records it alongside the vectors. `cosineSimilarity` requires equal lengths and throws otherwise, since averaging across mismatched lengths would silently produce a meaningless score. It returns `0` for a zero-magnitude vector instead of `NaN`, so an embedding of empty input ranks last rather than corrupting a sort.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [ONNX embedding provider](../embedding-onnx/README.md) — the reference provider, its verified asset lock, and its configuration.
- [Storage package map](../README.md) — where this package sits in the group and which packages are host-side.

-----

<a id="model-experience"></a>
## Model Experience

### Embedding vectors

#### What the model sees

Nothing of its own. The package registers no tools, injects no prompts, and appends no session events; vectors returned by `ctx.embedding.embed` reach a model only when a consumer renders retrieved content, and that consumer owns the rendered text and its logging.

#### Token effect

Zero: no text from this package enters any model request. Retrieval consumers account for the tokens they add themselves.

#### KV Cache effect

Independent: `ctx.embedding.embed` runs on the Host and never touches a request prefix, so provider preparation and inference cannot invalidate provider cache reuse.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when this contract is insufficient on its own. They are current package constraints, not a task backlog.

- **No capability negotiation** — a consumer cannot request a dimensionality or a model other than the mounted provider's `ctx.embedding.model`; supporting several providers in one composition needs a registry seam first.
- **No batching or caching policy** — the contract leaves batch size, retries, and vector caching to the provider and consumer, so a large corpus needs the caller to chunk requests against the provider's own limits.
- **No persistence format** — stored vectors have no schema of their own; the consuming package owns their durability, versioning, and the model identity it must store beside them.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
