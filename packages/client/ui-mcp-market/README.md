---
description: "MCP page: browse index sources, install servers, and show their mount state through remote.mcpMarket."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-mcp-market

English | [中文](README.zh.md)

## Summary

This package adds the **MCP** entry to the sidebar and the page behind it. The page lists the configured index sources, shows one row per catalog server with its category, transport, install state, and startup failure, and lets the user install, uninstall, enable, and disable a server. Every read and mutation goes to the Host [`mcpMarket`](../../mcp/mcp-market/README.md) service over `ctx.remote.mcpMarket`.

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

The entry sits in `sidebar.panellist` with order 30, so it follows the skills market. Selecting it mounts the page under the `mcp` panel key.

The page has three regions:

- **Sources** — each configured index with its last fetch error, a remove button, and a form that adds an absolute URL.
- **Category filter** — one chip per category present in the catalog, plus **All** (selected by default); the selection narrows rows before the tab split.
- **Search** — a field matching id, title, description, and tags, with the **All** interval implied; rows are sorted by localized title.
- **Catalog tabs** — **Available** (selected by default) and **Installed**. Available rows offer **Install and enable**; installed rows show their id, category, transport (`Local process` or `Remote HTTP`), localized description, author, tags, **Enabled** or **Disabled** state, startup failure message, and **Remove**. Each tab keeps its own empty hint.

`Refresh` re-reads every index and ignores the Host cache. A mutation announces its outcome above the list and reloads the catalog when it succeeds. Installing a server publishes its tools to Sessions as soon as the mount succeeds.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

`client/index.ts` registers the `mcp.market` dictionary and injects the page into `main` with key `mcp` and into `sidebar.panellist` with the sidebar icon. `mcp-store.ts` owns a `HostObservable<MarketView>` with the same lifecycle as the skills market: the first subscriber starts a read, the last subscriber resets the view. Mount and unmount are ordinary mutations, so a slow server startup keeps the row in `pending` until the Host answers with success or the startup error.

-----

<a id="further-exploration"></a>
## Further Exploration

- [mcp-market](../../mcp/mcp-market/README.md) — the Host service this page calls.
- [ui-skill-market](../ui-skill-market/README.md) — the sibling market page with the same store pattern.
- [client-ui-slots](../ui-slots/README.md) — the slot and observable registration used here.

-----

<a id="model-experience"></a>
## Model Experience

None, as the page renders Host data in the browser and adds nothing to model requests.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Configured sources cannot be removed from the page** — the Host owns `cordis.yml` sources, and the remove button reports that refusal.
- **Installed definitions are read-only** — the page shows the stored server without an editor, so a changed command or endpoint needs a removal followed by a fresh install.
- **Startup errors are text only** — a failed mount shows the Host message; the page offers no log view or one-click retry beyond disable and enable.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The page-local `McpMarketRemote` interface mirrors the generated Remote descriptors; keep method names in step with the Host decorators.

</details>