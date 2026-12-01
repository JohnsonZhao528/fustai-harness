---
description: "computer 智能体预设使用的 Windows 桌面控制工具，由常驻的 PowerShell 引擎驱动。"
kind: "package-reference"
---

# @deepseek-ai/dsh-computer-use-windows

[English](README.md) | 中文

## 概述

`computer` 智能体预设通过一组工具操作 Windows 桌面，这些工具由一个常驻的 PowerShell 引擎支撑，该引擎封装了 Win32 窗口枚举、UI Automation、GDI 截屏和 SendInput。本包发布该引擎、它的 Node 传输层，以及注册这些工具的 Cordis 插件。只有在挂载了本插件的预设被选中时，工具才会到达模型，且仅在 Windows 上生效。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

本包是 `computer` 预设的插件，没有任何配置字段：

```yaml
- name: '@deepseek-ai/dsh-computer-use-windows'
```

激活时加载随包发布的驱动模块，并让其向 `tools` 服务注册工具。缺少工具注册表、缺少驱动资产，或注册失败都会导致激活被拒绝。预设通过 `process.platform` 禁用本插件，因此其他平台不会加载它。

### 宿主环境要求

传输层以 `-NoProfile -NonInteractive -ExecutionPolicy Bypass` 运行 `powershell.exe`，因此必须安装 Windows PowerShell 5.1。工具作用于启动 DSH 的用户的桌面；已锁定或非交互式的会话既无法截屏也无法操作。首次调用会编译引擎的辅助类型，之后的调用复用守护进程，直到它空闲超时、连续中断两次，或宿主退出。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

| 文件 | 作用 |
|---|---|
| [src/index.ts](src/index.ts) | Cordis 插件：加载随包发布的驱动并转交工具注册 |
| [tools/index.js](tools/index.js) | 传输层：请求队列、守护进程生命周期、一次性回退、工具定义 |
| [scripts/desktop.ps1](scripts/desktop.ps1) | PowerShell 引擎：窗口枚举、UI Automation、GDI 截屏、SendInput |

驱动以提交到仓库的 JavaScript 发布，而不是编译后的 TypeScript，这样引擎可以保持为它旁边的普通文件，由驱动自身的模块 URL 解析得到。请求是 base64 编码的 JSON 行：守护进程逐条应答，超时的请求会杀掉守护进程，使下一次调用重新启动它。连续两次传输中断后，客户端不再使用守护进程，改为每次调用运行一个一次性进程。只有进程管理按 Node 进程共享；会话级状态（例如最近一次辅助功能树及其元素引用）归属于客户端。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [computer 智能体预设](../../bundle/web-app/presets/computer.patch.yml) —— 挂载本插件的组合。
- [计算机操作服务](../computer-use/README.zh.md) —— 提供方的独占注册。
- [Cua Driver 原生提供方](../../experimental/computer-use-cua-driver-native/README.zh.md) —— 另一种桌面提供方。

-----

<a id="model-experience"></a>
## 模型体验

### 工具

#### 模型看到的内容

预设挂载期间会注册六个工具。`computer_windows` 列出顶层窗口及其标题、类名、进程、矩形、焦点状态和窗口句柄。`computer_launch` 打开或聚焦某个应用、文档、文件夹或 URL。`computer_screenshot` 将整个桌面或某个窗口截图保存为文件路径，交给 `read_image` 查看。`computer_ui` 导出某个窗口的 UI Automation 树，并附带稳定的元素引用。`computer_input` 发送点击、文本、按键、滚动和拖拽，也可作为批量步骤执行，并在同一次调用中用 `observe` 取回结果。`computer_window` 聚焦、最大化、最小化、还原或关闭某个窗口。每个定义在描述中说明自己的参数。

#### Token 影响

预设挂载期间，这六个定义及其参数描述会进入每一次请求。窗口列表、最多 400 个节点的辅助功能树，以及截图路径会增加单次调用的上下文。截图是文件而不是内联图片，因此只有在模型用 `read_image` 打开返回路径时，图像字节才会到达模型。

#### KV Cache 影响

工具集合不变时，请求前缀得以保留。增加、删除或调整定义顺序会改变该前缀，可能降低缓存复用。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **仅限 Windows** —— 引擎与工具都是 Windows 专有的。
- **需要交互式桌面** —— 已锁定、已断开或非交互式的会话会失败或截不到内容。
- **自绘界面** —— Qt、Electron 和浏览器内容几乎不会通过 UI Automation 暴露信息，模型只能回退到截图与百分比坐标。
- **引擎调用串行化** —— 所有调用都经过同一个队列，因此一次慢调用会拖慢后续调用。
- **输入无法回滚** —— 已投递的输入不会被撤销；失败后模型会先检查最新状态再重试。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

驱动及其引擎通过 [check-workspace-constraints.ts](../../../scripts/check-workspace-constraints.ts) 的 `packageFileExtras` 发布，因为它们不属于 TypeScript 构建产物。

</details>
