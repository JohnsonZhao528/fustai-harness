/**
 * Model-facing `knowledge_search` tool over the cross-project knowledge base.
 * Scope resolution lives here: every call searches the user-level memory plus
 * the calling session's project memory, so one workspace never reads another
 * workspace's entries.
 * @module @deepseek-ai/dsh-tool-knowledge-search
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { encodeScope, USER_SCOPE, type KnowledgeBaseScope } from '@deepseek-ai/dsh-knowledge-base'
import { normalizeCategoryName } from '@deepseek-ai/dsh-knowledge-base/categories'
// Type-only: resolves the required ctx.workingDirectory service declaration.
import type {} from '@deepseek-ai/dsh-working-directory'
// Type-only: resolves the required ctx.workspaceRegistry service declaration.
import type {} from '@deepseek-ai/dsh-workspace'

export const name = 'tool-knowledge-search'
export const inject = ['tools', 'knowledgeBase', 'workingDirectory', 'workspaceRegistry']

/** Model-facing knowledge_search tool configuration; fields with schema defaults are optional. */
export interface Config {
  /** Entries one search returns. @default 8 */
  readonly maxResults?: number
  /**
   * Score bonus for an entry whose category the caller named. Zero (the
   * default) makes `categories` a filter; above zero it ranks those categories
   * instead, so a wrong category guess demotes the right entry rather than
   * dropping it. @default 0
   */
  readonly categoryWeight?: number
  /** End-to-end deadline in milliseconds for one search call. @default 10000 */
  readonly timeoutMs?: number
}

/** Config after the plugin system applied the schema defaults. */
type ResolvedConfig = Required<Config>

/** Schemastery configuration for the knowledge_search tool consumer. */
export const Config: z<Config> = z.object({
  maxResults: z.number().step(1).min(1).max(50).default(8),
  categoryWeight: z.number().min(0).max(1_000).default(0),
  timeoutMs: z.number().step(1).min(1_000).max(60_000).default(10_000),
})

/** Result fields the render step reads. */
interface SearchOutput {
  readonly results: readonly {
    readonly title: string
    readonly category: string
    readonly snippet: string
  }[]
  readonly categories: readonly {
    readonly name: string
    readonly entryCount: number
  }[]
  readonly total: number
  readonly truncated: boolean
}

/**
 * @param value - The structured search output.
 * @param query - The caller's query; blank selects the browse wording.
 * @returns The model-facing text: the category inventory, then one line per hit.
 */
function renderSearchOutput(value: SearchOutput, query: string | undefined): string {
  const lines: string[] = []
  if (value.categories.length > 0) {
    const inventory = value.categories.map(entry => `${entry.name} (${entry.entryCount})`).join(', ')
    lines.push(`Categories with entry counts: ${inventory}`)
  }
  const browsing = (query ?? '').trim() === ''
  if (value.results.length === 0) {
    lines.push(browsing ? 'No knowledge base entries are visible in this scope.' : 'No matching knowledge base entries.')
    return lines.join('\n')
  }
  const noun = browsing ? 'visible' : 'matching'
  const head = value.truncated
    ? `${value.results.length} of ${value.total} ${noun} entries:`
    : `${value.total} ${noun} entries:`
  lines.push(head)
  for (const hit of value.results) lines.push(`- ${hit.title} [${hit.category}] ${hit.snippet}`)
  return lines.join('\n')
}

/**
 * Resolve the caller's category names to category ids.
 *
 * A model names a category the way the inventory spelled it, and may also echo
 * an id it saw in an earlier result. An unknown name is an error rather than a
 * silent empty result, so the caller learns the current inventory.
 * @param known - Categories the store holds.
 * @param requested - Names or ids the caller sent; absent keeps every category.
 * @returns The matching category ids.
 * @throws when a requested value names no category.
 */
function resolveCategoryIds(
  known: readonly { readonly id: string; readonly name: string }[],
  requested: readonly string[] | undefined,
): string[] | undefined {
  if (requested === undefined) return undefined
  const byKey = new Map<string, string>()
  for (const record of known) {
    byKey.set(record.id, record.id)
    byKey.set(normalizeCategoryName(record.name), record.id)
  }
  const ids: string[] = []
  for (const value of requested) {
    const id = byKey.get(value) ?? byKey.get(normalizeCategoryName(value))
    if (id === undefined) {
      const inventory = known.map(record => record.name).join(', ')
      throw new Error(
        `unknown category ${JSON.stringify(value)}; available categories: ${inventory === '' ? 'none' : inventory}`,
      )
    }
    if (!ids.includes(id)) ids.push(id)
  }
  return ids
}

/**
 * Register the `knowledge_search` tool.
 * @param ctx - registrant context carrying the tool registry, the knowledge base, and workspace resolution.
 * @param config - validated plugin config.
 */
export function apply(ctx: Context, config: Config): void {
  // The plugin system ran the Config schema, so defaulted fields are present.
  const resolved = config as ResolvedConfig
  ctx.tools.register(defineTool({
    name: 'knowledge_search',
    description: 'Recall durable notes, decisions, and preferences saved in the knowledge base across '
      + 'sessions and projects. Searches the user-level memory plus the current project\'s memory. '
      + 'Every reply lists the categories with their entry counts; pass `categories` to narrow the search, '
      + 'or omit `query` to browse the most recently updated entries.',
    parameters: {
      query: {
        type: 'string',
        description: 'What to recall — keywords from the note, decision, or preference. '
          + 'Omit it to browse the most recently updated entries instead of matching.',
      },
      categories: {
        type: 'array',
        items: { type: 'string' },
        description: 'Category names, as listed in the reply, to restrict the search to. '
          + 'Omit it to search every category.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          results: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                title: { type: 'string', required: true },
                scope: { type: 'string', required: true },
                category: { type: 'string', required: true },
                snippet: { type: 'string', required: true },
                score: { type: 'number', required: true },
              },
            },
          },
          categories: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string', required: true },
                entryCount: { type: 'integer', required: true },
              },
            },
          },
          total: { type: 'integer', required: true },
          truncated: { type: 'boolean', required: true },
        },
      },
      render: (args, value) => [{ type: 'text', text: renderSearchOutput(value, args.query) }],
    },
    timeoutMs: resolved.timeoutMs,
    // Search reads shared state and never mutates it.
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const cwd = exec.agent === undefined ? undefined : ctx.workingDirectory.get(exec.agent.session)
      const scopes: KnowledgeBaseScope[] = [USER_SCOPE]
      if (cwd !== undefined) {
        try {
          const workspace = await ctx.workspaceRegistry.resolveByPath(cwd)
          if (workspace !== undefined) scopes.push({ kind: 'project', workspaceId: workspace.id })
        } catch (error: unknown) {
          // A broken workspace lookup must not hide the user-level memory.
          ctx.logger.warn(`knowledge_search: workspace lookup failed for ${JSON.stringify(cwd)}: ${String(error)}`)
        }
      }
      const inventory = await ctx.knowledgeBase.categories()
      const categories = resolveCategoryIds(inventory, args.categories)
      const { hits, total } = await ctx.knowledgeBase.search(args.query ?? '', {
        allowedScopes: scopes,
        ...categories === undefined ? {} : { categories },
        categoryWeight: resolved.categoryWeight,
        limit: resolved.maxResults,
      })
      return {
        // The model reads the category's display name; its id is an internal key.
        results: hits.map(hit => ({
          id: hit.id,
          title: hit.title,
          scope: encodeScope(hit.scope),
          category: hit.categoryName,
          snippet: hit.snippet,
          score: hit.score,
        })),
        categories: inventory.map(entry => ({ name: entry.name, entryCount: entry.entryCount })),
        total,
        truncated: hits.length < total,
      }
    },
    presentCall: args => ({
      card: 'generic',
      title: 'Search knowledge base',
      kind: 'search',
      rawInput: args.query ?? (args.categories ?? []).join(', '),
    }),
  }))
}
