---
kind: upgrade-guide
description: "Knowledge base entries reference category records, so stored data moves to domain version 2 and the Remote snapshot gains required fields."
---

# Knowledge base entries reference category records

English | [中文](guide.zh.md)

## Change

`KnowledgeBaseEntry.category` was a closed enum of six strings, the snapshot carried no category list, and categories could not be merged or renamed. Entries now refer to a category record, so the six former strings no longer describe the whole set.

`category` on an entry is an opaque category id, and every entry and search hit also reports `categoryName` for display. `KnowledgeBaseCreateRequest.category` accepts a display name of up to 40 characters: a blank value falls back to `other`, and a name that normalizes to an existing record reuses it instead of creating a second category. `list()` now returns `categories` as `{ id, name, entryCount }` ordered by entry count, then seeded order, then name. Two new Remote methods, `mergeCategory(from, to)` and `renameCategory(id, name)`, move entries between categories and rename one; both reject unknown ids and conflicting names.

Stored data moves from `knowledge_base` domain version 1 to version 2, and its layout from `single` to `per-record`. JSON storage reads a version-1 unit once, keeps the six former enum strings as stable category ids, and seeds a record from every other distinct `category` value already in the entries. The SQLite provider has no compatible-version path, so a version-1 `knowledge_base` unit fails loudly when opened instead of upgrading.

## Migration

1. Back up the store before upgrading. JSON storage under the Harness home needs no manual step; the first read rewrites entries and writes the category records.
2. For a knowledge base stored in SQLite, copy the entries out first. A version-1 SQLite unit cannot be opened by version 2; delete the `knowledge_base` unit only after you have what you need, then re-create the entries.
3. Update Remote and SDK consumers that switch on `category`: read display text from `categoryName`, and treat `category` as an id compared against `categories[].id`. Add the required `categories` field wherever a snapshot type is declared.
4. Keep custom integrations that write `category: 'project'` or another former enum string. Seeded ids equal those six strings, so the write still lands in the same category.
5. Confirm `list()` returns six seeded categories with the expected `entryCount` values and that each entry carries a `categoryName`.
