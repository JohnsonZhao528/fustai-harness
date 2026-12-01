---
description: "Windows desktop control tools for the computer agent preset, backed by one long-lived PowerShell engine."
kind: "package-reference"
---

# @deepseek-ai/dsh-computer-use-windows

English | [中文](README.zh.md)

## Summary

The `computer` agent preset operates the Windows desktop through tools backed by one long-lived PowerShell engine that wraps Win32 window enumeration, UI Automation, GDI capture, and SendInput. This package ships that engine, its Node transport, and the Cordis plugin that registers the tools. The tools reach the model only while the preset that mounts this plugin is selected, and only on Windows.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The package is a plugin of the `computer` preset and has no configuration fields:

```yaml
- name: '@deepseek-ai/dsh-computer-use-windows'
```

Activation loads the shipped driver module and lets it register its tools against the `tools` service. A missing tool registry, a missing driver asset, or a failed registration rejects activation. The preset disables the plugin through `process.platform`, so other platforms never load it.

### Host requirements

The transport runs `powershell.exe` with `-NoProfile -NonInteractive -ExecutionPolicy Bypass`, so Windows PowerShell 5.1 must be installed. Tools act on the desktop of the user that launched DSH; a locked or non-interactive session cannot be captured or driven. The first call compiles the engine's helper type, and later calls reuse the daemon until it stays idle, breaks twice, or the host exits.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

| File | Role |
|---|---|
| [src/index.ts](src/index.ts) | Cordis plugin that loads the shipped driver and delegates tool registration |
| [tools/index.js](tools/index.js) | Transport: request queue, daemon lifecycle, one-shot fallback, tool definitions |
| [scripts/desktop.ps1](scripts/desktop.ps1) | PowerShell engine: window enumeration, UI Automation, GDI capture, SendInput |

The driver ships as committed JavaScript rather than compiled TypeScript so the engine stays a plain file beside it, resolved from the driver's own module URL. Requests are base64 JSON lines: the daemon answers one at a time, and a request that times out kills the daemon so the next call restarts it. After two transport breaks the client stops using the daemon and runs one one-shot process per call. Only process management is shared per Node process; per-session state, such as the last accessibility tree and its element refs, belongs to the client.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Computer agent preset](../../bundle/web-app/presets/computer.patch.yml) — the composition that mounts this plugin.
- [Computer-use service](../computer-use/README.md) — exclusive provider registration.
- [Cua Driver native provider](../../experimental/computer-use-cua-driver-native/README.md) — an alternative desktop provider.

-----

<a id="model-experience"></a>
## Model Experience

### Tools

#### What the model sees

Six tools are registered while the preset is mounted. `computer_windows` lists top-level windows with title, class, process, rectangle, focus state, and window handle. `computer_launch` opens or focuses an application, document, folder, or URL. `computer_screenshot` captures the desktop or one window to a file path for `read_image`. `computer_ui` dumps one window's UI Automation tree with stable element refs. `computer_input` sends clicks, text, keys, scrolling, and drags, optionally as a batch with a same-call `observe` capture. `computer_window` focuses, maximizes, minimizes, restores, or closes one window. Each definition documents its own parameters.

#### Token effect

The six definitions and their parameter descriptions enter every request while the preset is mounted. Window lists, accessibility trees of up to 400 nodes, and screenshot paths add per-call context. Screenshots are files rather than inline images, so image bytes reach the model only when it opens the returned path with `read_image`.

#### KV Cache effect

An unchanged tool set preserves its request prefix. Adding, removing, or reordering definitions changes that prefix and can reduce cache reuse.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Windows only** — the engine and the tools are Windows-specific.
- **Interactive desktop required** — a locked, disconnected, or non-interactive session fails or captures nothing.
- **Custom-drawn surfaces** — Qt, Electron, and browser content expose little through UI Automation, so the model falls back to screenshots and percentage coordinates.
- **Serialized engine calls** — every call goes through one queue, so a slow call delays later ones.
- **No input rollback** — delivered input is not undone; the model inspects fresh state before retrying after a failure.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The driver and its engine are published through `packageFileExtras` in [check-workspace-constraints.ts](../../../scripts/check-workspace-constraints.ts) because they are not part of the TypeScript build.

</details>
