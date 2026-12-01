---
description: "ONNX 文本向量化提供者（ctx.embedding），面向需要配置本地模型缓存、镜像选择与请求上限的宿主。"
kind: "package-reference"
---

# @deepseek-ai/dsh-embedding-onnx

[English](README.md) | 中文

## 概述

本插件用固定的 `Xenova/bge-small-zh-v1.5` 权重提供 `ctx.embedding`，经 `@huggingface/transformers` 与 `onnxruntime-node` 在宿主 CPU 上运行。激活时先检查平台与缓存，随后在后台把权重准备到显式的 `dataRoot`：每个文件在发布前先通过固定大小与 SHA-256 校验；缺文件、损坏、离线或平台不支持等情况一律通过就绪状态报告，不会拖垮宿主。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

挂载本插件时必须给出绝对 `dataRoot`，相对路径会在激活时失败。文件按仓库原始布局缓存在 `<dataRoot>/models/<repo>` 下，绝不随包发布，并跨会话与重启复用。`quantized` 默认为 `true`，选用已固定的 `onnx/model_quantized.onnx`；设为 `false` 即请求全精度权重，而本版本没有固定其摘要，因此提供者报告 `failed`，而不是下载未校验的字节。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `dataRoot` | 必填 | 在 `models/` 下保存已校验模型文件的绝对目录。 |
| `modelOrigins` | `['https://hf-mirror.com', 'https://huggingface.co']` | 每个缺失资源都会比较的 Hugging Face 兼容源，最先响应者被优先选用。 |
| `modelOrigin` | 未设置 | 单一显式源；跳过探测与公共回退。 |
| `modelProbeTimeoutMs` | `3000` | 并发 HEAD 探测选择下载源的截止时间。 |
| `quantized` | `true` | 使用本版本已固定的量化权重。 |
| `requestTimeoutMs` | `60000` | 模型已加载后单次向量化调用的截止时间。 |
| `prepareTimeoutMs` | `600000` | 后台预热期间下载并校验全部文件的截止时间。 |
| `maxBatchSize` | `32` | 一次请求接受的最大文本条数。 |
| `maxInputChars` | `2000` | 单个输入文本的最大 UTF-16 长度。 |

每个缺失资源在下载前，插件会经宿主的 fetch 对所有已配置源并发发出针对固定路径的 HEAD 请求，并优先使用第一个 2xx 响应；其余源仍可作为下载回退。若全部探测失败，下载按配置顺序进行。返回 HTTP 错误、摘要不符或网络失败的源永远不会被接受为字节来源：半成品文件被丢弃，随后尝试下一个源。缓存与探测的截止时间约束的是整个准备过程，而不仅仅是首字节。

就绪状态可以在无副作用的前提下观察。平台不受支持时，`status()` 返回 `failed`，原因为 `onnxruntime-node publishes no binary for <platform>-<arch>`，该判断来自一份签入的平台清单，在任何模型加载之前完成。永远无法提供服务的提供者会报告 `failed`，并且不会开始准备。其余情况下激活时后台准备已经开始，因此 `status()` 返回 `pending`，步骤为 `downloading` 或 `loading`；权重加载完成后返回 `ready`；准备失败后返回 `failed` 并带上下载原因（`http`、`integrity`、`timeout`、`network`、`storage`、`unsupported` 或 `unknown`）。准备失败只会记录一次告警，宿主继续运行；下一次 `embed` 会重试，并复用已校验的文件而不再重新探测。卸载时会取消进行中的下载或加载，且不会记为失败。超过 `maxBatchSize` 的批次或超过 `maxInputChars` 的输入会在向量化之前被拒绝。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>维护者细节——点击展开</summary>

`runtime/assets.json` 就是签入的资产锁：仓库、revision、许可证、维度，以及每个必需文件的固定 `path`、`bytes` 与 `sha256`。fp32 的 `onnx/model.onnx` 有意不在锁内，因为没有可供校验的摘要；因此 `quantized: false` 时 `requiredFiles` 返回空集合，`prepareRuntime` 把它转成 `unsupported` 失败。

`src/runtime.ts` 负责校验与下载：只比大小的同步 `cacheComplete` 用于状态读取，流式 `verifyRuntime` 用于摘要校验，`downloadFile` 以 `wx` 与 `0600` 写入 `.<uuid>.part`，边写边哈希，超出固定字节数即拒绝，并用 `rename` 发布。`src/model-sources.ts` 依据 HEAD 探测排列候选 URL。`src/model.ts` 在 `env.allowRemoteModels = false` 下加载已校验缓存，并以 CLS 池化与归一化编码；`src/index.ts` 组装服务，用单飞（single-flight）让并发请求共享同一次下载，并通过 `ctx.effect` 提供 `ctx.embedding`。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [向量化服务定义](../embedding/README.zh.md)——本插件所满足的约定与它报告的就绪状态。
- [存储包映射](../README.zh.md)——本提供者在分组中的位置。

-----

<a id="model-experience"></a>
## 模型体验

### 本地向量推理

#### 模型看到什么

没有内容。本插件不注册工具、不注入提示词、不追加会话事件；它在宿主上响应 `ctx.embedding` 调用，检索到的文本只经由渲染它的消费方进入模型。

#### Token 影响

为零：本包没有任何文本进入模型请求，其下载与推理都是宿主侧工作。

#### KV Cache 影响

无影响：准备与推理从不触碰请求前缀，因此首次冷调用不会使模型服务的缓存复用失效。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

以下限制说明本提供者不适合的场景或需要额外运维注意之处。它们是当前的包约束，不是任务清单。

- **仅支持量化权重**——本版本固定 `onnx/model_quantized.onnx`（约 24 MB）及其附属文件；在 fp32 摘要被固定并审阅之前，`quantized: false` 会以原因 `unsupported` 失败。
- **面向中文的模型**——`bge-small-zh-v1.5` 针对中文与中英混排的短文本做了排序优化，其他语言与长文档需要在同一约定下另行固定模型。
- **ONNX Runtime 载荷仅在构建时裁剪**——`onnxruntime-node` 会安装所有受支持平台的二进制（解包约 287 MB），`@huggingface/transformers` 还会带入本纯文本提供者从不调用的图像预处理依赖 `sharp`。本包的构建步骤会删除 `onnxruntime-node/bin/<api>/<platform>/<arch>` 下除 Desktop 发布平台 `darwin-arm64` 与 `win32-x64` 之外的每个目录（可用 `DSH_EMBEDDING_ONNX_RUNTIME_PLATFORMS` 覆盖该集合）；`darwin-x64` 不在其中，因为 `onnxruntime-node` 不发布 darwin-x64 二进制，Intel macOS 因此仍走关键词与别名路径。普通的 npm 安装不会运行该构建，仍会携带全部平台。
- **仅 CPU 推理**——未配置 CUDA 或 DirectML 执行提供者，且一个进程在释放前只把一份模型载入内存。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

默认 Web bundle（以及内嵌它的 Desktop 构建）会以 harness home 下的 `dataRoot` 挂载本插件，因此知识库无需额外配置即可获得语义召回。该 bundle 之外的宿主仍只能通过显式提供 `dataRoot` 的 bundle patch 访问本提供者。

</details>
