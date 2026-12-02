import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { EmbeddingModel, EmbeddingVector } from '@deepseek-ai/dsh-embedding'
import {
  duplicateGroups,
  embeddingContentHash,
  embeddingInput,
  embeddingIsStale,
  embeddingRow,
  querySimilarities,
} from '../src/embedding.ts'
import { USER_SCOPE } from '../src/scope.ts'
import {
  entrySeed,
  FAKE_EMBEDDING_MAX_INPUT_CHARS,
  harness,
  settle,
  type KnowledgeBaseEmbeddingSeed,
  type KnowledgeBaseHarness,
  type KnowledgeBaseSeed,
} from './harness.ts'
import type { StoredKnowledgeBaseEmbedding, StoredKnowledgeBaseEntry } from '../src/storage.ts'

/** Model identity the fake provider reports; rows seeded below match it. */
const MODEL: EmbeddingModel = {
  name: 'fake-bge',
  revision: 'rev-1',
  dimensions: 3,
  license: 'MIT',
  quantized: false,
}

/** Longest embedding input the fake provider accepts. */
const MAX_INPUT = FAKE_EMBEDDING_MAX_INPUT_CHARS

/** Query vector for every search test: cosine with `unit(s)` is exactly `s`. */
const QUERY_AXIS: EmbeddingVector = [1, 0, 0]

/**
 * Unit vector in the query's plane at cosine `s` from {@link QUERY_AXIS}. These
 * inputs reproduce `s` exactly in IEEE-754, so threshold assertions are not
 * floating-point luck.
 */
function unit(s: number): EmbeddingVector {
  return [s, Math.sqrt(1 - s * s), 0]
}

/** Vector orthogonal to {@link QUERY_AXIS} and to every {@link unit} vector. */
const AXIS_Z: EmbeddingVector = [0, 0, 1]

/** Full query phrase; only an entry carrying this exact phrase scores keywords. */
const QUERY = 'why did the pooler drop'

/** Literal-matching entry shared by the ranking tests. */
const LITERAL = {
  id: 'literal',
  title: 'Why did the pooler drop during deploys',
  content: 'Notes about the incident.',
}

/** Paraphrase entry with no literal overlap with {@link QUERY}. */
const PARAPHRASE = {
  id: 'paraphrase',
  title: 'Proxy idle timeout',
  content: 'Idle connections are closed after five quiet minutes.',
}

/** One entry plus the vector its row should carry. */
interface VectorSpec {
  readonly id: string
  readonly title: string
  readonly content: string
  readonly vector: EmbeddingVector
  /** Stored scope string; absent means the user scope. */
  readonly scope?: string
  /** Category id; absent means the seeded default. */
  readonly category?: string
}

/** Row that matches `entry`'s current text, so a startup pass skips it. */
function rowOf(entry: StoredKnowledgeBaseEntry, vector: EmbeddingVector): StoredKnowledgeBaseEmbedding {
  return embeddingRow(
    { id: entry.id, contentHash: embeddingContentHash(embeddingInput(entry, MAX_INPUT)) },
    MODEL,
    vector,
    7,
  )
}

/** Split specs into entry rows and the embedding rows that match them. */
function vectorFixture(specs: readonly VectorSpec[]) {
  const seed: KnowledgeBaseSeed[] = []
  const seedEmbeddings: KnowledgeBaseEmbeddingSeed[] = []
  for (const spec of specs) {
    const entry = entrySeed({
      id: spec.id,
      title: spec.title,
      content: spec.content,
      ...(spec.category === undefined ? {} : { category: spec.category }),
      ...(spec.scope === undefined ? {} : { scope: spec.scope }),
    })
    seed.push([entry.id, entry])
    seedEmbeddings.push([entry.id, rowOf(entry, spec.vector)])
  }
  return { seed, seedEmbeddings }
}

/** Seed tuple for one entry, keyed by its id. */
function entrySeedRow(entry: StoredKnowledgeBaseEntry): KnowledgeBaseSeed {
  return [entry.id, entry]
}

/** Rows keyed by entry id, as the service reads them. */
function rowMap(rows: readonly KnowledgeBaseEmbeddingSeed[]): Map<string, StoredKnowledgeBaseEmbedding> {
  return new Map(rows.map(([key, row]) => [key, row]))
}

/**
 * Warnings the embedding path produced. The service warns about other things at
 * startup, so a semantic test cannot assert the whole log.
 * @param scope - Harness whose warnings to read.
 * @returns Only the messages that concern the embedding path.
 */
function embeddingWarnings(scope: KnowledgeBaseHarness): string[] {
  return scope.warnings.filter(text => text.includes('embed'))
}

/** A provider that maps {@link QUERY} to its axis vector and nothing else. */
const QUERY_ONLY = { vectors: { [QUERY]: QUERY_AXIS } }

describe('embedding input, rows, and staleness', () => {
  it('embeds the title and body as one text', () => {
    expect(embeddingInput({ title: 'Pooler rule', content: 'Retry twice.' }, MAX_INPUT)).toBe('Pooler rule\nRetry twice.')
  })

  it('cuts the text to the provider input limit without splitting a surrogate pair', () => {
    expect(embeddingInput({ title: 'T', content: 'abcdef' }, 4)).toBe('T\nab')
    expect(embeddingInput({ title: 'T', content: '😀' }, 3)).toBe('T\n')
  })

  it('digests that text with sha256 and notices a one-character edit', () => {
    const text = embeddingInput({ title: 'Pooler rule', content: 'Retry twice.' }, MAX_INPUT)
    expect(embeddingContentHash(text)).toBe(createHash('sha256').update(text, 'utf8').digest('hex'))
    expect(embeddingContentHash(`${text}!`)).not.toBe(embeddingContentHash(text))
  })

  it('records the model identity beside a copied vector', () => {
    const source: number[] = [1, 0, 0]
    const row = embeddingRow({ id: 'e1', contentHash: 'hash-1' }, MODEL, source, 1234)
    source[0] = 9
    expect(row).toEqual({
      entryId: 'e1',
      model: 'fake-bge',
      revision: 'rev-1',
      license: 'MIT',
      dimensions: 3,
      vector: [1, 0, 0],
      contentHash: 'hash-1',
      embeddedAt: 1234,
    })
  })

  it('recomputes only on a changed text, model, revision, or dimensionality', () => {
    const entry = entrySeed({ id: 'e1', title: 'Pooler rule', content: 'Retry twice.' })
    const current = rowOf(entry, QUERY_AXIS)
    expect(embeddingIsStale(current, MODEL, current.contentHash)).toBe(false)
    expect(embeddingIsStale(current, MODEL, 'other-hash')).toBe(true)
    expect(embeddingIsStale(current, { ...MODEL, name: 'other-model' }, current.contentHash)).toBe(true)
    expect(embeddingIsStale(current, { ...MODEL, revision: 'rev-2' }, current.contentHash)).toBe(true)
    expect(embeddingIsStale(current, { ...MODEL, dimensions: 2 }, current.contentHash)).toBe(true)
  })
})

describe('query similarities', () => {
  it('scores only the entries with a current row', () => {
    const near = entrySeed({ id: 'near', title: 'A', content: 'a' })
    const missing = entrySeed({ id: 'no-row', title: 'B', content: 'b' })
    const stale = entrySeed({ id: 'stale', title: 'C', content: 'c' })
    const opposed = entrySeed({ id: 'opposed', title: 'D', content: 'd' })
    const misshapen = entrySeed({ id: 'misshapen', title: 'E', content: 'e' })
    const rows = rowMap([
      [near.id, rowOf(near, unit(0.8))],
      [stale.id, { ...rowOf(stale, unit(0.9)), revision: 'rev-0' }],
      [opposed.id, rowOf(opposed, [-1, 0, 0])],
      [misshapen.id, { ...rowOf(misshapen, unit(0.9)), vector: [0.9, 0.1] }],
    ])
    const similarities = querySimilarities(
      QUERY_AXIS,
      [near, missing, stale, opposed, misshapen],
      rows,
      MODEL,
      MAX_INPUT,
    )
    expect([...similarities.keys()]).toEqual(['near', 'opposed'])
    expect(similarities.get('near')).toBe(0.8)
    expect(similarities.get('opposed')).toBe(0)
  })
})

describe('duplicate groups', () => {
  it('pairs same-scope rows above the threshold and ignores the rest', () => {
    const first = entrySeed({ id: 'e1', title: 'Pooler', content: 'one' })
    const second = entrySeed({ id: 'e2', title: 'Proxy', content: 'two' })
    const otherScope = entrySeed({ id: 'e3', title: 'Pooler', content: 'three', scope: 'project:w1' })
    const weak = entrySeed({ id: 'e4', title: 'Other', content: 'four' })
    const rows = rowMap([
      [first.id, rowOf(first, QUERY_AXIS)],
      [second.id, rowOf(second, unit(0.8))],
      [otherScope.id, rowOf(otherScope, unit(0.8))],
      [weak.id, rowOf(weak, AXIS_Z)],
    ])
    expect(duplicateGroups([first, second, otherScope, weak], rows, 0.7, 55)).toEqual([
      {
        entries: [
          { id: 'e1', title: 'Pooler', scope: USER_SCOPE },
          { id: 'e2', title: 'Proxy', scope: USER_SCOPE },
        ],
        similarity: 0.8,
        generatedAt: 55,
      },
    ])
  })

  it('orders groups by similarity', () => {
    const axis = entrySeed({ id: 'e1', title: 'A', content: 'a' })
    const close = entrySeed({ id: 'e2', title: 'B', content: 'b' })
    const closer = entrySeed({ id: 'e3', title: 'C', content: 'c' })
    const rows = rowMap([
      [axis.id, rowOf(axis, QUERY_AXIS)],
      [close.id, rowOf(close, unit(0.8))],
      [closer.id, rowOf(closer, unit(0.95))],
    ])
    const similarities = duplicateGroups([axis, close, closer], rows, 0.7, 1).map(group => group.similarity)
    expect(similarities).toEqual([...similarities].sort((left, right) => right - left))
    expect(similarities[0]).toBe(0.95)
  })

  it('leaves incomparable and unvectorized entries out', () => {
    const left = entrySeed({ id: 'e1', title: 'A', content: 'a' })
    const right = entrySeed({ id: 'e2', title: 'B', content: 'b' })
    const unvectorized = entrySeed({ id: 'e3', title: 'C', content: 'c' })
    const rows = rowMap([
      [left.id, rowOf(left, QUERY_AXIS)],
      [right.id, { ...rowOf(right, unit(0.9)), model: 'other-model' }],
    ])
    expect(duplicateGroups([left, right, unvectorized], rows, 0.7, 1)).toEqual([])
  })

  it('skips a pair whose vectors have different lengths', () => {
    const left = entrySeed({ id: 'e1', title: 'A', content: 'a' })
    const right = entrySeed({ id: 'e2', title: 'B', content: 'b' })
    const rows = rowMap([
      [left.id, rowOf(left, QUERY_AXIS)],
      [right.id, { ...rowOf(right, unit(0.9)), dimensions: 2, vector: unit(0.9).slice(0, 2) }],
    ])
    expect(duplicateGroups([left, right], rows, 0.7, 1)).toEqual([])
  })
})

describe('semantic search', () => {
  it('reaches a paraphrase the keywords miss, and only reaches it with a provider', async () => {
    const { seed, seedEmbeddings } = vectorFixture([{ ...PARAPHRASE, vector: unit(0.8) }])
    const withModel = await harness({ seed, seedEmbeddings, embedding: QUERY_ONLY, noSessionQuery: true })
    const semantic = await withModel.service.search(QUERY, { allowedScopes: [USER_SCOPE] })
    expect(semantic).toEqual({
      hits: [
        {
          id: 'paraphrase',
          title: PARAPHRASE.title,
          scope: USER_SCOPE,
          category: 'other',
          categoryName: 'other',
          snippet: PARAPHRASE.content,
          updatedAt: 0,
          superseded: false,
          score: 0.8,
        },
      ],
      total: 1,
    })

    const withoutModel = await harness({ seed, seedEmbeddings, noSessionQuery: true })
    expect(await withoutModel.service.search(QUERY, { allowedScopes: [USER_SCOPE] }))
      .toEqual({ hits: [], total: 0 })
    expect(embeddingWarnings(withoutModel)).toEqual([])
  })

  it('keeps literal evidence above a closer paraphrase', async () => {
    const { seed, seedEmbeddings } = vectorFixture([
      { ...LITERAL, vector: unit(0.4) },
      { ...PARAPHRASE, vector: unit(0.9) },
    ])
    const scope = await harness({ seed, seedEmbeddings, embedding: QUERY_ONLY, noSessionQuery: true })
    const hits = await scope.service.search(QUERY, { allowedScopes: [USER_SCOPE] })
    expect(hits.hits.map(hit => hit.id)).toEqual(['literal', 'paraphrase'])
    expect(hits.hits[0]?.score).toBeCloseTo(3.4, 10)
    expect(hits.hits[1]?.score).toBe(0.9)
  })

  it('drops a paraphrase below the threshold and keeps one at it', async () => {
    const { seed, seedEmbeddings } = vectorFixture([
      { id: 'at-threshold', title: 'Proxy close', content: 'one', vector: unit(0.7) },
      { id: 'below-threshold', title: 'Idle timeout', content: 'two', vector: unit(0.69) },
    ])
    const strict = await harness({ seed, seedEmbeddings, embedding: QUERY_ONLY, noSessionQuery: true })
    expect((await strict.service.search(QUERY, { allowedScopes: [USER_SCOPE] })).hits.map(hit => hit.id))
      .toEqual(['at-threshold'])

    const loose = await harness({
      config: { semanticThreshold: 0.65 },
      seed,
      seedEmbeddings,
      embedding: QUERY_ONLY,
      noSessionQuery: true,
    })
    expect((await loose.service.search(QUERY, { allowedScopes: [USER_SCOPE] })).hits.map(hit => hit.id))
      .toEqual(['at-threshold', 'below-threshold'])
  })

  it('ranks on cosine alone when keyword evidence is weighted to zero', async () => {
    const { seed, seedEmbeddings } = vectorFixture([
      { ...LITERAL, vector: unit(0.4) },
      { ...PARAPHRASE, vector: unit(0.9) },
    ])
    const pure = await harness({
      config: { keywordWeight: 0 },
      seed,
      seedEmbeddings,
      embedding: QUERY_ONLY,
      noSessionQuery: true,
    })
    const hits = await pure.service.search(QUERY, { allowedScopes: [USER_SCOPE] })
    expect(hits.hits.map(hit => hit.id)).toEqual(['paraphrase', 'literal'])
    expect(hits.hits[0]?.score).toBe(0.9)
    expect(hits.hits[1]?.score).toBe(0.4)
  })

  it('falls back to the keyword order byte for byte when the vector weight is zero', async () => {
    const { seed, seedEmbeddings } = vectorFixture([
      { ...LITERAL, vector: unit(0.9) },
      { ...PARAPHRASE, vector: unit(0.8) },
    ])
    const withoutModel = await harness({ seed, seedEmbeddings, noSessionQuery: true })
    const disabled = await harness({
      config: { vectorWeight: 0 },
      seed,
      seedEmbeddings,
      embedding: QUERY_ONLY,
      noSessionQuery: true,
    })
    const options = { allowedScopes: [USER_SCOPE] }
    expect(await disabled.service.search(QUERY, options))
      .toEqual(await withoutModel.service.search(QUERY, options))
    expect(disabled.embedding?.calls).toEqual([])
  })

  it('does not embed while the model is absent or failed', async () => {
    const specs: readonly VectorSpec[] = [{ ...LITERAL, vector: unit(0.9) }]
    for (const state of ['absent', 'failed'] as const) {
      const status = state === 'failed' ? { state, reason: 'no onnxruntime' } : { state }
      const mounted = await harness({
        seed: vectorFixture(specs).seed,
        embedding: { status, ...QUERY_ONLY },
        noSessionQuery: true,
      })
      const hits = await mounted.service.search(QUERY, { allowedScopes: [USER_SCOPE] })
      expect(hits.hits.map(hit => hit.id)).toEqual(['literal'])
      expect(mounted.embedding?.calls).toEqual([])
      expect(embeddingWarnings(mounted)).toEqual([])
      expect(await mounted.readTable('embeddings')).toEqual({})
    }
  })

  it('backfills through a pending provider, whose embed joins the download in flight', async () => {
    const entry = entrySeed({ ...LITERAL })
    const scope = await harness({
      seed: [entrySeedRow(entry)],
      embedding: {
        status: { state: 'pending', step: 'downloading weights' },
        vectors: { [embeddingInput(entry, MAX_INPUT)]: unit(0.9) },
      },
      noSessionQuery: true,
    })
    await settle()
    expect(scope.embedding?.calls.map(call => call.texts)).toEqual([[embeddingInput(entry, MAX_INPUT)]])
    expect(Object.keys(await scope.readTable('embeddings'))).toEqual(['literal'])
  })

  it('keeps the keyword order and warns once when the provider rejects', async () => {
    const { seed, seedEmbeddings } = vectorFixture([
      { ...LITERAL, vector: unit(0.9) },
      { ...PARAPHRASE, vector: unit(0.8) },
    ])
    const broken = await harness({
      seed,
      seedEmbeddings,
      embedding: { outcomes: [{ error: 'weights unreadable' }], ...QUERY_ONLY },
      noSessionQuery: true,
    })
    const hits = await broken.service.search(QUERY, { allowedScopes: [USER_SCOPE] })
    expect(hits.hits.map(hit => hit.id)).toEqual(['literal'])
    expect(embeddingWarnings(broken)).toEqual(['knowledge-base: query embedding failed: Error: weights unreadable'])
  })

  it('treats a reply without a vector as no semantic signal', async () => {
    const { seed, seedEmbeddings } = vectorFixture([{ ...LITERAL, vector: unit(0.9) }])
    const empty = await harness({
      seed,
      seedEmbeddings,
      embedding: { outcomes: [{ vectors: [] }], ...QUERY_ONLY },
      noSessionQuery: true,
    })
    const hits = await empty.service.search(QUERY, { allowedScopes: [USER_SCOPE] })
    expect(hits.hits.map(hit => hit.id)).toEqual(['literal'])
    expect(embeddingWarnings(empty)).toEqual(['knowledge-base: query embedding returned no vector'])
  })

  it('never embeds an empty query', async () => {
    const { seed, seedEmbeddings } = vectorFixture([{ id: 'e1', title: 'Any', content: 'text', vector: unit(0.9) }])
    const scope = await harness({ seed, seedEmbeddings, embedding: QUERY_ONLY, noSessionQuery: true })
    const all = await scope.service.search('', { allowedScopes: [USER_SCOPE] })
    expect(all.hits.map(hit => hit.id)).toEqual(['e1'])
    expect(all.hits[0]?.score).toBe(0)
    expect(scope.embedding?.calls).toEqual([])
  })

  it('lets a named category outrank a closer paraphrase', async () => {
    const { seed, seedEmbeddings } = vectorFixture([
      { id: 'named', title: 'Pooler runbook', content: 'one', vector: unit(0.6), category: 'reference' },
      { id: 'other', title: 'Proxy close', content: 'two', vector: unit(0.95), category: 'preference' },
    ])
    const scope = await harness({ seed, seedEmbeddings, embedding: QUERY_ONLY, noSessionQuery: true })
    const hits = await scope.service.search(QUERY, {
      allowedScopes: [USER_SCOPE],
      categories: ['reference'],
      categoryWeight: 10,
    })
    expect(hits.hits.map(hit => hit.id)).toEqual(['named', 'other'])
    expect(hits.total).toBe(2)
  })
})

describe('backfill and the write path', () => {
  it('writes one row per entry at startup and nothing on a second pass', async () => {
    const specs: readonly VectorSpec[] = [
      { id: 'e1', title: 'Pooler rule', content: 'Retry twice.', vector: unit(0.9) },
      { id: 'e2', title: 'Deploy order', content: 'Migrate first.', vector: unit(0.85) },
    ]
    const scope = await harness({
      seed: specs.map(spec => entrySeedRow(entrySeed({ id: spec.id, title: spec.title, content: spec.content }))),
      embedding: {
        vectors: Object.fromEntries(specs.map(spec => [
          embeddingInput({ title: spec.title, content: spec.content }, MAX_INPUT),
          spec.vector,
        ])),
      },
      noSessionQuery: true,
    })
    await settle()
    const rows = await scope.readTable<StoredKnowledgeBaseEmbedding>('embeddings')
    expect(Object.keys(rows).sort()).toEqual(['e1', 'e2'])
    const first = rows.e1
    expect(first).toBeDefined()
    expect(first && { ...first, embeddedAt: 0 }).toEqual({
      entryId: 'e1',
      model: 'fake-bge',
      revision: 'rev-1',
      license: 'MIT',
      dimensions: 3,
      vector: unit(0.9),
      contentHash: embeddingContentHash(embeddingInput({ title: 'Pooler rule', content: 'Retry twice.' }, MAX_INPUT)),
      embeddedAt: 0,
    })
    expect(first?.embeddedAt).toBeGreaterThan(0)
    expect(scope.embedding?.calls.map(call => call.texts)).toEqual([
      specs.map(spec => embeddingInput({ title: spec.title, content: spec.content }, MAX_INPUT)),
    ])

    const organized = await scope.service.organize()
    expect(organized.entriesCreated).toBe(0)
    expect(scope.embedding?.calls.length).toBe(1)
    expect(await scope.readTable('embeddings')).toEqual(rows)
  })

  it('still backfills when the startup capture pass fails', async () => {
    const entry = entrySeed({ ...LITERAL })
    const scope = await harness({
      config: { provider: 'p', model: 'm' },
      seed: [entrySeedRow(entry)],
      sessionListFails: true,
      embedding: { vectors: { [embeddingInput(entry, MAX_INPUT)]: unit(0.9) } },
    })
    await settle()
    expect(scope.warnings.some(text => text.includes('automatic organization failed'))).toBe(true)
    expect(Object.keys(await scope.readTable('embeddings'))).toEqual(['literal'])
  })

  it('logs a startup backfill that could not write its rows', async () => {
    const entry = entrySeed({ ...LITERAL })
    const scope = await harness({
      seed: [entrySeedRow(entry)],
      noSessionQuery: true,
      failWritesAfterSeed: 1,
      embedding: { vectors: { [embeddingInput(entry, MAX_INPUT)]: unit(0.9) } },
    })
    await settle()
    expect(scope.warnings.join('\n')).toContain(
      'automatic embedding backfill failed: Error: injected write failure',
    )
  })

  it('batches a large index into fixed-size calls', async () => {
    const specs: readonly VectorSpec[] = Array.from({ length: 17 }, (_unused, index) => ({
      id: `e${index}`,
      title: `Rule ${index}`,
      content: `Body ${index}`,
      vector: unit(0.9),
    }))
    const scope = await harness({
      seed: specs.map(spec => entrySeedRow(entrySeed({ id: spec.id, title: spec.title, content: spec.content }))),
      embedding: { vectors: {} },
      noSessionQuery: true,
    })
    await settle()
    expect(scope.embedding?.calls.map(call => call.texts.length)).toEqual([16, 1])
    expect(Object.keys(await scope.readTable('embeddings'))).toHaveLength(17)
  })

  it('re-embeds an edited entry once and leaves its neighbours alone', async () => {
    const { seed, seedEmbeddings } = vectorFixture([
      { id: 'e1', title: 'Pooler rule', content: 'Retry twice.', vector: unit(0.9) },
      { id: 'e2', title: 'Deploy order', content: 'Migrate first.', vector: unit(0.85) },
    ])
    const scope = await harness({ seed, seedEmbeddings, embedding: QUERY_ONLY, noSessionQuery: true })
    // Let the startup backfill finish before editing, so the only call is the edit's own.
    await settle()
    const updated = await scope.service.update({
      id: 'e1',
      title: 'Pooler rule',
      content: 'Retry three times.',
      tags: [],
    })
    expect(updated.ok).toBe(true)
    expect(scope.embedding?.calls.map(call => call.texts)).toEqual([[
      embeddingInput({ title: 'Pooler rule', content: 'Retry three times.' }, MAX_INPUT),
    ]])
    const rows = await scope.readTable<StoredKnowledgeBaseEmbedding>('embeddings')
    expect(rows.e1?.contentHash).toBe(
      embeddingContentHash(embeddingInput({ title: 'Pooler rule', content: 'Retry three times.' }, MAX_INPUT)),
    )
    expect(rows.e2?.contentHash).toBe(seedEmbeddings[1]?.[1].contentHash)
  })

  it('re-embeds every entry when the model name, revision, or dimensions change', async () => {
    const staleRows = [{ model: 'other-model' }, { revision: 'rev-2' }, { dimensions: 2 }] as const
    for (const stamped of staleRows) {
      const entry = entrySeed({ id: 'e1', title: 'Pooler rule', content: 'Retry twice.' })
      const scope = await harness({
        seed: [entrySeedRow(entry)],
        seedEmbeddings: [[entry.id, { ...rowOf(entry, unit(0.9)), ...stamped }]],
        embedding: { vectors: { [embeddingInput(entry, MAX_INPUT)]: unit(0.9) } },
        noSessionQuery: true,
      })
      await settle()
      expect(scope.embedding?.calls.length).toBe(1)
      const rows = await scope.readTable<StoredKnowledgeBaseEmbedding>('embeddings')
      expect(rows.e1?.model).toBe(MODEL.name)
      expect(rows.e1?.revision).toBe(MODEL.revision)
      expect(rows.e1?.dimensions).toBe(MODEL.dimensions)
    }
  })

  it('skips the pass and stays quiet when no provider is mounted', async () => {
    const scope = await harness({
      seed: [entrySeedRow(entrySeed({ id: 'e1', title: 'Pooler rule', content: 'Retry twice.' }))],
      noSessionQuery: true,
    })
    await settle()
    expect(await scope.readTable('embeddings')).toEqual({})
    expect(embeddingWarnings(scope)).toEqual([])
  })

  it('writes nothing when a batch call rejects', async () => {
    const scope = await harness({
      seed: [entrySeedRow(entrySeed({ id: 'e1', title: 'Pooler rule', content: 'Retry twice.' }))],
      embedding: { outcomes: [{ error: 'weights missing' }] },
      noSessionQuery: true,
    })
    await settle()
    expect(await scope.readTable('embeddings')).toEqual({})
    expect(embeddingWarnings(scope)).toEqual([
      'knowledge-base: embedding 1 entries failed: Error: weights missing',
    ])
  })

  it('leaves a fresh row alone when a write does not change the embedded text', async () => {
    const entry = entrySeed({ id: 'e1', title: 'Pooler rule', content: 'Retry twice.' })
    const scope = await harness({
      seed: [entrySeedRow(entry)],
      seedEmbeddings: [[entry.id, rowOf(entry, QUERY_AXIS)]],
      embedding: QUERY_ONLY,
      noSessionQuery: true,
    })
    await settle()
    const updated = await scope.service.update({
      id: 'e1', title: 'Pooler rule', content: 'Retry twice.', tags: ['incident'],
    })
    if (!updated.ok || updated.entry === undefined) throw new Error('update should succeed')
    expect(scope.embedding?.calls).toEqual([])
    expect(Object.keys(await scope.readTable('embeddings'))).toEqual(['e1'])
  })

  it('embeds a created entry without a prior row', async () => {
    const scope = await harness({ embedding: { vectors: {} }, noSessionQuery: true })
    const created = await scope.service.create({ title: 'Pooler rule', content: 'Retry twice.', tags: [] })
    if (!created.ok || created.entry === undefined) throw new Error('create should succeed')
    const id = created.entry.id
    expect(Object.keys(await scope.readTable('embeddings'))).toEqual([id])
    expect((await scope.service.removeEntry({ id })).ok).toBe(true)
    expect(await scope.readTable('embeddings')).toEqual({})
  })

  it('removes the duplicate row when organization merges two identical entries', async () => {
    const older = entrySeed({ id: 'older', title: 'Pooler rule', content: 'Retry twice.', updatedAt: 0 })
    const twin = entrySeed({ id: 'twin', title: 'Pooler rule', content: 'Retry twice.', updatedAt: 5 })
    const scope = await harness({
      seed: [entrySeedRow(older), entrySeedRow(twin)],
      seedEmbeddings: [[older.id, rowOf(older, QUERY_AXIS)], [twin.id, rowOf(twin, QUERY_AXIS)]],
      embedding: { vectors: {} },
      noSessionQuery: true,
    })
    await settle()
    expect(Object.keys(await scope.readTable('embeddings'))).toEqual(['twin'])
    expect((await scope.service.list()).entries.map(entry => entry.id)).toEqual(['twin'])
    expect(scope.embedding?.calls).toEqual([])
    expect((await scope.service.organize()).duplicatesRemoved).toBe(0)
  })

  it('leaves the index untouched when a batch reply is short', async () => {
    const scope = await harness({
      seed: [entrySeedRow(entrySeed({ id: 'e1', title: 'Pooler rule', content: 'Retry twice.' }))],
      embedding: { outcomes: [{ vectors: [] }] },
      noSessionQuery: true,
    })
    await settle()
    expect(await scope.readTable('embeddings')).toEqual({})
    expect(embeddingWarnings(scope)).toEqual([
      'knowledge-base: embedding returned 0 vectors for 1 entries',
    ])
  })

  it('refuses a vector whose length disagrees with the model it came from', async () => {
    const scope = await harness({
      seed: [entrySeedRow(entrySeed({ id: 'e1', title: 'Pooler rule', content: 'Retry twice.' }))],
      embedding: { outcomes: [{ vectors: [[1, 0]] }] },
      noSessionQuery: true,
    })
    await settle()
    expect(await scope.readTable('embeddings')).toEqual({})
    expect(embeddingWarnings(scope)).toEqual([
      'knowledge-base: e1 embedded at 2 dimensions, expected 3 from fake-bge',
    ])
  })
})

describe('near-duplicate suggestions', () => {
  it('groups a same-scope pair, reports its similarity, and deletes nothing', async () => {
    const { seed, seedEmbeddings } = vectorFixture([
      { id: 'e1', title: 'Pooler runbook', content: 'one', vector: QUERY_AXIS },
      { id: 'e2', title: 'Proxy idle timeout', content: 'two', vector: unit(0.8) },
      { id: 'e3', title: 'Pooler runbook copy', content: 'three', vector: unit(0.8), scope: 'project:w1' },
      { id: 'e4', title: 'Deploy order', content: 'four', vector: AXIS_Z, scope: 'project:w1' },
    ])
    const scope = await harness({ seed, seedEmbeddings, embedding: QUERY_ONLY, noSessionQuery: true })
    const groups = await scope.service.findDuplicates()
    expect(groups.map(group => group.entries.map(entry => entry.id))).toEqual([['e1', 'e2']])
    const group = groups[0]
    expect(group && { ...group, generatedAt: 0 }).toEqual({
      entries: [
        { id: 'e1', title: 'Pooler runbook', scope: USER_SCOPE },
        { id: 'e2', title: 'Proxy idle timeout', scope: USER_SCOPE },
      ],
      similarity: 0.8,
      generatedAt: 0,
    })
    expect(group?.generatedAt).toBeGreaterThan(0)
    expect((await scope.service.list()).entries.map(entry => entry.id).sort())
      .toEqual(['e1', 'e2', 'e3', 'e4'])
    expect(scope.embedding?.calls).toEqual([])
  })

  it('answers with nothing when the index has no rows', async () => {
    const scope = await harness({
      seed: [entrySeedRow(entrySeed({ id: 'e1', title: 'Pooler rule', content: 'Retry twice.' }))],
      noSessionQuery: true,
    })
    expect(await scope.service.findDuplicates()).toEqual([])
  })

  it('keeps project vectors out of a user-only search', async () => {
    const { seed, seedEmbeddings } = vectorFixture([
      { id: 'e1', title: 'Pooler runbook', content: 'one', vector: unit(0.8), scope: 'project:w1' },
      { id: 'e2', title: 'Proxy idle timeout', content: 'two', vector: unit(0.9), scope: 'project:w1' },
    ])
    const scope = await harness({ seed, seedEmbeddings, embedding: QUERY_ONLY, noSessionQuery: true })
    expect((await scope.service.search(QUERY, { allowedScopes: [USER_SCOPE] })).hits).toEqual([])
    const project = await scope.service.search(QUERY, {
      allowedScopes: [{ kind: 'project', workspaceId: WorkspaceId('w1') }],
    })
    expect(project.hits.map(hit => hit.id)).toEqual(['e2', 'e1'])
    expect(project.hits[0]?.score).toBe(0.9)
  })
})
