---
kind: upgrade-guide
description: "知识库条目改为引用分类记录，存储数据迁移到域版本 2，Remote 快照新增必填字段。"
---

# 知识库条目改为引用分类记录

[English](guide.md) | 中文

## 变更

`KnowledgeBaseEntry.category` 原本是六个字符串组成的封闭枚举，快照不带分类清单，分类也无法合并或重命名。现在条目引用一条分类记录，那六个旧字符串不再代表全集。

条目上的 `category` 是不透明的分类 id，条目与搜索命中另外返回用于展示的 `categoryName`。`KnowledgeBaseCreateRequest.category` 接收不超过 40 字符的展示名：空值落到 `other`，归一化后与既有记录同名的写入复用该记录，不再新建第二个分类。`list()` 新增 `categories`，每项为 `{ id, name, entryCount }`，按条目数、种子顺序、名称依次排序。新增两个 Remote 方法 `mergeCategory(from, to)` 与 `renameCategory(id, name)`，分别把条目并入另一分类、重命名一个分类；两者都拒绝未知 id 与重名。

存储数据从 `knowledge_base` 域版本 1 迁到版本 2，布局从 `single` 改为 `per-record`。JSON 存储首次读取版本 1 单元时保留六个旧枚举字符串为稳定分类 id，并为条目中其余去重后的 `category` 值各播种一条记录。SQLite provider 没有兼容版本路径，版本 1 的 `knowledge_base` 单元打开时直接报错，不会升级。

## 迁移

1. 升级前备份存储。Harness 主目录下的 JSON 存储无需手工处理，首次读取会重写条目并写入分类记录。
2. 若知识库存放在 SQLite，先把条目导出。版本 2 打不开版本 1 的 SQLite 单元；拿到所需数据后再删除该 `knowledge_base` 单元，并重新录入条目。
3. 更新按 `category` 分支的 Remote 与 SDK 消费方：展示文本改取 `categoryName`，`category` 只作为 id 与 `categories[].id` 比较；凡声明快照类型处补上必填的 `categories` 字段。
4. 继续写入 `category: 'project'` 等旧枚举字符串的自定义集成无需改动。六个种子 id 就是这些字符串，写入仍落在同一分类。
5. 确认 `list()` 返回六个种子分类且 `entryCount` 符合预期，并且每条条目都带 `categoryName`。
