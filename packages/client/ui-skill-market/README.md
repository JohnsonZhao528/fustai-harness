---
description: "Skills page: browse market indexes, install, update, enable, disable, and remove skills through remote.skillMarket."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-skill-market

English | [中文](README.zh.md)

## Summary

This package adds the **Skills** entry to the sidebar and the page behind it. The page lists the configured index sources, lets the user add and remove page-owned sources, and shows one row per catalog skill with its install state and the actions that state allows. Every read and mutation goes to the Host [`skillMarket`](../../skill/skill-market/README.md) service over `ctx.remote.skillMarket`.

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

The entry sits in `sidebar.panellist` with order 20, so it follows the plugin entry. Selecting it mounts the page under the `skills` panel key.

The page has three regions:

- **Sources** — each configured index with its last fetch error, a remove button, and a form that adds an absolute URL. The form keeps its draft while the Host reports a refusal.
- **Filters** — a search field matching name, title, description, and tags, plus category chips for the categories the catalog actually contains, with **All** first.
- **Catalog tabs** — **Available** (selected by default) and **Installed**, each listing only the rows for that view, sorted by title. Available rows offer **Install**; installed rows show their version, update badge, and the **Enable** or **Disable** and **Remove** actions. Each tab keeps its own empty hint.

`Refresh` re-reads every index and ignores the Host cache; the error state offers a retry that uses the cache. A mutation announces its outcome above the list and reloads the catalog when it succeeds.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

`client/index.ts` registers the `skills.market` dictionary and injects the page into `main` with key `skills` and into `sidebar.panellist` with the sidebar icon. `market-store.ts` owns a `HostObservable<MarketView>`: the first subscriber starts a read, the last subscriber resets the view, so a reopened page never shows a stale snapshot. Mutations add the row name to `pending` or set `busyIndex` for source edits, then re-read through the cached path. The component keeps the search text, selected category, and index draft as local state, and derives rows with `useMemo` from the snapshot.

-----

<a id="further-exploration"></a>
## Further Exploration

- [skill-market](../../skill/skill-market/README.md) — the Host service this page calls.
- [ui-plugin-market](../ui-plugin-market/README.md) — the Plugins page whose sidebar ordering and store pattern this page follows.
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
- **A duplicate name hides its source** — the catalog keeps one row per skill name, so the page cannot show which source supplied it.
- **Progress is binary** — a row reads as installing until the download, checksum, and directory swap all finish.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The page-local `SkillMarketRemote` interface mirrors the generated Remote descriptors; keep method names in step with the Host decorators.

</details>