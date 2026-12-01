---
description: "Host 侧技能市场：读取索引文档、校验技能包，并在技能根目录下安装、启用、禁用或移除技能。"
kind: "package-reference"
---

# @deepseek-ai/dsh-skill-market

[English](README.md) | 中文

## 概述

`skillMarket` 是「技能市场」页面背后的 Host 服务。它读取配置的索引文档，与本地安装记录合并，并承担全部文件系统改动：下载包、限制大小、校验 SHA-256、把 tar.gz 解压到暂存目录、通过 `SKILL.md` frontmatter 校验，最后用重命名换入目标目录。失败的尝试绝不会覆盖已可用的技能。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在 Host profile 中加载 `skill-market`，并通过 `indexes` 列出索引文档。索引 URL 必须是 HTTPS；纯 HTTP 只接受 `localhost`、`127.0.0.1` 与 `[::1]`，且任何 URL 都不得内嵌凭据。页面上新增的索引源进入同一份列表，因此 `cordis.yml` 中的索引源不会因页面操作丢失。

| 配置字段 | 默认值 | 含义 |
|---|---|---|
| `indexes` | `[]` | 合并为一个目录的市场索引文档。 |
| `indexCacheSeconds` | `300` | 已抓取索引的可复用时长；`refresh` 忽略该值。 |
| `fetchTimeoutMs` | `20_000` | 索引或安装包下载的单次请求超时。 |
| `maxIndexBytes` | 4 MiB | 可接受的索引文档上限。 |
| `maxPackageBytes` | 20 MiB | 可接受的技能包上限。 |
| `installRoot` | `""` | 已启用技能的目录；留空选择 `<dshHome>/skills`。 |

索引文档是带 `skills` 数组的 JSON。每一行声明 `name`、`version`、`title`、`description`、`category`（取 `writing`、`coding`、`data`、`office`、`marketing`、`design`、`research`、`life`、`other` 之一）、`license` 与 `package: { url, sha256, bytes? }`，并可附带 `tags`、`author`、`homepage` 与 `permissions: { network?, reads?, writes? }`。`title` 与 `description` 接受纯字符串或 `{ zh, en }`。名称非法、版本不是 SemVer、包地址不是 HTTPS、校验和格式错误的条目会被丢弃并在该索引源下报错，不会让整份文档失败。

目录还会以内置 `builtin:skill-market` 源提供 100 个随包技能：5 个手写条目（代码审查、会议纪要、提示词润色、数据洞察与发布说明），以及 `builtin-skills.ts` 生成的 95 个条目，覆盖写作、研发、数据、办公、营销、设计、研究与生活。它们的 `SKILL.md` 随本包发布，安装时直接写入随包目录树，不下载也不校验包地址；即使 `indexes` 为空，页面也能列出这些条目。名称相同的索引行会覆盖内置行。

页面通过 `ctx.remote.skillMarket` 调用 `snapshot`、`refresh`、`installSkill`、`removeSkill`、`setEnabled`、`addIndex`、`removeIndex`。安装写入已启用目录；禁用会把目录移到 `<dshHome>/skills-disabled`；被替换的版本会保留在 `<dshHome>/skill-backups` 下，便于回滚失败的换入。移除会删除目录与安装记录。

-----

<a id="understand-the-implementation"></a>
## 理解实现

`catalog.ts` 在下载任何字节之前拒绝不可用的条目；`download.ts` 执行超时与字节上限；`archive.ts` 只读取由普通文件与目录组成的 gzip tar，拒绝链接、绝对路径与 `..` 路径段；`installer.ts` 暂存目录树，要求 `SKILL.md` frontmatter 含非空 `name` 与 `description`，然后把暂存目录重命名到目标位置。`storage.ts` 把记录保存在 `skill_market` 领域：版本、校验和、来源 URL、安装时间、启用标记与上一版本。每个名称持有一把锁，同一名称的第二次安装在前一次未完成时返回 `busy`。

`snapshot` 按顺序合并各索引源，同一技能名保留后出现的一行；每行携带由记录与索引版本算出的 `installedVersion`、`enabled` 与 `updateAvailable`。加载失败的索引源保留上次缓存的行，并在 URL 旁报告 `error`。版本锁定只接受索引中的版本；启用一个目录已消失的安装会返回 `not-installed` 并修正记录。

-----

<a id="further-exploration"></a>
## 延伸阅读

- [ui-skill-market](../../client/ui-skill-market/README.zh.md) — 渲染该快照的技能市场页面。
- [skill](../skill/README.zh.md) 与 [skill-filesystem](../skill-filesystem/README.zh.md) — 读取已安装目录的加载器与提供方。
- [storage-domain](../../storage/storage-domain/README.zh.md) — 保存安装记录的持久领域。

-----

<a id="model-experience"></a>
## 模型体验

间接地，通过技能工具提供的已安装技能目录；本包自身不注册提示词、schema 或工具结果。

#### KV Cache 影响

无；本包既不组装也不发送提供方请求。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

- **每个名称只有一个版本** — 索引只暴露一个版本，因此没有降级路径，升级只能整体替换。
- **声明的权限仅供展示** — `permissions` 只到达页面，不会约束已安装的技能。
- **只有校验和，没有签名** — 索引源若为同一版本提供不同字节，只有同时给出错误 SHA-256 时才会被发现。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者背景 — 点击展开</summary>

Remote 方法名避开了命名空间服务成员（`install`、`remove`、`empty`、`has`），客户端挂载会把同名方法视为冲突而拒绝。

</details>