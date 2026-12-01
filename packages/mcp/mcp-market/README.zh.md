---
description: "Host 侧 MCP 市场：读取索引文档、记录已安装服务器，并在运行时通过 mcp-client 挂载每个已启用的服务器。"
kind: "package-reference"
---

# @deepseek-ai/dsh-mcp-market

[English](README.md) | 中文

## 概述

`mcpMarket` 是「MCP 市场」页面背后的 Host 服务。它读取配置的索引文档，为每个服务器保存一条持久安装记录，并用保存的定义在运行时挂载 `mcp-client` 来启动或停止服务器。新增服务器不会改写 `cordis.yml`。挂载失败时记录保持禁用，并保存页面展示的启动错误。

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

在 Host profile 中加载 `mcp-market`，并通过 `indexes` 列出索引文档。索引 URL 必须是 HTTPS；纯 HTTP 只接受 `localhost`、`127.0.0.1` 与 `[::1]`，且任何 URL 都不得内嵌凭据。

| 配置字段 | 默认值 | 含义 |
|---|---|---|
| `indexes` | `[]` | 合并为一个目录的 MCP 索引文档。 |
| `indexCacheSeconds` | `300` | 已抓取索引的可复用时长；`refresh` 忽略该值。 |
| `fetchTimeoutMs` | `20_000` | 索引下载的单次请求超时。 |
| `maxIndexBytes` | 4 MiB | 可接受的索引文档上限。 |

索引文档是带 `servers` 数组的 JSON。每一行声明 `id`（`A-Za-z0-9_-` 中的 1–32 个字符，同时也是模型可见工具名里使用的 MCP `serverName`）、`title`、`description` 与 `server`；可选 `category`、`tags`、`author`、`homepage` 补齐该行。`category` 取 `dev`、`browser`、`data`、`search`、`office`、`cloud`、`design`、`business`、`ai`、`security` 或 `other`；未声明时按 `other` 处理。`title` 与 `description` 接受纯字符串或 `{ zh, en }`。`server` 用 `transport` 声明 `stdio` 或 `streamable-http`：

- `stdio` — `command`，可附带 `args`（不经 shell 插值）、`env`、`cwd` 与 `toolCallTimeoutMs`。
- `streamable-http` — `url`（HTTPS 或回环 HTTP），可附带 `headers` 与 `toolCallTimeoutMs`。

id 格式错误、传输方式未知、stdio 定义缺少 `command`、HTTP 定义没有可用地址的行会被丢弃并在该索引源下报错，不会让整份文档失败。

目录还会以内置 `builtin:mcp-market` 源提供 100 余个主流服务器，涵盖官方参考实现、浏览器自动化、云厂商、数据库、研发与办公工具，例如 `memory`、`playwright`、`context7`、`sentry`、`notion`、`kubernetes` 与 `supabase`。它们都通过 `npx -y` 启动已发布的 npm 包，因此在配置任何索引之前页面就能列出可安装的行；id 相同的索引行会覆盖内置行。安装其中一项会在用户机器上启动该进程，首次下载需要 Node 与网络访问。

页面通过 `ctx.remote.mcpMarket` 调用 `snapshot`、`refresh`、`installServer`、`removeServer`、`setEnabled`、`addIndex`、`removeIndex`。`setEnabled` 挂载或卸载已保存的服务器；`removeServer` 先卸载再删除记录。Host 启动时会重新挂载每条已启用记录，挂载失败的记录保持已安装但禁用，并带上 `startupError`。

-----

<a id="understand-the-implementation"></a>
## 理解实现

`catalog.ts` 在存储任何内容之前校验 id、传输方式、可执行文件与地址；`index.ts` 按 `indexCacheSeconds` 缓存每个索引源，并在抓取失败时保留该源的缓存行。记录保存在 `mcp_market` 领域：id、本地化标题、来源 URL、校验过的定义、安装时间与启用标记。

挂载会调用 `host.plugin(mcpClient, toClientConfig(record))` 并等待返回的 fiber，因此进程退出或端点拒绝连接的的定义会在此抛出；随后释放 fiber，并把记录改写为 `enabled: false`。卸载会释放 fiber 并清除记录的错误。`snapshot` 合并目录行与安装记录，补上目录已不再列出的已安装 id，并在每个 URL 旁报告索引源状态。

-----

<a id="further-exploration"></a>
## 延伸阅读

- [ui-mcp-market](../../client/ui-mcp-market/README.zh.md) — 渲染该快照的 MCP 页面。
- [mcp-client](../mcp-client/README.zh.md) — 本服务为每个服务器挂载的客户端。
- [storage-domain](../../storage/storage-domain/README.zh.md) — 保存安装记录的持久领域。

-----

<a id="model-experience"></a>
## 模型体验

间接地，通过 mcp-client 为模型注册每个已挂载服务器的工具；本包自身不注册提示词、schema 或工具结果。

#### KV Cache 影响

无；本包既不组装也不发送提供方请求。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

- **运行中的服务器沿用安装时的定义** — 刷新索引只更新目录行，已挂载进程继续使用保存的命令、环境与地址，直到重新安装。
- **移除即丢弃定义** — 记录会被删除，目录不再列出的服务器只能从其他来源恢复。
- **每个 id 只能挂载一次** — 两个部署无法用不同定义运行同一目录 id。
- **没有凭据询问流程** — `headers` 与 `env` 按原文保存并传递，需要密钥的定义无法从页面索取。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者背景 — 点击展开</summary>

Remote 方法名避开了命名空间服务成员（`install`、`remove`、`empty`、`has`），客户端挂载会把同名方法视为冲突而拒绝。激活失败时保留记录，页面才能说明原因并通过启用重试。stdio 命令通过 cross-spawn 启动，因此在 Windows 上也能解析 `npx` 的 shim。

</details>