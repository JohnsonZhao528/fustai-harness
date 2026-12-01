import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import { harness, type KnowledgeBaseSeed } from '../../knowledge-base/tests/harness.ts'

import * as tool from '../src/index.ts'

const testToolSignal = new AbortController().signal

/**
 * Drives the REAL plugin body: mounts `dsh-tool-knowledge-search` on a real
 * `ToolRuntime` over the real knowledge-base service (memory backend), with a
 * fake parent Agent whose working directory the test controls — so scope
 * resolution and search run through the shipping code paths.
 */

/** A parent Agent backed by nothing but its id — the tool reads `agent.session`. */
function agentWithSession(id = 'parent-1'): Agent & { session: Session } {
  const session = Session.create(SessionId(id))
  return { id: SessionId(id), session } as never
}

/** Seeded rows: four user-level entries and one entry in each of two projects. */
const seed: KnowledgeBaseSeed[] = [
  ['u1', {
    id: 'u1', title: 'Deploy checklist', content: 'deploy note with vercel steps', tags: ['deploy'],
    category: 'operation', scope: 'user', createdAt: 1, updatedAt: 100,
  }],
  ['u2', {
    id: 'u2', title: 'Vercel deploy tips', content: 'checklist for deploys', tags: ['vercel'],
    category: 'reference', scope: 'user', createdAt: 2, updatedAt: 150,
  }],
  ['u3', {
    id: 'u3', title: 'Retrospective', content: 'deploy lessons learned', tags: [],
    category: 'reference', scope: 'user', createdAt: 3, updatedAt: 400,
  }],
  ['u4', {
    id: 'u4', title: 'Deploy notes', content: 'deploy runbook', tags: [],
    category: 'reference', scope: 'user', createdAt: 4, updatedAt: 350,
  }],
  ['p1', {
    id: 'p1', title: 'Pg schema notes', content: 'database note', tags: ['db'],
    category: 'reference', scope: 'project:w1', createdAt: 5, updatedAt: 200,
  }],
  ['p2', {
    id: 'p2', title: 'Other project note', content: 'another note', tags: ['other'],
    category: 'reference', scope: 'project:w2', createdAt: 6, updatedAt: 300,
  }],
]

/** Validated shape of the tool's JSON payload. */
const searchPayloadSchema = z.object({
  results: z.array(z.object({ title: z.string(), scope: z.string(), category: z.string() })),
  categories: z.array(z.object({ name: z.string(), entryCount: z.number() })),
  total: z.number(),
  truncated: z.boolean(),
})

/** Narrow the success payload to the validated object; the tool always returns one. */
function searchValue(result: Awaited<ReturnType<Context['tools']['execute']>>): z.infer<typeof searchPayloadSchema> {
  if (result.isError || result.value === null || typeof result.value !== 'object' || Array.isArray(result.value)) {
    throw new Error('expected a successful knowledge_search object payload')
  }
  return searchPayloadSchema.parse(result.value)
}

async function setup(options: { cwd?: string; maxResults?: number; categoryWeight?: number } = {}): Promise<Context> {
  const { ctx } = await harness({ seed, workspaces: { 'd:/proj-a': 'w1' }, noSessionQuery: true })
  ctx.provide('workingDirectory', { get: () => options.cwd } as never)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const config: tool.Config = {
    ...(options.maxResults === undefined ? {} : { maxResults: options.maxResults }),
    ...(options.categoryWeight === undefined ? {} : { categoryWeight: options.categoryWeight }),
  }
  await ctx.plugin(tool, config)
  return ctx
}

/** Mount the tool over a knowledge base stub that holds no categories and no entries. */
async function stubSetup(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  ctx.provide('knowledgeBase', {
    categories: async () => [],
    search: async () => ({ hits: [], total: 0 }),
  } as never)
  ctx.provide('workingDirectory', { get: () => undefined } as never)
  ctx.provide('workspaceRegistry', {} as never)
  await ctx.plugin(tool, {})
  return ctx
}

let callCounter = 0
function callSearch(ctx: Context, args: unknown, over: { agent?: Agent | undefined } = {}) {
  const agent = 'agent' in over ? over.agent : agentWithSession()
  return ctx.tools.execute({
    signal: testToolSignal,
    callId: ToolCallId(`call-${++callCounter}`),
    name: 'knowledge_search',
    arguments: args,
    ...agent ? { agent } : {},
  })
}

function text(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(b => b.type === 'text').map(b => b.text).join('')
}

describe('dsh-tool-knowledge-search', () => {
  it('searches the user scope plus the calling session\'s project scope', async () => {
    const ctx = await setup({ cwd: 'd:/proj-a' })
    const agent = agentWithSession('caller')
    const value = searchValue(await callSearch(ctx, { query: 'note' }, { agent }))
    expect(value.total).toBe(3)
    expect(value.results.map(hit => hit.title)).toEqual(['Pg schema notes', 'Deploy notes', 'Deploy checklist'])
    expect(value.results.map(hit => hit.scope)).toEqual(['project:w1', 'user', 'user'])
    expect(value.results.some(hit => hit.scope === 'project:w2')).toBe(false)
  })

  it('falls back to the user scope when the working directory is not a registered workspace', async () => {
    const ctx = await setup({ cwd: 'd:/nowhere' })
    const value = searchValue(await callSearch(ctx, { query: 'deploy' }))
    expect(value.results.map(hit => hit.title))
      .toEqual(['Deploy checklist', 'Deploy notes', 'Vercel deploy tips', 'Retrospective'])
  })

  it('falls back to the user scope for a non-agent caller', async () => {
    const ctx = await setup()
    const value = searchValue(await callSearch(ctx, { query: 'note' }, { agent: undefined }))
    expect(value.results.map(hit => hit.title)).toEqual(['Deploy notes', 'Deploy checklist'])
    expect(value.total).toBe(2)
  })

  it('keeps user-level entries searchable when the workspace lookup rejects', async () => {
    const { ctx } = await harness({
      seed, workspaces: { 'd:/proj-a': 'w1' }, noSessionQuery: true, workspaceResolveFails: true,
    })
    ctx.provide('workingDirectory', { get: () => 'd:/proj-a' } as never)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(tool, {})
    const value = searchValue(await callSearch(ctx, { query: 'note' }))
    expect(value.results.map(hit => hit.title)).toEqual(['Deploy notes', 'Deploy checklist'])
  })

  it('ranks title matches above content matches and breaks ties by recency', async () => {
    const ctx = await setup({ cwd: 'd:/proj-a' })
    const value = searchValue(await callSearch(ctx, { query: 'deploy' }))
    expect(value.results.map(hit => hit.title))
      .toEqual(['Deploy checklist', 'Deploy notes', 'Vercel deploy tips', 'Retrospective'])
  })

  describe('maxResults', () => {
    it('truncates at the configured cap and reports the pre-limit total', async () => {
      const ctx = await setup({ cwd: 'd:/proj-a', maxResults: 2 })
      const result = await callSearch(ctx, { query: 'deploy' })
      const value = searchValue(result)
      expect(value.results).toHaveLength(2)
      expect(value.total).toBe(4)
      expect(value.truncated).toBe(true)
      expect(text(result)).toContain('2 of 4 matching entries:')
    })

    it('defaults to the full match list without a truncation header', async () => {
      const ctx = await setup({ cwd: 'd:/proj-a' })
      const result = await callSearch(ctx, { query: 'deploy' })
      const value = searchValue(result)
      expect(value.results).toHaveLength(4)
      expect(value.truncated).toBe(false)
      expect(text(result)).toContain('4 matching entries:')
    })
  })

  it('renders the category inventory with a no-match reply', async () => {
    const ctx = await setup()
    const result = await callSearch(ctx, { query: 'nonexistent' })
    expect(result.isError).toBe(false)
    expect(text(result).split('\n')).toEqual([
      'Categories with entry counts: reference (5), operation (1), user (0), project (0), preference (0), other (0)',
      'No matching knowledge base entries.',
    ])
  })

  it('reports the category inventory with entry counts', async () => {
    const ctx = await setup()
    const value = searchValue(await callSearch(ctx, { query: 'deploy' }))
    expect(value.categories).toEqual([
      { name: 'reference', entryCount: 5 },
      { name: 'operation', entryCount: 1 },
      { name: 'user', entryCount: 0 },
      { name: 'project', entryCount: 0 },
      { name: 'preference', entryCount: 0 },
      { name: 'other', entryCount: 0 },
    ])
  })

  it('restricts the search to the named categories', async () => {
    const ctx = await setup({ cwd: 'd:/proj-a' })
    const value = searchValue(await callSearch(ctx, { query: 'deploy', categories: ['reference'] }))
    expect(value.results.map(hit => hit.title)).toEqual(['Deploy notes', 'Vercel deploy tips', 'Retrospective'])
    expect(value.total).toBe(3)
  })

  it('renders the empty-scope reply when the store holds no categories or entries', async () => {
    const ctx = await stubSetup()
    const result = await callSearch(ctx, {})
    expect(result.isError).toBe(false)
    expect(text(result)).toBe('No knowledge base entries are visible in this scope.')
  })

  it('names "none" as the available inventory when an unknown category is requested from an empty store', async () => {
    const ctx = await stubSetup()
    const result = await callSearch(ctx, { categories: ['ghost'] })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('unknown category "ghost"')
    expect(text(result)).toContain('available categories: none')
  })

  it('collapses a category name the caller repeats in one request', async () => {
    const ctx = await setup({ cwd: 'd:/proj-a' })
    const value = searchValue(await callSearch(ctx, { query: 'deploy', categories: ['reference', 'reference'] }))
    expect(value.results.map(hit => hit.title)).toEqual(['Deploy notes', 'Vercel deploy tips', 'Retrospective'])
    expect(value.total).toBe(3)
  })

  it('rejects an unknown category and names the available ones', async () => {
    const ctx = await setup()
    const result = await callSearch(ctx, { query: 'deploy', categories: ['nope'] })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('unknown category "nope"')
    expect(text(result)).toContain('available categories:')
    expect(text(result)).toContain('reference')
  })

  it('browses the most recently updated entries when no query is given', async () => {
    const ctx = await setup({ cwd: 'd:/proj-a' })
    const result = await callSearch(ctx, {})
    const value = searchValue(result)
    expect(value.results.map(hit => hit.title))
      .toEqual(['Retrospective', 'Deploy notes', 'Pg schema notes', 'Vercel deploy tips', 'Deploy checklist'])
    expect(value.total).toBe(5)
    expect(text(result)).toContain('5 visible entries:')
  })

  it('ranks the named categories without dropping the others when categoryWeight is positive', async () => {
    const ctx = await setup({ cwd: 'd:/proj-a', categoryWeight: 100 })
    const value = searchValue(await callSearch(ctx, { query: 'deploy', categories: ['operation'] }))
    expect(value.results.map(hit => hit.title))
      .toEqual(['Deploy checklist', 'Deploy notes', 'Vercel deploy tips', 'Retrospective'])
    expect(value.total).toBe(4)
  })

  it('registers a `knowledge_search` tool with an optional query and category filter', async () => {
    const ctx = await setup()
    const schema = ctx.tools.schemas().find(s => s.name === 'knowledge_search')
    expect(schema).toBeDefined()
    const parameters = schema!.parameters as { properties?: Record<string, unknown>; required?: string[] }
    expect(Object.keys(parameters.properties ?? {})).toEqual(['query', 'categories'])
    expect(parameters.required ?? []).toEqual([])
  })

  it('presents the call with a stable title and the query as raw input', async () => {
    const ctx = await setup()
    const def = ctx.tools.get('knowledge_search')!
    expect(def.presentCall?.({ query: 'postgres tips' })).toEqual({
      card: 'generic', title: 'Search knowledge base', kind: 'search', rawInput: 'postgres tips',
    })
  })

  it('presents the categories as raw input when no query is given, and an empty string when neither', async () => {
    const ctx = await setup()
    const def = ctx.tools.get('knowledge_search')!
    expect(def.presentCall?.({ categories: ['reference', 'operation'] })).toEqual({
      card: 'generic', title: 'Search knowledge base', kind: 'search', rawInput: 'reference, operation',
    })
    expect(def.presentCall?.({})).toEqual({
      card: 'generic', title: 'Search knowledge base', kind: 'search', rawInput: '',
    })
  })

  it('schedules knowledge_search into parallel groups because search never mutates state', async () => {
    const ctx = await setup()
    expect(ctx.tools.executionMode({
      signal: testToolSignal, callId: ToolCallId('knowledge-search-safe'), name: 'knowledge_search', arguments: { query: 'postgres tips' },
    }))
      .toEqual({ kind: 'parallel' })
  })

  it('unregisters the tool when its contributing fiber is disposed (HMR-safety)', async () => {
    const { ctx } = await harness({ seed, noSessionQuery: true })
    ctx.provide('workingDirectory', { get: () => undefined } as never)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    const fiber = await ctx.plugin(tool, {})
    expect(ctx.tools.schemas().some(s => s.name === 'knowledge_search')).toBe(true)
    await fiber.dispose()
    expect(ctx.tools.schemas().some(s => s.name === 'knowledge_search')).toBe(false)
  })

  it('has the namespace-plugin export shape (no stray default) so the Loader keeps name/inject', () => {
    expect('default' in tool).toBe(false)
    expect(tool.name).toBe('tool-knowledge-search')
    expect(tool.inject).toEqual(['tools', 'knowledgeBase', 'workingDirectory', 'workspaceRegistry'])
  })
})
