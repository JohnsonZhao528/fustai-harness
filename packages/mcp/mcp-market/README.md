---
description: "Host MCP market: read index documents, record installed servers, and mount each enabled server through mcp-client at runtime."
kind: "package-reference"
---

# @deepseek-ai/dsh-mcp-market

English | [中文](README.zh.md)

## Summary

`mcpMarket` is the Host service behind the MCP page. It reads configured market index documents, keeps one durable install record per server, and starts or stops the server at runtime by mounting `mcp-client` with the stored definition. Adding a server never edits `cordis.yml`. A mount that fails leaves the record disabled and stores the startup error that the page shows.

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

Load `mcp-market` in a Host profile and list the index documents in `indexes`. An index URL must be HTTPS; plain HTTP is accepted only for `localhost`, `127.0.0.1`, and `[::1]`, and no URL may embed credentials.

| Config field | Default | Meaning |
|---|---|---|
| `indexes` | `[]` | MCP index documents merged into one catalog. |
| `indexCacheSeconds` | `300` | How long a fetched index stays usable; `refresh` ignores it. |
| `fetchTimeoutMs` | `20_000` | Per-request timeout for an index download. |
| `maxIndexBytes` | 4 MiB | Largest accepted index document. |

An index document is JSON with a `servers` array. Each row declares `id` (1–32 characters from `A-Za-z0-9_-`, also the MCP `serverName` used in model-facing tool names), `title`, `description`, and `server`; optional `category`, `tags`, `author`, and `homepage` complete the row. `category` is one of `dev`, `browser`, `data`, `search`, `office`, `cloud`, `design`, `business`, `ai`, `security`, or `other`; a row without it uses `other`. `title` and `description` accept a plain string or `{ zh, en }`. `server` declares `transport` as `stdio` or `streamable-http`:

- `stdio` — `command`, plus optional `args` (passed without shell interpolation), `env`, `cwd`, and `toolCallTimeoutMs`.
- `streamable-http` — `url` (HTTPS or loopback HTTP), plus optional `headers` and `toolCallTimeoutMs`.

A row with a malformed id, an unknown transport, a stdio definition without `command`, or an HTTP definition without a usable URL is dropped with its source error, not the whole document.

The catalog also starts with over 100 bundled mainstream servers under the `builtin:mcp-market` source, covering official reference implementations, browser automation, cloud vendors, databases, and development and office tools — for example `memory`, `playwright`, `context7`, `sentry`, `notion`, `kubernetes`, and `supabase`. Each starts a published npm package through `npx -y`, so the page lists installable rows before any index is configured, and an index row with the same id replaces the built-in one. Installing one starts that process on the user's machine, which needs Node and network access for the first download.

The page calls the Remote methods `snapshot`, `refresh`, `installServer`, `removeServer`, `setEnabled`, `addIndex`, and `removeIndex` on `ctx.remote.mcpMarket`. `setEnabled` mounts or unmounts a stored server; `removeServer` unmounts first, then deletes the record. At Host startup every enabled record is mounted again, and a record that fails stays installed but disabled with `startupError` set.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

`catalog.ts` validates ids, transports, executables, and endpoints before anything is stored; `index.ts` caches each source for `indexCacheSeconds` and keeps the cached rows of a source whose fetch fails. Records live in the `mcp_market` domain: id, localized title, source URL, the validated definition, install time, and the enabled flag.

A mount calls `host.plugin(mcpClient, toClientConfig(record))` and awaits the returned fiber, so a definition whose process exits or whose endpoint refuses a connection throws here; the fiber is disposed and the record is rewritten with `enabled: false`. Unmounting disposes the fiber and drops the recorded error. `snapshot` merges catalog rows with records, adds installed ids that the catalog no longer lists, and reports source health beside each URL.

-----

<a id="further-exploration"></a>
## Further Exploration

- [ui-mcp-market](../../client/ui-mcp-market/README.md) — the MCP page that renders this snapshot.
- [mcp-client](../mcp-client/README.md) — the client this service mounts per server.
- [storage-domain](../../storage/storage-domain/README.md) — the durable domain holding install records.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through mcp-client, which registers each mounted server's tools for the model; this package registers no prompt, schema, or tool result of its own.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **A running server keeps its install-time definition** — refreshing an index updates the row, but the mounted process keeps the stored command, environment, and endpoint until the server is reinstalled.
- **Removal discards the definition** — the record is deleted, so a server the catalog no longer lists must be restored from another source.
- **One mount per id** — two deployments cannot run the same catalog id with different definitions.
- **No credential prompt** — `headers` and `env` are stored and passed as written; a definition that needs a secret has no way to ask for one from the page.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Remote method names avoid the namespace service members (`install`, `remove`, `empty`, `has`), which the client mount rejects as a conflict. A failed activation keeps the record so the page can show why and offer a retry through enable. Stdio commands start through cross-spawn, so the `npx` shim resolves on Windows.

</details>