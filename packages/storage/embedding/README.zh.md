---
description: "文本向量化服务定义（ctx.embedding），供需要向量的消费方与提供向量的实现方共同依赖。"
kind: "package-reference"
---

# @deepseek-ai/dsh-embedding

[English](README.md) | 中文

## 概述

通过 `ctx.embedding` 使用文本向量化提供者。本包只声明约定：固定的模型身份、一次批量请求与结果、四种就绪状态，以及 `cosineSimilarity`。它不下载文件、不加载权重、不执行推理，因此消费方无需把运行时引入宿主即可完成编译。挂载 `@deepseek-ai/dsh-embedding-onnx` 之类的提供者才能真正取得向量。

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

消费方读取一次 `ctx.embedding.model`，即可知道自己保存的向量出自哪个模型，然后在安排工作之前调用 `status()`：`ready` 表示现在可用，`pending` 给出正在进行的准备步骤，`absent` 表示尚未开始任何准备，需要由别处触发，`failed` 携带机器可读的原因。`embed({ texts, signal })` 返回的 `vectors` 与 `texts` 顺序一致、数量一致，并附带模型名与共享的 `dimensions`。用 `cosineSimilarity(a, b)` 比较已存储的向量，其取值范围为 `[-1, 1]`，任一向量长度为零的模时返回 `0`。

提供者实现 `EmbeddingService`，并以 effect（副作用）形式提供它：`ctx.effect(() => ctx.provide('embedding', service))`。提供者必须在构造时就声明模型身份，即使权重尚未落盘，这样消费方就能把此前存储的向量与将来会产出它的权重对应起来。服务定义把 `EmbeddingModel.revision`、`dimensions`、`license` 与 `quantized` 都设为必填：只有四者齐备，已存储的向量才可解释。它还声明 `maxInputChars`，即 `embed` 接受的单段文本上限，因此嵌入已存文档的消费方会裁短文本，而不是让整个批次失败。

```text
const availability = ctx.embedding.status()
if (availability.state === 'ready') {
  const { vectors } = await ctx.embedding.embed({ texts: query })
}
```

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>维护者细节——点击展开</summary>

本包只有两个源码模块，除类型导入外没有运行时依赖。`types.ts` 承载纯数据：`EmbeddingModel`、`EmbeddingVector`、`EmbeddingRequest`、`EmbeddingResult`，以及在 `state` 上判别的 `EmbeddingAvailability` 联合。`index.ts` 通过声明合并为 Cordis 的 `Context` 增加 `embedding`，声明 `EmbeddingService`，并导出它唯一拥有的函数 `cosineSimilarity`。

`EmbeddingVector` 是 `readonly number[]` 而不是定长元组，因为维度是关于已挂载模型的运行时事实，而非类型参数；`EmbeddingResult.dimensions` 与向量一起记录该事实。`cosineSimilarity` 要求两向量等长，否则抛错，因为跨不等长求平均会静默产出无意义的分数。模为零时它返回 `0` 而不是 `NaN`，使空输入的向量排在末尾，而不会破坏排序。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [ONNX 向量化提供者](../embedding-onnx/README.zh.md)——参考实现、其已校验的资产锁与配置。
- [存储包映射](../README.zh.md)——本包在分组中的位置以及哪些包属于宿主侧。

-----

<a id="model-experience"></a>
## 模型体验

### 向量数据

#### 模型看到什么

本包自身不产出任何内容。它不注册工具、不注入提示词、不追加会话事件；只有当消费方渲染检索到的内容时，`ctx.embedding.embed` 返回的向量才会影响模型，而渲染出的文本与其日志记录归该消费方所有。

#### Token 影响

为零：本包没有任何文本进入模型请求。检索消费方自行统计自己新增的 token。

#### KV Cache 影响

无影响：`ctx.embedding.embed` 在宿主执行，从不触碰请求前缀，因此提供者的准备与推理不会使模型服务的缓存复用失效。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

以下限制说明本约定单独使用时不足的场景。它们是当前的包约束，不是任务清单。

- **不做能力协商**——消费方无法请求挂载提供者的 `ctx.embedding.model` 之外的维度或模型；同一组合内同时支持多个提供者需要先引入注册表接缝。
- **不含批处理与缓存策略**——批量大小、重试与向量缓存都交给提供者与消费方决定，因此大规模语料需要调用方按提供者自身的上限切分请求。
- **不定义持久化格式**——存储的向量没有自己的 schema；其持久化、版本管理以及必须一并存储的模型身份都由消费方负责。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

暂无。

</details>
