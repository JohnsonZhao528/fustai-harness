---
kind: upgrade-guide
description: "v0.3.0 要求 EmbeddingService 提供 maxInputChars；外部提供者若遗漏该成员，知识库会把每个条目都按空字符串建立索引。"
---

# 向量化提供者需声明最大输入长度

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-embedding` 的 `EmbeddingService` 现在要求提供 `maxInputChars`，即单次 `embed` 调用接受的最长 UTF-16 文本长度。知识库读取该值，先把条目的标题与正文裁剪到该长度再向量化，因此单条超长内容不会再让整批调用失败。

遗漏该成员的提供者仍能对旧接口通过类型检查，但知识库拿到的是 `undefined`，于是把每段文本裁剪为空字符串，升级后捕获的条目将无法被语义检索命中。`@deepseek-ai/dsh-embedding-onnx` 直接上报其 `maxInputChars` 配置，无需改动。

## 迁移

1. 为每个作为 `ctx.embedding` 提供的类或对象加上 `readonly maxInputChars: number`，取值与决定 `embed` 何时拒绝超长文本的配置一致：

   ```ts
   declare const config: { maxInputChars: number }

   class Provider {
     readonly maxInputChars: number = config.maxInputChars
   }
   ```

2. 该值不得高于 `embed` 实际执行的上限。超过 `maxInputChars` 的文本仍会抛错，上报值偏大只会把被裁剪的调用变成失败的调用。
3. 挂载后确认：`ctx.embedding.maxInputChars` 为正整数，且创建一条长度超过它的条目会成功返回、文本被缩短而非被拒绝。不再匹配的已存向量会在下一次向量化时重算，无需手动重置。