import { describe, expect, it } from 'vitest'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { searchEntries, searchScore, searchSnippet } from '../src/search.ts'
import { USER_SCOPE, type KnowledgeBaseScope } from '../src/scope.ts'
import type { KnowledgeBaseEntry } from '../src/types.ts'

/** One entry with quiet defaults the tests override per case. */
function entry(over: Partial<KnowledgeBaseEntry> = {}): KnowledgeBaseEntry {
  return {
    id: 'e1', title: 'Untitled', content: '', tags: [], aliases: [], category: 'other', categoryName: 'other',
    scope: USER_SCOPE, source: 'user', originSessionIds: [], confidence: 1, lastVerifiedAt: null, projectId: null,
    scopeReason: null, createdAt: 1, updatedAt: 1, ...over,
  }
}

/** Keyword-only ranking with a token-Jaccard conflict threshold below 1. */
const TOKEN_RANKING = {
  keywordWeight: 1,
  vectorWeight: 0,
  semanticThreshold: 1,
  conflictSimilarity: 0.4,
  similarities: undefined,
} as const

describe('searchScore', () => {
  it('weights title 3, tags 2, and content 1', () => {
    const score = searchScore(
      entry({ title: 'Postgres tips', tags: ['postgres'], content: 'postgres postgres' }),
      'postgres',
    )
    expect(score).toBe(7)
  })

  it('weights aliases like tags', () => {
    expect(searchScore(entry({ aliases: ['pgbouncer'] }), 'pgbouncer')).toBe(2)
    expect(searchScore(entry({ aliases: ['pgbouncer', 'pgbouncer'] }), 'pgbouncer')).toBe(4)
  })

  it('ranks an alias above the body it names nothing in', () => {
    const aliased = entry({ id: 'a', title: 'Pooler notes', aliases: ['PgBouncer'], updatedAt: 1 })
    const plain = entry({ id: 'b', title: 'Other notes', content: 'pgbouncer', updatedAt: 9 })
    const result = searchEntries([plain, aliased], 'pgbouncer', { allowedScopes: [USER_SCOPE] })
    expect(result.hits.map(hit => hit.id)).toEqual(['a', 'b'])
    expect(result.hits.map(hit => hit.score)).toEqual([2, 1])
  })

  it('matches case-insensitively and counts non-overlapping occurrences', () => {
    expect(searchScore(entry({ title: 'AAA' }), 'aa')).toBe(3)
  })

  it('scores zero without a needle, any match, or any text', () => {
    expect(searchScore(entry({ title: 'Deploy checklist' }), '')).toBe(0)
    expect(searchScore(entry(), 'missing')).toBe(0)
    expect(searchScore(entry({ title: '', content: '', tags: [] }), 'x')).toBe(0)
  })
})

describe('searchSnippet', () => {
  it('keeps 80 characters of context before the first match', () => {
    const snippet = searchSnippet('a'.repeat(100) + 'needle' + 'b'.repeat(300), 'needle')
    expect(snippet.length).toBe(200)
    expect(snippet.startsWith('a'.repeat(80) + 'needle')).toBe(true)
  })

  it('clamps the window start at zero', () => {
    const snippet = searchSnippet('needle' + 'x'.repeat(300), 'needle')
    expect(snippet.startsWith('needle')).toBe(true)
    expect(snippet.length).toBe(200)
  })

  it('falls back to the head without a match, a needle, or with short content', () => {
    expect(searchSnippet('no match here', 'needle')).toBe('no match here')
    expect(searchSnippet('', 'needle')).toBe('')
    expect(searchSnippet('short', '')).toBe('short')
  })
})

describe('searchEntries', () => {
  const projectW1: KnowledgeBaseScope = { kind: 'project', workspaceId: WorkspaceId('w1') }
  const projectW2: KnowledgeBaseScope = { kind: 'project', workspaceId: WorkspaceId('w2') }
  const entries = [
    entry({ id: 'u', title: 'Deploy checklist', updatedAt: 100 }),
    entry({ id: 'w1', title: 'Pg schema notes', scope: projectW1, updatedAt: 200 }),
    entry({ id: 'w2', title: 'Other project note', scope: projectW2, updatedAt: 300 }),
  ]

  it('filters to the allowed scopes', () => {
    const userOnly = searchEntries(entries, '', { allowedScopes: [USER_SCOPE] })
    expect(userOnly.total).toBe(1)
    expect(userOnly.hits.map(hit => hit.id)).toEqual(['u'])

    const userAndW1 = searchEntries(entries, '', { allowedScopes: [USER_SCOPE, projectW1] })
    expect(userAndW1.total).toBe(2)
    expect(userAndW1.hits.map(hit => hit.id)).toEqual(['w1', 'u'])
  })

  it('filters by category only when one is provided', () => {
    const categorized = [
      entry({ id: 'a', title: 'Op note', category: 'operation', updatedAt: 1 }),
      entry({ id: 'b', title: 'Ref note', category: 'reference', updatedAt: 2 }),
    ]
    const filtered = searchEntries(categorized, '', { allowedScopes: [USER_SCOPE], categories: ['reference'] })
    expect(filtered.hits.map(hit => hit.id)).toEqual(['b'])

    const unfiltered = searchEntries(categorized, '', { allowedScopes: [USER_SCOPE] })
    expect(unfiltered.total).toBe(2)
  })

  it('demotes rather than drops off-category entries once a weight is set', () => {
    const categorized = [
      entry({ id: 'a', title: 'Op note', category: 'operation', updatedAt: 1 }),
      entry({ id: 'b', title: 'Ref note', category: 'reference', updatedAt: 2 }),
    ]
    const weighted = searchEntries(categorized, '', {
      allowedScopes: [USER_SCOPE], categories: ['reference'], categoryWeight: 5,
    })
    expect(weighted.total).toBe(2)
    expect(weighted.hits.map(hit => hit.id)).toEqual(['b', 'a'])
    expect(weighted.hits.map(hit => hit.score)).toEqual([5, 0])
  })

  it('keeps every visible entry on an empty needle, newest first, at score zero', () => {
    const result = searchEntries(entries, '', { allowedScopes: [USER_SCOPE, projectW1, projectW2] })
    expect(result.hits.map(hit => hit.id)).toEqual(['w2', 'w1', 'u'])
    expect(result.hits.every(hit => hit.score === 0)).toBe(true)
  })

  it('drops zero-score entries on a non-empty needle', () => {
    const result = searchEntries(entries, 'deploy', { allowedScopes: [USER_SCOPE, projectW1, projectW2] })
    expect(result.hits.map(hit => hit.id)).toEqual(['u'])
  })

  it('applies the limit after ranking and reports the pre-limit total', () => {
    const many = [1, 2, 3].map(n => entry({ id: `m${n}`, title: `Deploy ${n}`, updatedAt: n }))
    const limited = searchEntries(many, 'deploy', { allowedScopes: [USER_SCOPE], limit: 2 })
    expect(limited.total).toBe(3)
    expect(limited.hits.map(hit => hit.id)).toEqual(['m3', 'm2'])

    const unlimited = searchEntries(many, 'deploy', { allowedScopes: [USER_SCOPE] })
    expect(unlimited.total).toBe(3)
    expect(unlimited.hits).toHaveLength(3)
  })
})

describe('conflict groups', () => {
  it('orders one subject by authority and flags the superseded rival', () => {
    const fresh = entry({ id: 'fresh', title: 'Canary window', confidence: 0.5, updatedAt: 9 })
    const confirmed = entry({ id: 'confirmed', title: 'Canary window', confidence: 0.75, updatedAt: 1 })
    const result = searchEntries([fresh, confirmed], 'canary', { allowedScopes: [USER_SCOPE] })
    expect(result.hits.map(hit => hit.id)).toEqual(['confirmed', 'fresh'])
    expect(result.hits.map(hit => hit.superseded)).toEqual([false, true])
  })

  it('breaks an equal-authority tie by recency', () => {
    const newer = entry({ id: 'newer', title: 'Rollback tag', confidence: 0.5, updatedAt: 90 })
    const older = entry({ id: 'older', title: 'Rollback tag', confidence: 0.5, updatedAt: 10 })
    const result = searchEntries([older, newer], 'rollback', { allowedScopes: [USER_SCOPE] })
    expect(result.hits.map(hit => hit.id)).toEqual(['newer', 'older'])
    expect(result.hits.map(hit => hit.superseded)).toEqual([false, true])
  })

  it('groups a same-subject paraphrase by shared tokens above the threshold', () => {
    const left = entry({ id: 'left', title: 'Pooler idle timeout', updatedAt: 5 })
    const right = entry({ id: 'right', title: 'Pooler idle window', updatedAt: 9 })
    const result = searchEntries([left, right], 'pooler', { allowedScopes: [USER_SCOPE] }, TOKEN_RANKING)
    expect(result.hits.map(hit => hit.id)).toEqual(['right', 'left'])
    expect(result.hits.map(hit => hit.superseded)).toEqual([false, true])
  })

  it('groups Chinese entries by character bigrams', () => {
    const left = entry({ id: 'left', title: '数据库连接池超时', updatedAt: 5 })
    const right = entry({ id: 'right', title: '数据库连接池配置', updatedAt: 9 })
    const result = searchEntries([left, right], '数据库', { allowedScopes: [USER_SCOPE] }, TOKEN_RANKING)
    expect(result.hits.map(hit => hit.id)).toEqual(['right', 'left'])
    expect(result.hits.map(hit => hit.superseded)).toEqual([false, true])
  })

  it('groups two entries that share a tag even when their titles differ', () => {
    const left = entry({ id: 'left', title: 'Alpha', tags: ['deploy'], updatedAt: 5 })
    const right = entry({ id: 'right', title: 'Beta', tags: ['deploy'], updatedAt: 9 })
    const result = searchEntries([left, right], '', { allowedScopes: [USER_SCOPE] })
    expect(result.hits.map(hit => hit.id)).toEqual(['right', 'left'])
    expect(result.hits.map(hit => hit.superseded)).toEqual([false, true])
  })

  it('never groups by tokens when the threshold is above one', () => {
    const left = entry({ id: 'left', title: 'Pooler idle timeout', updatedAt: 5 })
    const right = entry({ id: 'right', title: 'Pooler idle window', updatedAt: 9 })
    const result = searchEntries(
      [left, right],
      'pooler',
      { allowedScopes: [USER_SCOPE] },
      { ...TOKEN_RANKING, conflictSimilarity: 2 },
    )
    expect(result.hits.every(hit => !hit.superseded)).toBe(true)
  })

  it('does not group two entries whose titles hold no tokens', () => {
    const left = entry({ id: 'left', title: '!!!', updatedAt: 5 })
    const right = entry({ id: 'right', title: '???', updatedAt: 9 })
    const result = searchEntries([left, right], '', { allowedScopes: [USER_SCOPE] }, TOKEN_RANKING)
    expect(result.hits.every(hit => !hit.superseded)).toBe(true)
  })

  it('leaves same-subject entries in different scopes unflagged', () => {
    const projectW1: KnowledgeBaseScope = { kind: 'project', workspaceId: WorkspaceId('w1') }
    const here = entry({ id: 'here', title: 'Deploy checklist', updatedAt: 1 })
    const there = entry({ id: 'there', title: 'Deploy checklist', scope: projectW1, updatedAt: 9 })
    const result = searchEntries([here, there], 'deploy', { allowedScopes: [USER_SCOPE, projectW1] })
    expect(result.hits.every(hit => !hit.superseded)).toBe(true)
  })
})
