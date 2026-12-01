/** Model reranking of weakly matched knowledge base searches. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Config } from '../src/index.ts'
import { USER_SCOPE } from '../src/scope.ts'
import { harness, settle } from './harness.ts'
import type { KnowledgeBaseSeed } from './harness.ts'

afterEach(() => { vi.useRealTimers() })

/** Organize model config that enables reranking, with per-test overrides. */
function withModel(extra: Partial<Config> = {}): Partial<Config> {
  return { provider: 'p', model: 'm', ...extra }
}

/**
 * Three correctly categorized entries that each mention `canary` once in the
 * body and nowhere else, so every keyword score is the weak-match value of one.
 * Keyword order is then `updatedAt` descending: c, b, a.
 */
const WEAK: readonly KnowledgeBaseSeed[] = [
  ['a', { id: 'a', title: 'Weekly sync notes', content: 'the canary review moved', tags: [], aliases: [], category: 'other', createdAt: 1, updatedAt: 1 }],
  ['b', { id: 'b', title: 'Release checklist', content: 'canary rollout has an owner', tags: [], aliases: [], category: 'other', createdAt: 2, updatedAt: 2 }],
  ['c', { id: 'c', title: 'On-call runbook', content: 'page the author about canary', tags: [], aliases: [], category: 'other', createdAt: 3, updatedAt: 3 }],
]

/** Search every user-scope entry for `canary`. */
async function searchCanary(service: Awaited<ReturnType<typeof harness>>['service']) {
  return service.search('canary', { allowedScopes: [USER_SCOPE] })
}

describe('knowledge base search reranking', () => {
  it('reorders weakly matched hits without changing their scores', async () => {
    const { service, modelCalls } = await harness({
      config: withModel(),
      seed: WEAK,
      noSessionQuery: true,
      replies: [JSON.stringify({ order: ['a', 'c', 'b'] })],
    })
    await settle()
    const result = await searchCanary(service)
    expect(result.hits.map(hit => hit.id)).toEqual(['a', 'c', 'b'])
    expect(result.hits.map(hit => hit.score)).toEqual([1, 1, 1])
    expect(result.total).toBe(3)
    expect(modelCalls).toHaveLength(1)
    expect(modelCalls[0]!.sourceKind).toBe('dsh-knowledge-base-rerank')
    expect(modelCalls[0]!.system).toContain('{"order": string[]}')
    expect(modelCalls[0]!.input).toContain('Query: canary')
    expect(modelCalls[0]!.input).toContain('- b: Release checklist')
  })

  it('keeps the keyword order when a hit scores above a weak match', async () => {
    const { service, modelCalls } = await harness({
      config: withModel(),
      seed: [
        ['a', { id: 'a', title: 'Canary plan', content: 'canary', tags: [], aliases: [], category: 'other', createdAt: 1, updatedAt: 1 }],
        ...WEAK.slice(1),
      ],
      noSessionQuery: true,
    })
    await settle()
    const result = await searchCanary(service)
    expect(result.hits.map(hit => hit.id)).toEqual(['a', 'c', 'b'])
    expect(result.hits.map(hit => hit.score)).toEqual([4, 1, 1])
    expect(modelCalls).toEqual([])
  })

  it('does not rerank a single weak hit', async () => {
    const { service, modelCalls } = await harness({
      config: withModel(),
      seed: [WEAK[0]!],
      noSessionQuery: true,
    })
    await settle()
    const result = await searchCanary(service)
    expect(result.hits.map(hit => hit.id)).toEqual(['a'])
    expect(modelCalls).toEqual([])
  })

  it('orders only the configured candidate prefix', async () => {
    const { service } = await harness({
      config: withModel({ rerankCandidates: 2 }),
      seed: WEAK,
      noSessionQuery: true,
      replies: [JSON.stringify({ order: ['b', 'c'] })],
    })
    await settle()
    const result = await searchCanary(service)
    expect(result.hits.map(hit => hit.id)).toEqual(['b', 'c', 'a'])
  })

  it('skips reranking when the candidate count is zero', async () => {
    const { service, modelCalls } = await harness({
      config: withModel({ rerankCandidates: 0 }),
      seed: WEAK,
      noSessionQuery: true,
    })
    await settle()
    const result = await searchCanary(service)
    expect(result.hits.map(hit => hit.id)).toEqual(['c', 'b', 'a'])
    expect(modelCalls).toEqual([])
  })

  it('skips reranking when the caller names categories', async () => {
    const { service, modelCalls } = await harness({
      config: withModel(),
      seed: WEAK,
      noSessionQuery: true,
    })
    await settle()
    const result = await service.search('canary', { allowedScopes: [USER_SCOPE], categories: ['other'] })
    expect(result.hits.map(hit => hit.id)).toEqual(['c', 'b', 'a'])
    expect(modelCalls).toEqual([])
  })

  it('skips reranking while browsing without a query', async () => {
    const { service, modelCalls } = await harness({
      config: withModel(),
      seed: WEAK,
      noSessionQuery: true,
    })
    await settle()
    const result = await service.search('', { allowedScopes: [USER_SCOPE] })
    expect(result.hits.map(hit => hit.id)).toEqual(['c', 'b', 'a'])
    expect(result.hits.map(hit => hit.score)).toEqual([0, 0, 0])
    expect(modelCalls).toEqual([])
  })

  it('appends candidates the reply omits in keyword order', async () => {
    const { service } = await harness({
      config: withModel(),
      seed: WEAK,
      noSessionQuery: true,
      replies: [JSON.stringify({ order: ['a'] })],
    })
    await settle()
    const result = await searchCanary(service)
    expect(result.hits.map(hit => hit.id)).toEqual(['a', 'c', 'b'])
  })

  it('ignores unknown ids and repeats in the reply', async () => {
    const { service } = await harness({
      config: withModel(),
      seed: WEAK,
      noSessionQuery: true,
      replies: [JSON.stringify({ order: ['a', 'ghost', 'a', 'c'] })],
    })
    await settle()
    const result = await searchCanary(service)
    expect(result.hits.map(hit => hit.id)).toEqual(['a', 'c', 'b'])
  })

  it('keeps the keyword order and warns when the rerank call fails', async () => {
    const { service, warnings } = await harness({
      config: withModel(),
      seed: WEAK,
      noSessionQuery: true,
      replies: [{ error: 'rerank route unavailable' }],
    })
    await settle()
    const result = await searchCanary(service)
    expect(result.hits.map(hit => hit.id)).toEqual(['c', 'b', 'a'])
    expect(warnings).toContain('knowledge-base: search reranking failed: Error: rerank route unavailable')
  })

  it('keeps the keyword order and warns when the reply is not the required JSON', async () => {
    const { service, warnings } = await harness({
      config: withModel(),
      seed: WEAK,
      noSessionQuery: true,
      replies: ['a is best'],
    })
    await settle()
    const result = await searchCanary(service)
    expect(result.hits.map(hit => hit.id)).toEqual(['c', 'b', 'a'])
    expect(warnings).toEqual([expect.stringContaining('knowledge-base: search reranking failed: ')])
  })

  it('does not rerank without an organize model', async () => {
    const { service } = await harness({ seed: WEAK, noSessionQuery: true })
    await settle()
    const result = await searchCanary(service)
    expect(result.hits.map(hit => hit.id)).toEqual(['c', 'b', 'a'])
  })
})
