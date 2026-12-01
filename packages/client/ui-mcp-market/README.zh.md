---
description: "MCP 页面：浏览索引源、安装服务器，并通过 remote.mcpMarket 显示挂载状态。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-mcp-market

[English](README.md) | 中文

## 概述

本包在侧边栏新增「MCP 市场」入口及其页面。页面列出已配置的索引源，按目录为每个服务器显示分类、传输方式、安装状态与启动失败信息，并允许安装、卸载、启用与停用。每次读取与变更都通过 `ctx.remote.mcpMarket` 交给 Host 的 [`mcpMarket`](../../mcp/mcp-market/README.zh.md) 服务。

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

入口注册在 `sidebar.panellist`，order 为 30，因此排在技能市场之后。选中后在 `mcp` 面板键下挂载该页面。

页面分三个区域：

- **索引源** — 每个已配置索引及其最近一次抓取错误、移除按钮，以及新增绝对 URL 的表单。
- **分类筛选** — 为目录中出现的每个分类显示一个筛选按钮，另有默认选中的**全部**；选择后先按分类收窄，再按标签页拆分。
- **搜索** — 匹配 id、标题、描述与标签的输入框；行按本地化标题排序。
- **目录标签页** — **可安装**（默认选中）与**已安装**。可安装行提供**安装并启用**；已安装行显示 id、分类、传输方式（`本地进程` 或 `远程 HTTP`）、本地化描述、作者、标签、**已安装**或**已停用**状态、启动失败信息与**卸载**。每个标签页保留各自的空态提示。

`刷新` 重新读取所有索引并忽略 Host 缓存。变更会在列表上方公布结果，成功时重新加载目录。服务器安装成功后，其工具会立即出现在会话中。

-----

<a id="understand-the-implementation"></a>
## 理解实现

`client/index.ts` 注册 `mcp.market` 字典，并以 `mcp` 键把页面注入 `main`，同时把侧边栏图标注册进 `sidebar.panellist`。`mcp-store.ts` 持有 `HostObservable<MarketView>`，生命周期与技能市场一致：第一个订阅者触发读取，最后一个订阅者离开时重置状态。挂载与卸载都是普通变更，因此服务器启动较慢时该行会一直处于 `pending`，直到 Host 返回成功或启动错误。

-----

<a id="further-exploration"></a>
## 延伸阅读

- [mcp-market](../../mcp/mcp-market/README.zh.md) — 本页面调用的 Host 服务。
- [ui-skill-market](../ui-skill-market/README.zh.md) — 采用相同状态模式的兄弟市场页面。
- [client-ui-slots](../ui-slots/README.zh.md) — 此处使用的插槽与 observable 注册。

-----

<a id="model-experience"></a>
## 模型体验

无，因为本页面只在浏览器中渲染 Host 数据，不向模型请求添加任何内容。

#### KV Cache 影响

无；本包既不组装也不发送提供方请求。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

- **无法从页面移除配置源** — `cordis.yml` 中的索引源由 Host 拥有，移除按钮会报告该拒绝。
- **已安装定义只读** — 页面只展示保存的服务器，没有编辑器；更改命令或地址需要先卸载再重新安装。
- **启动错误只有文本** — 挂载失败时仅显示 Host 消息，除停用再启用外没有日志视图或一键重试。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者背景 — 点击展开</summary>

页面内的 `McpMarketRemote` 接口对应生成的 Remote 描述符；请与 Host 装饰器的方法名保持一致。

</details>