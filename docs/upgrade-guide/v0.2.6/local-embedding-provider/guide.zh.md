---
kind: upgrade-guide
description: "v0.2.6 发布 @deepseek-ai/dsh-embedding 与 @deepseek-ai/dsh-embedding-onnx，Web bundle 以及任何挂载该提供者的宿主都会暴露 ctx.embedding。"
---

# 本地文本向量化改为显式选择的提供者

[English](guide.md) | 中文

## 变更

v0.2.6 新增两个存储包。`@deepseek-ai/dsh-embedding` 声明 `ctx.embedding` 背后的文本向量化约定：固定的 `EmbeddingModel` 身份、`EmbeddingRequest` 与 `EmbeddingResult` 批量语义、`EmbeddingAvailability` 的 `ready`、`absent`、`pending`、`failed` 四种状态，以及 `cosineSimilarity`。`@deepseek-ai/dsh-embedding-onnx` 用运行在宿主 CPU 上的 `Xenova/bge-small-zh-v1.5` 量化 ONNX 权重提供该服务。

Web bundle 会挂载该提供者，因此在 Web 与 Desktop profile 下 `ctx.embedding` 无需宿主配置即可用。其他 profile 仍为显式选择，只能通过 bundle patch 或 `cordis.yml` overlay 接入，这与实验性的语音提供者一致。现有设置键与已存储的数据都不变。

## 迁移

1. 把插件加入 bundle patch 或 `cordis.yml` overlay，并给出绝对的数据根目录：

   ```yaml
   plugins:
     '@deepseek-ai/dsh-embedding-onnx':
       dataRoot: D:/harness/embedding
   ```

   相对路径的 `dataRoot` 会在激活时失败，无法解析的 `modelOrigin` 同样如此。
2. 让 `quantized` 保持默认 `true`。设为 `false` 会报告 `failed` 且原因为 `unsupported`，因为本版本只固定了 `onnx/model_quantized.onnx`。
3. 当宿主无法访问 `https://hf-mirror.com` 或 `https://huggingface.co` 时设置 `modelOrigins`；若要锁定单一来源并跳过镜像探测，则设置 `modelOrigin`。按消费方切分语料的方式调低 `maxBatchSize` 与 `maxInputChars`。
4. 读取就绪状态以确认挂载：`ctx.embedding.status()` 在激活后的后台准备期间返回步骤为 `downloading` 或 `loading` 的 `pending`，随后返回 `ready` 且 `dimensions: 512`。已校验文件落在 `<dataRoot>/models/Xenova/bge-small-zh-v1.5/` 下，后续会话直接复用，不再探测或下载。
