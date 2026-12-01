---
kind: upgrade-guide
description: "知识库搜索在宿主挂载 ctx.embedding 后把词法证据与本地向量相似度混合排序，配置新增 keywordWeight、vectorWeight 与 semanticThreshold，并新增 findDuplicates Remote 方法。"
---

# 知识库搜索获得语义召回

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-storage-knowledge-base` 现在用两路信号为 `search` 排序。`KnowledgeBaseService` 通过 `ctx.get` 读取 `ctx.embedding`，而不是写进 `inject`，因此不含该能力的 profile 照样启动。提供方报告 `state: 'ready'` 时，服务把每个条目的标题与正文合成一段文本向量化，在新增的 `embeddings` 表中为每个条目保存一行，并把 `vectorWeight` 乘以查询向量与该行的余弦加到 `keywordWeight` 乘以词法得分之上。没有词法证据的条目只有在余弦达到 `semanticThreshold` 时才被保留，因此字面匹配仍然优先于模糊的近似匹配。

三个带校验的配置字段承载这一混合：`keywordWeight`（`0`–`10`，默认 `1`）、`vectorWeight`（`0`–`10`，默认 `1`；取 `0` 时完全不请求提供方）与 `semanticThreshold`（`0`–`1`，默认 `0.7`）。只要没有挂载提供方，它们的默认值就保持原有排序。

`KnowledgeBaseSearchHit.score` 现在是这个加权混合值，不再是原始词法计数。TypeScript SDK 与 `python/` 投影同一字段，无需改动。

新增两个公开类型：`KnowledgeBaseDuplicateEntry { id, title, scope }` 与 `KnowledgeBaseDuplicateGroup { entries, similarity, generatedAt }`，由新的 `@Remote('findDuplicates')` 方法返回。它只用已经保存的行，把同 scope 内余弦达到 `semanticThreshold` 的条目分组；从不向量化、从不合并、从不删除，保留哪一份由调用方决定。

`knowledge_base` 领域保持 `version: 2` 与 `compatibleVersions: [1]`。`embeddings` 表以增量方式加入该版本，因此早于它写入的单元打开时没有行，由启动回填补齐。没有已提交代际被移动或删除，会话格式版本也不变。

向量化是尽力而为。提供方处于 `absent`、`pending` 或 `failed`，`embed` 调用被拒，回复的向量数不足，以及向量长度与模型声明的 `dimensions` 不符，都会让受影响条目没有行；搜索退回词法证据并记录一条警告。读取与写入都不会等待下载，没有可用提供方时启动直接跳过回填。

## 迁移

1. Web bundle 会挂载 `@deepseek-ai/dsh-embedding-onnx`，因此升级后 Web 与 Desktop profile 即开始混合向量排序；未挂载它的 profile 仍是词法排序。已有单元不需要数据迁移。
2. 在未挂载该提供方的 profile 上启用语义召回时，请按[挂载本地 embedding 提供方](../local-embedding-provider/guide.zh.md)操作，并确认 `status().state` 为 `ready`。
3. `knowledge_search` 会返回与查询没有共同词的条目，分数也会超出词法量级。不要把分数与固定的词法阈值比较。
4. 请在 `cordis.yml` 中调整混合比例：需要精确名称主导时提高 `keywordWeight` 或降低 `vectorWeight`，近似表述混入时提高 `semanticThreshold`，只要纯词法排序就把 `vectorWeight` 设为 `0`。
5. 如果希望提供合并入口，请为知识库页面新增 `findDuplicates` 卡片；每个分组都只是建议，因为该方法不改动任何数据。