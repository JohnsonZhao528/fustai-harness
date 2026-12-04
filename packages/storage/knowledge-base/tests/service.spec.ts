/** Knowledge base service behavior over real domain storage and scripted stubs. */
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Config } from '../src/index.ts'
import { MAX_CATEGORY_NAME_LENGTH, SEEDED_KNOWLEDGE_BASE_CATEGORIES } from '../src/categories.ts'
import {
  OMISSION_MARKER,
  composeInput,
  headTail,
  parseJsonObject,
  renderInventory,
} from '../src/organize.ts'
import { entrySeed, harness, settle } from './harness.ts'
import type { FakeSessionEvent } from './harness.ts'

afterEach(() => { vi.useRealTimers() })

/** Organize model config that enables capture, with per-test overrides. */
function withModel(extra: Partial<Config> = {}): Partial<Config> {
  return { provider: 'p', model: 'm', ...extra }
}

/** One conversation that clears the default 200-character capture floor. */
function conversation(subject: string): Extract<FakeSessionEvent, { text: string }>[] {
  const detail = ' The canary stays live for two hours and every rollout is checked against the freeze window.'
  return [
    { type: 'user', text: `${subject}.${detail}` },
    { type: 'assistant', text: `Recorded: ${subject}.${detail}` },
  ]
}

/** A capture reply that stores `items`. */
function remembers(...items: readonly object[]): string {
  return JSON.stringify({ remember: true, items })
}

/** One item the capture model returns, with every field its schema requires. */
function capturedItem(slot: string, title: string, extra: object = {}): object {
  return {
    slot,
    title,
    content: `${title} is the rule for this project.`,
    category: 'project',
    tags: [],
    aliases: [],
    kind: 'project-fact',
    scope: 'project',
    scopeReason: 'A repository convention that only applies to this project.',
    ...extra,
  }
}

/** Entry titles in a stable order, so equal `updatedAt` stamps cannot reorder a result. */
function titles(entries: readonly { title: string }[]): readonly string[] {
  return entries.map(entry => entry.title).sort()
}

describe('conversation capture', () => {
  it('captures durable facts from a conversation through the capture model', async () => {
    const { service, setSession, modelCalls } = await harness({
      config: withModel(),
      replies: [remembers(capturedItem('canary', 'Canary freeze window', { tags: ['deploy'] }))],
    })
    setSession({ id: 's1', title: 'Canary rollout', events: conversation('Canary rollout window') })
    expect(await service.captureNow({})).toMatchObject({
      captured: 1, created: 1, unchanged: 0, skipped: [], deferred: 0, failed: 0,
    })
    expect(modelCalls).toHaveLength(1)
    expect(modelCalls[0]!.system).toContain('You maintain a long-term memory shared by later sessions')
    expect(modelCalls[0]!.input).toContain('Conversation title: Canary rollout')
    expect(modelCalls[0]!.input).toContain('Already captured from this conversation: none')
    expect(modelCalls[0]!.input).toContain('User: Canary rollout window.')
    const { entries, categories } = await service.list()
    expect(entries).toMatchObject([{
      title: 'Canary freeze window',
      content: 'Canary freeze window is the rule for this project.',
      tags: ['conversation', 'deploy'],
      categoryName: 'project',
      scope: { kind: 'user' },
    }])
    // A seeded name in the reply resolves to its seeded record.
    expect(categories.find(record => record.name === 'project'))
      .toEqual({ id: entries[0]!.category, name: 'project', entryCount: 1 })
  })

  it('asks the capture model for no thinking and for room for the whole reply', async () => {
    const { service, setSession, modelCalls } = await harness({
      config: withModel(),
      replies: [remembers(capturedItem('canary', 'Canary freeze window'))],
    })
    setSession({ id: 's1', events: conversation('Canary rollout window') })
    await service.captureNow({})
    expect(modelCalls[0]).toMatchObject({ maxTokens: 4096, reasoningEffort: 'off' })
  })

  it('leaves the reasoning effort alone on a route that cannot stop thinking', async () => {
    const { service, setSession, modelCalls } = await harness({
      config: withModel(),
      reasoningEfforts: ['low', 'high'],
      replies: [remembers(capturedItem('canary', 'Canary freeze window'))],
    })
    setSession({ id: 's1', events: conversation('Canary rollout window') })
    await service.captureNow({})
    expect(modelCalls[0]!.reasoningEffort).toBeUndefined()
  })

  it('names the conversation in the prompt only when a title snapshot exists', async () => {
    const titled = await harness({
      config: withModel(),
      replies: [remembers(capturedItem('canary', 'Canary rule'))],
    })
    titled.setSession({ id: 's1', title: 'Ship it', events: conversation('Canary rollout window') })
    await titled.service.captureNow({})
    expect(titled.modelCalls[0]!.input).toContain('Conversation title: Ship it')

    const untitled = await harness({
      config: withModel(),
      replies: [remembers(capturedItem('canary', 'Canary rule'))],
    })
    untitled.setSession({ id: 's1', events: conversation('Canary rollout window') })
    await untitled.service.captureNow({})
    expect(untitled.modelCalls[0]!.input).not.toContain('Conversation title:')
  })

  it('bounds captured items and aliases by the configuration', async () => {
    const { service, setSession, modelCalls } = await harness({
      config: withModel({ maxItemsPerSession: 1, maxAliases: 1 }),
      replies: [remembers(
        capturedItem('first', 'First rule', { aliases: ['alpha', 'beta'] }),
        capturedItem('second', 'Second rule'),
      )],
    })
    setSession({ id: 's1', events: conversation('Canary rollout window') })
    expect(await service.captureNow({})).toMatchObject({ captured: 1, created: 1 })
    expect(modelCalls[0]!.system).toContain('Otherwise produce at most 1 items.')
    expect(modelCalls[0]!.system).toContain('"aliases" holds at most 1 alternative names,')
    const entries = (await service.list()).entries
    expect(titles(entries)).toEqual(['First rule'])
    expect(entries[0]!.aliases).toEqual(['alpha'])
  })

  it('records nothing when the model declines to remember', async () => {
    const { service, setSession, modelCalls } = await harness({
      config: withModel(),
      replies: [JSON.stringify({ remember: false, items: [] })],
    })
    setSession({ id: 's1', events: conversation('Canary rollout window') })
    expect(await service.captureNow({})).toMatchObject({ captured: 1, created: 0, failed: 0 })
    expect((await service.list()).entries).toEqual([])
    expect(await service.captureNow({})).toMatchObject({ captured: 0, unchanged: 1 })
    expect(modelCalls).toHaveLength(1)
  })

  it('redacts credentials and drops oversized tags from a captured item', async () => {
    const secret = `sk-${'a'.repeat(20)}`
    const { service, setSession } = await harness({
      config: withModel(),
      replies: [remembers(capturedItem('token', 'Rotated token rule', {
        title: `Rotate the token ${secret}`,
        content: `Use ${secret} before the freeze window.`,
        tags: ['keep', 'x'.repeat(41), '  ', 'Keep'],
      }))],
    })
    setSession({ id: 's1', events: conversation(`Key ${secret}`) })
    expect(await service.captureNow({})).toMatchObject({ redacted: 1 })
    const { entries } = await service.list()
    expect(entries).toHaveLength(1)
    expect(entries[0]!.title).toBe('Rotate the token [redacted]')
    expect(entries[0]!.content).toBe('Use [redacted] before the freeze window.')
    expect(entries[0]!.tags).toEqual(['conversation', 'keep'])
  })

  it('keeps a live slot unwritten and recreates it after its entry is deleted', async () => {
    const { service, setSession } = await harness({
      config: withModel(),
      replies: [
        remembers(capturedItem('canary', 'Canary rule')),
        remembers(capturedItem('canary', 'Renamed by the model')),
        remembers(capturedItem('canary', 'Canary rule')),
      ],
    })
    setSession({ id: 's1', events: conversation('Canary rollout window') })
    await service.captureNow({})
    const { entries } = await service.list()
    expect(entries.map(entry => entry.title)).toEqual(['Canary rule'])

    // A changed conversation revisits the slot; a live entry keeps its own title.
    setSession({ id: 's1', events: conversation('Canary rollout window revised') })
    expect(await service.captureNow({})).toMatchObject({ captured: 1, created: 0 })
    expect(titles((await service.list()).entries)).toEqual(['Canary rule'])

    await service.removeEntry({ id: entries[0]!.id })
    setSession({ id: 's1', events: conversation('Canary rollout window finalized') })
    expect(await service.captureNow({})).toMatchObject({ captured: 1, created: 1 })
    expect(titles((await service.list()).entries)).toEqual(['Canary rule'])
  })

  it('revisits a conversation only after its user or assistant text changes', async () => {
    const { service, setSession, modelCalls } = await harness({
      config: withModel(),
      replies: [
        remembers(capturedItem('canary', 'Canary rule')),
        remembers(capturedItem('rollback', 'Rollback tag')),
      ],
    })
    const events = conversation('Canary rollout window')
    setSession({ id: 's1', events })
    expect(await service.captureNow({})).toMatchObject({ captured: 1, created: 1 })

    // Tool use and a reasoning-only reply add nothing to the transcript.
    setSession({
      id: 's1',
      events: [...events, { type: 'other' }, { type: 'assistant', text: '', reasoning: 'checked the calendar' }],
    })
    expect(await service.captureNow({})).toMatchObject({ captured: 0, unchanged: 1, skipped: [], failed: 0 })
    expect(modelCalls).toHaveLength(1)

    setSession({ id: 's1', events: [...events, { type: 'user', text: 'Also pin the rollback tag.' }] })
    expect(await service.captureNow({})).toMatchObject({ captured: 1, created: 1 })
    expect(modelCalls).toHaveLength(2)
    expect(modelCalls[1]!.input).toContain('Already captured from this conversation:\n- canary (Canary rule)')
  })

  it('suppresses a conversation below the capture floor without a model call', async () => {
    const { service, setSession, modelCalls } = await harness({
      config: withModel(),
      replies: [remembers(capturedItem('canary', 'Canary rule'))],
    })
    setSession({
      id: 's1',
      events: [{ type: 'user', text: 'Can we ship today?' }, { type: 'assistant', text: 'Yes, after the freeze.' }],
    })
    expect(await service.captureNow({})).toMatchObject({
      captured: 0,
      created: 0,
      unchanged: 0,
      deferred: 0,
      failed: 0,
      skipped: [{ sessionId: 's1', title: '', reason: 'it holds less than 200 characters of user text' }],
    })
    expect(modelCalls).toEqual([])
    expect((await service.list()).entries).toEqual([])

    setSession({ id: 's1', events: conversation('Canary rollout window') })
    expect(await service.captureNow({})).toMatchObject({ captured: 1, created: 1, skipped: [] })
  })

  it('suppresses a conversation with no assistant reply', async () => {
    const { service, setSession, modelCalls } = await harness({ config: withModel() })
    setSession({ id: 's1', events: [{ type: 'user', text: conversation('Canary rollout')[0]!.text }] })
    expect(await service.captureNow({})).toMatchObject({
      captured: 0,
      skipped: [{ sessionId: 's1', reason: 'no assistant reply was recorded' }],
    })
    expect(modelCalls).toEqual([])
  })

  it('skips conversations that hold no user text or cannot be read', async () => {
    const long = conversation('Canary rollout window')[0]!.text
    const { service, setSession, modelCalls } = await harness({ config: withModel() })
    setSession({ id: 's1', events: [{ type: 'other' }] })
    setSession({ id: 's2', readFails: true, events: [] })
    // A harness prompt arrives as a user message the user never typed.
    setSession({ id: 's3', events: [{ type: 'user', text: long, sourceKind: 'dsh-goal-reminder' }] })
    expect(await service.captureNow({})).toMatchObject({
      captured: 0,
      created: 0,
      unchanged: 0,
      deferred: 0,
      failed: 0,
      skipped: [
        { sessionId: 's1', reason: 'it holds no user text' },
        { sessionId: 's2', reason: 'its log could not be read' },
        { sessionId: 's3', reason: 'it holds no user text' },
      ],
    })
    expect(modelCalls).toEqual([])
  })

  it('reports a capture failure and stops automatic retries at the attempt cap', async () => {
    vi.useFakeTimers()
    const { service, emitSessionEvent, modelCalls, warnings } = await harness({
      config: withModel({ maxAttempts: 1, captureDebounceMs: 1000 }),
      sessions: [{ id: 's1', events: conversation('Canary rollout window') }],
      replies: [{ error: 'capture model unavailable' }, remembers(capturedItem('canary', 'Canary rule'))],
    })
    await settle()
    expect(modelCalls).toHaveLength(1)
    expect(warnings.join('\n')).toContain('capture for session s1 failed')
    expect((await service.list()).entries).toEqual([])

    // A new turn leaves a conversation whose attempts ran out alone.
    emitSessionEvent('s1', 'turn/end')
    await vi.advanceTimersByTimeAsync(5000)
    expect(modelCalls).toHaveLength(1)

    // A person-requested organize still retries it.
    expect(await service.organize()).toMatchObject({ imported: 1, degraded: 0, skipped: [] })
    expect(modelCalls).toHaveLength(2)
    expect(titles((await service.list()).entries)).toEqual(['Canary rule'])
  })

  it('re-judges a suppressed conversation on demand when forced', async () => {
    const { service, setSession, modelCalls } = await harness({
      config: withModel(),
      replies: [
        JSON.stringify({ remember: false, items: [] }),
        remembers(capturedItem('canary', 'Canary rule')),
      ],
    })
    setSession({ id: 's1', events: conversation('Canary rollout window') })
    expect(await service.captureNow({})).toMatchObject({ captured: 1, created: 0 })
    expect(await service.captureNow({})).toMatchObject({ captured: 0, unchanged: 1 })
    expect(await service.captureNow({ sessionId: 's1', force: true })).toMatchObject({
      captured: 1, created: 1, unchanged: 0,
    })
    expect(modelCalls).toHaveLength(2)
    expect(titles((await service.list()).entries)).toEqual(['Canary rule'])
  })

  it('re-judges a conversation at the attempt cap when forced', async () => {
    const { service, setSession, modelCalls } = await harness({
      config: withModel({ maxAttempts: 1 }),
      replies: [{ error: 'capture model unavailable' }, remembers(capturedItem('canary', 'Canary rule'))],
    })
    setSession({ id: 's1', events: conversation('Canary rollout window') })
    await service.captureNow({})
    expect(await service.captureNow({ sessionId: 's1', force: true })).toMatchObject({
      captured: 1, created: 1, failed: 0, skipped: [],
    })
    expect(modelCalls).toHaveLength(2)
  })

  it('announces a change only when a pass creates entries', async () => {
    const { ctx, service, setSession } = await harness({
      config: withModel(),
      replies: [remembers(capturedItem('canary', 'Canary rule'))],
    })
    const changed = vi.fn()
    ctx.on('knowledge-base/changed', changed)
    setSession({ id: 's1', events: conversation('Canary rollout window') })
    expect(await service.captureNow({})).toMatchObject({ created: 1 })
    expect(changed).toHaveBeenCalledOnce()
    expect(await service.captureNow({})).toMatchObject({ created: 0, unchanged: 1 })
    expect(changed).toHaveBeenCalledOnce()
  })

  it('captures normally when the whole title snapshot read fails', async () => {
    const { service, setSession, warnings } = await harness({
      config: withModel(),
      replies: [remembers(capturedItem('canary', 'Canary rule'))],
    })
    setSession({ id: 's1', titleReadFails: true, events: conversation('Canary rollout window') })
    expect(await service.captureNow({})).toMatchObject({ captured: 1, created: 1, failed: 0 })
    expect(warnings.join('\n')).toContain('cannot read session titles')
    expect(titles((await service.list()).entries)).toEqual(['Canary rule'])
  })

  it('defers conversations beyond the automatic call budget', async () => {
    const hourly = await harness({
      config: withModel({ maxCallsPerHour: 1 }),
      sessions: [
        { id: 's1', events: conversation('Alpha rule') },
        { id: 's2', events: conversation('Beta rule') },
      ],
      replies: [
        remembers(capturedItem('alpha', 'Alpha rule')),
        remembers(capturedItem('beta', 'Beta rule')),
      ],
    })
    await settle()
    expect(hourly.modelCalls).toHaveLength(1)
    expect((await hourly.service.list()).entries).toHaveLength(1)

    const exhausted = await harness({
      config: withModel({ maxCallsPerDay: 0 }),
      sessions: [{ id: 's1', events: conversation('Alpha rule') }],
      replies: [remembers(capturedItem('alpha', 'Alpha rule'))],
    })
    await settle()
    expect(exhausted.modelCalls).toEqual([])
    expect((await exhausted.service.list()).entries).toEqual([])
  })

  it('captures past the automatic call caps when a person runs organize', async () => {
    const hourly = await harness({
      config: withModel({ maxCallsPerHour: 1 }),
      sessions: [
        { id: 's1', events: conversation('Alpha rule') },
        { id: 's2', events: conversation('Beta rule') },
      ],
      replies: [
        remembers(capturedItem('alpha', 'Alpha rule')),
        remembers(capturedItem('beta', 'Beta rule')),
      ],
    })
    await settle()
    expect(hourly.modelCalls).toHaveLength(1)
    expect(await hourly.service.organize()).toMatchObject({ imported: 1, deferred: 0 })
    expect(hourly.modelCalls).toHaveLength(2)
    expect((await hourly.service.list()).entries).toHaveLength(2)

    const dayCapped = await harness({
      config: withModel({ maxCallsPerDay: 0 }),
      sessions: [{ id: 's1', events: conversation('Alpha rule') }],
      replies: [remembers(capturedItem('alpha', 'Alpha rule'))],
    })
    await settle()
    expect(dayCapped.modelCalls).toEqual([])
    expect(await dayCapped.service.organize()).toMatchObject({ imported: 1, deferred: 0 })
    expect(dayCapped.modelCalls).toHaveLength(1)
  })

  it('captures at most ten conversations per pass and drains the deferred one on the next tick', async () => {
    vi.useFakeTimers()
    const sessions = Array.from({ length: 11 }, (_, index) => ({
      id: `s${index + 1}`,
      events: conversation(`Rule ${index + 1}`),
    }))
    const { service, modelCalls } = await harness({
      config: withModel(),
      sessions,
      replies: sessions.map((_, index) => remembers(capturedItem('rule', `Rule ${index + 1}`))),
    })
    await settle()
    expect(modelCalls).toHaveLength(10)
    expect((await service.list()).entries).toHaveLength(10)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(modelCalls).toHaveLength(11)
    expect((await service.list()).entries).toHaveLength(11)
    expect(await service.captureNow({})).toMatchObject({ captured: 0, unchanged: 11, deferred: 0 })
  })

  it('captures a conversation once its turn ends and the debounce restarts', async () => {
    vi.useFakeTimers()
    const { service, setSession, emitSessionEvent, modelCalls } = await harness({
      config: withModel({ captureDebounceMs: 5000 }),
      replies: [remembers(capturedItem('canary', 'Canary rule'))],
    })
    // Let the startup pass finish before this conversation exists, so the only
    // capture call left is the one the debounce timer owns.
    await settle()
    setSession({ id: 's1', events: conversation('Canary rollout window') })
    emitSessionEvent('s1', 'turn/end')
    await vi.advanceTimersByTimeAsync(3000)
    emitSessionEvent('s1', 'turn/end')
    await vi.advanceTimersByTimeAsync(2000)
    expect(modelCalls).toEqual([])

    await vi.advanceTimersByTimeAsync(3000)
    expect(modelCalls).toHaveLength(1)
    expect(titles((await service.list()).entries)).toEqual(['Canary rule'])
  })

  it('leaves subagent conversations alone unless captureSubagents is on', async () => {
    const excluded = await harness({
      config: withModel(),
      sessions: [{ id: 's1', origin: 'subagent', events: conversation('Canary rollout window') }],
      replies: [remembers(capturedItem('canary', 'Canary rule'))],
    })
    await settle()
    expect(excluded.modelCalls).toEqual([])
    expect(await excluded.service.captureNow({})).toMatchObject({
      captured: 0, created: 0, unchanged: 0, deferred: 0, failed: 0, skipped: [],
    })

    const included = await harness({
      config: withModel({ captureSubagents: true }),
      sessions: [{ id: 's1', origin: 'subagent', events: conversation('Canary rollout window') }],
      replies: [remembers(capturedItem('canary', 'Canary rule'))],
    })
    await settle()
    expect(included.modelCalls).toHaveLength(1)
    expect(titles((await included.service.list()).entries)).toEqual(['Canary rule'])
  })

  it('leaves seeded conversations alone', async () => {
    const { service, modelCalls } = await harness({
      config: withModel(),
      sessions: [{ id: 's1', seeded: true, events: conversation('Canary rollout window') }],
      replies: [remembers(capturedItem('canary', 'Canary rule'))],
    })
    await settle()
    expect(modelCalls).toEqual([])
    expect(await service.captureNow({})).toMatchObject({
      captured: 0, created: 0, unchanged: 0, deferred: 0, failed: 0, skipped: [],
    })
  })

  it('adopts conversations imported before the captures table existed', async () => {
    const { service, modelCalls, readTable } = await harness({
      config: withModel(),
      seed: [
        ['e1', entrySeed({
          id: 'e1', title: 'Canary rule', content: 'Canary rule one.',
          category: 'project', tags: ['conversation'], originSessionIds: ['s1'],
        })],
        ['e2', entrySeed({
          id: 'e2', title: 'Freeze window', content: 'Freeze window two.',
          category: 'project', tags: ['conversation'], originSessionIds: ['s1'],
        })],
        ['e3', entrySeed({ id: 'e3', title: 'Note to self', content: 'Note to self.', category: 'project' })],
        ['e4', entrySeed({
          id: 'e4', title: 'Untracked capture', content: 'Untracked capture.',
          category: 'project', tags: ['conversation'],
        })],
      ],
      sessions: [{ id: 's1', title: 'Rollout', events: conversation('Canary rollout window') }],
      replies: [remembers(capturedItem('duplicate', 'Should not be written'))],
    })
    await settle()
    // Adoption recorded the conversation's digest before the startup pass ran, so
    // the pass read it as unchanged: no model call and no duplicated entry.
    expect(modelCalls).toEqual([])
    const listed = (await service.list()).entries
    expect(titles(listed)).toEqual(['Canary rule', 'Freeze window', 'Note to self', 'Untracked capture'])
    expect(listed.find(entry => entry.id === 'e1')?.originSessionIds).toEqual(['s1'])
    // The record names the entries it stands for and matches the session, so the
    // next pass over the same conversation is a no-op too.
    const captures = await readTable<{ digest: string; slots: readonly { entryId: string }[] }>('captures')
    expect(Object.keys(captures)).toEqual(['s1'])
    expect(captures.s1!.digest).toEqual(expect.any(String))
    expect(captures.s1!.slots.map(slot => slot.entryId).sort()).toEqual(['e1', 'e2'])
    expect(await service.captureNow({})).toMatchObject({ captured: 0, created: 0, unchanged: 1 })
    expect(titles((await service.list()).entries)).toEqual(['Canary rule', 'Freeze window', 'Note to self', 'Untracked capture'])
  })

  it('keeps a conversation already recorded in the captures table', async () => {
    const { service, readTable, warnings, modelCalls } = await harness({
      config: withModel(),
      seed: [
        ['e1', entrySeed({
          id: 'e1', title: 'Canary rule', content: 'Canary rule one.',
          category: 'project', tags: ['conversation'], originSessionIds: ['gone'],
        })],
      ],
      seedCaptures: [['gone', {
        sessionId: 'gone', title: 'Gone', digest: 'existing', slots: [],
        attempts: 0, lastError: '', suppressed: false, capturedAt: 777,
      }]],
    })
    await settle()
    // The record already exists, so adoption neither rewrites it nor tries to read
    // the session it names, which this store no longer holds.
    expect(warnings.join('\n')).not.toContain('cannot adopt session gone')
    expect(modelCalls).toEqual([])
    const captures = await readTable<{ capturedAt: number }>('captures')
    expect(captures.gone!.capturedAt).toBe(777)
    expect(titles((await service.list()).entries)).toEqual(['Canary rule'])
  })

  it('does not re-adopt a conversation that already has a capture record', async () => {
    const { modelCalls } = await harness({
      config: withModel(),
      seed: [
        ['e1', entrySeed({
          id: 'e1', title: 'Canary rule', content: 'Canary rule one.',
          category: 'project', tags: ['conversation'], originSessionIds: ['s1'],
        })],
      ],
      seedCaptures: [['s1', {
        sessionId: 's1', title: 'Rollout', digest: 'stale', slots: [],
        attempts: 0, lastError: '', suppressed: false, capturedAt: 555,
      }]],
      sessions: [{ id: 's1', title: 'Rollout', events: conversation('Canary rollout window') }],
      replies: [remembers(capturedItem('s1-slot', 'Canary rule'))],
    })
    await settle()
    // Adoption saw s1 already recorded and left it alone, so the startup pass
    // found a stale digest and re-captured the conversation through the model,
    // rather than reading it as unchanged.
    expect(modelCalls).toHaveLength(1)
  })

  it('warns and keeps the entry when a conversation to adopt cannot be read', async () => {
    const { service, warnings } = await harness({
      config: withModel(),
      seed: [
        ['e1', entrySeed({
          id: 'e1', title: 'Canary rule', content: 'Canary rule one.',
          category: 'project', tags: ['conversation'], originSessionIds: ['s1'],
        })],
      ],
      sessions: [{ id: 's1', readFails: true, events: [] }],
    })
    await settle()
    expect(warnings.join('\n')).toContain('cannot adopt session s1')
    expect(titles((await service.list()).entries)).toEqual(['Canary rule'])
  })

  it('captures one conversation by id and scans recent ones without an id', async () => {
    const { service, setSession, modelCalls } = await harness({
      config: withModel(),
      replies: [
        remembers(capturedItem('beta', 'Beta rule')),
        remembers(capturedItem('alpha', 'Alpha rule')),
      ],
    })
    setSession({ id: 's1', events: conversation('Alpha rule') })
    setSession({ id: 's2', events: conversation('Beta rule') })
    expect(await service.captureNow({ sessionId: 's2' })).toMatchObject({ captured: 1, created: 1 })
    expect(modelCalls).toHaveLength(1)
    expect(modelCalls[0]!.input).toContain('Beta rule')
    expect(modelCalls[0]!.input).not.toContain('Alpha rule')

    expect(await service.captureNow({})).toMatchObject({ captured: 1, created: 1, unchanged: 1 })
    expect(titles((await service.list()).entries)).toEqual(['Alpha rule', 'Beta rule'])
  })

  it('assigns conversation scope from the working directory, registered or not', async () => {
    const { service } = await harness({
      config: withModel(),
      workspaces: { '/repo': 'w1' },
      sessions: [
        { id: 's1', cwd: '/repo', events: conversation('Repo rule') },
        { id: 's2', cwd: '/outside', events: conversation('Outside rule') },
      ],
      replies: [
        remembers(capturedItem('repo', 'Repo rule')),
        remembers(capturedItem('outside', 'Outside rule')),
      ],
    })
    await settle()
    const { entries } = await service.list()
    const byTitle = new Map(entries.map(entry => [entry.title, entry]))
    expect(byTitle.get('Repo rule')).toMatchObject({
      scope: { kind: 'project', workspaceId: WorkspaceId('w1') },
      source: 'capture',
      confidence: 0.5,
      lastVerifiedAt: null,
      projectId: '/repo',
      scopeReason: 'A repository convention that only applies to this project.',
    })
    expect(byTitle.get('Outside rule')).toMatchObject({
      scope: { kind: 'project', workspaceId: WorkspaceId('/outside') },
      projectId: '/outside',
    })
  })

  it('files only a stated preference globally and keeps other kinds in the project', async () => {
    const { service } = await harness({
      config: withModel(),
      workspaces: { '/repo': 'w1' },
      sessions: [{ id: 's1', cwd: '/repo', events: conversation('Preference and procedure') }],
      replies: [remembers(
        capturedItem('pref', 'Prefer tabs', { kind: 'preference', scope: 'global' }),
        capturedItem('proc', 'Deploy by hand', { kind: 'procedure', scope: 'global' }),
      )],
    })
    await settle()
    const { entries } = await service.list()
    const byTitle = new Map(entries.map(entry => [entry.title, entry]))
    expect(byTitle.get('Prefer tabs')?.scope).toEqual({ kind: 'user' })
    expect(byTitle.get('Deploy by hand')?.scope)
      .toEqual({ kind: 'project', workspaceId: WorkspaceId('w1') })
  })

  it('truncates an oversized conversation to its head and tail', async () => {
    const { service, setSession, modelCalls } = await harness({
      config: withModel({ maxInputBytes: 900 }),
      replies: [remembers(capturedItem('canary', 'Canary rule'))],
    })
    setSession({
      id: 's1',
      events: [
        { type: 'user', text: `HEAD_SENTINEL ${'x'.repeat(5000)} TAIL_SENTINEL` },
        { type: 'assistant', text: 'Noted.' },
      ],
    })
    await service.captureNow({})
    expect(modelCalls).toHaveLength(1)
    expect(modelCalls[0]!.input).toContain(OMISSION_MARKER)
    expect(modelCalls[0]!.input).toContain('HEAD_SENTINEL')
    expect(modelCalls[0]!.input).toContain('TAIL_SENTINEL')
    expect(Buffer.byteLength(modelCalls[0]!.input, 'utf8')).toBeLessThanOrEqual(900)
  })

  it('leaves conversations uncaptured when no organize model is configured', async () => {
    const { service, emitSessionEvent, modelCalls, warnings } = await harness({
      sessions: [{ id: 's1', events: conversation('Canary rollout window') }],
    })
    await settle()
    expect(warnings.join('\n'))
      .toContain('conversation capture is off because no organize model is configured')
    expect(await service.captureNow({})).toMatchObject({
      captured: 0, created: 0, unchanged: 0, skipped: [], deferred: 0, failed: 0,
    })
    expect(await service.organize()).toMatchObject({
      scanned: 0, imported: 0, entriesCreated: 0, skipped: [], deferred: 0, degraded: 0,
    })
    emitSessionEvent('s1', 'turn/end')
    await settle()
    expect(modelCalls).toEqual([])
    expect((await service.list()).entries).toEqual([])
  })
})

describe('organize and reclassify', () => {
  it('normalizes dirty stored rows during the automatic startup pass', async () => {
    const bulky = 'Step 1: run the playbook.\n\n'.repeat(4) + 'Repeated note.'.repeat(500)
    const seeded = [
      {
        id: 'legacy',
        title: 'Deploy checklist',
        content: bulky,
        tags: [' deploy ', 'Deploy', 'x'.repeat(41), '', 'checklist'],
        createdAt: 2,
        updatedAt: 2,
      },
      {
        id: 'dupe-1',
        title: 'Deploy checklist',
        content: bulky,
        tags: ['deploy', 'checklist'],
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'dupe-2',
        title: 'Deploy checklist (other scope)',
        content: bulky,
        tags: ['deploy', 'checklist'],
        scope: 'project:w1',
        createdAt: 3,
        updatedAt: 3,
      },
    ]
    const { service } = await harness({
      config: { provider: 'p', model: 'm' },
      seed: seeded.map(entry => [entry.id, entry]),
      noSessionQuery: true,
    })
    // The constructor's automatic pass runs entirely on microtasks, so one
    // macrotask turn settles it before this call reads the stored rows.
    await settle()
    const { entries, categories } = await service.list()
    expect(entries).toHaveLength(2)
    const kept = entries.find(entry => entry.title === 'Deploy checklist')
    expect(kept).toBeDefined()
    expect(kept?.tags).toEqual(['deploy', 'x'.repeat(41), 'checklist'])
    expect(kept?.content).toBe(bulky)
    expect(entries.some(entry => entry.id === 'dupe-1')).toBe(false)
    expect(entries.some(entry => entry.title === 'Deploy checklist (other scope)')).toBe(true)
    expect(categories.find(record => record.id === 'other')?.entryCount).toBe(2)
  })

  it('deduplicates identical entries within a scope but keeps them across scopes', async () => {
    const { service } = await harness({
      seed: [[
        'project',
        {
          id: 'project',
          title: 'Shareable step',
          content: 'shareable step',
          tags: [],
          scope: 'project:w1',
          createdAt: 1,
          updatedAt: 1,
        },
      ]],
      noSessionQuery: true,
    })
    await settle()
    const first = await service.create({ title: 'Shareable step', content: 'shareable step', tags: [] })
    const second = await service.create({ title: 'Shareable step', content: 'shareable step', tags: [] })
    if (!first.ok || !second.ok) throw new Error('knowledge base create failed')
    const result = await service.organize()
    expect(result).toMatchObject({
      scanned: 3, imported: 0, entriesCreated: 0, degraded: 0, duplicatesRemoved: 1,
    })
    expect(result.organizedAt).toBeTypeOf('number')
    const { entries } = await service.list()
    expect(entries.map(entry => entry.scope.kind).sort()).toEqual(['project', 'user'])
    const survivor = entries.find(entry => entry.scope.kind === 'user')
    expect([first.entry?.id, second.entry?.id]).toContain(survivor?.id)
    expect(survivor?.content).toBe('shareable step')
  })

  it('skips an already captured conversation when a person asks to organize again', async () => {
    const { service, setSession, modelCalls, readSessionCalls } = await harness({
      config: withModel(),
      replies: [remembers(capturedItem('canary', 'Canary freeze window'))],
    })
    setSession({ id: 's1', events: conversation('Canary rollout window') })
    expect(await service.captureNow({})).toMatchObject({ created: 1 })
    expect(readSessionCalls).toEqual(['s1'])

    const result = await service.organize()
    // A handled conversation is not read again, so the pass spends no capture call.
    expect(readSessionCalls).toEqual(['s1'])
    expect(result).toMatchObject({
      imported: 0, entriesCreated: 0, conversationsChecked: 0, conversationsHandled: 1,
    })
    expect(modelCalls).toHaveLength(1)
  })


  it('reclassifies legacy entries through the organize model', async () => {
    const { service, modelCalls } = await harness({
      config: { provider: 'p', model: 'm' },
      seed: [[
        'legacy',
        { id: 'legacy', title: 'Deploy checklist', content: 'body', tags: [], createdAt: 1, updatedAt: 1 },
      ]],
      noSessionQuery: true,
      replies: [JSON.stringify({ category: 'Deploy' })],
    })
    const result = await service.organize()
    expect(result).toMatchObject({ scanned: 1, categorized: 0, reclassified: 1, imported: 0 })
    const { entries, categories } = await service.list()
    expect(entries[0]!.categoryName).toBe('Deploy')
    expect(categories.find(record => record.name === 'Deploy'))
      .toEqual({ id: entries[0]!.category, name: 'Deploy', entryCount: 1 })
    expect(modelCalls[0]!.input).toContain('Deploy checklist')
    expect(modelCalls[0]!.input).toContain('Existing categories, most-used first:')
    expect(modelCalls[0]!.input).toContain('other (1 entries)')
  })

  it('folds an oversized category set into the configured maximum', async () => {
    const { service, modelCalls } = await harness({
      config: { provider: 'p', model: 'm', maxCategories: 2 },
      noSessionQuery: true,
      replies: [JSON.stringify({
        categories: [
          { from: 'Alpha', to: 'Project' },
          { from: 'Beta', to: 'Project' },
          { from: 'Gamma', to: 'Project' },
        ],
      })],
    })
    for (const name of ['Alpha', 'Beta', 'Gamma']) {
      const created = await service.create({ title: `${name} fact`, content: 'body', tags: [], category: name })
      if (!created.ok) throw new Error('knowledge base create failed')
    }
    await settle()
    const result = await service.organize()
    expect(result.consolidated).toBe(3)
    expect(modelCalls).toHaveLength(1)
    const { entries, categories } = await service.list()
    expect(entries.map(entry => entry.categoryName)).toEqual(['project', 'project', 'project'])
    expect(categories.filter(record => record.entryCount > 0).map(record => record.name)).toEqual(['project'])
  })

  it('folds the categories a model reply leaves above the limit into the default category', async () => {
    const { service, modelCalls } = await harness({
      config: { provider: 'p', model: 'm', maxCategories: 3 },
      noSessionQuery: true,
      replies: [JSON.stringify({ categories: [] })],
    })
    for (const name of ['Alpha', 'Beta', 'Gamma', 'Delta']) {
      const created = await service.create({ title: `${name} fact`, content: 'body', tags: [], category: name })
      if (!created.ok) throw new Error('knowledge base create failed')
    }
    await settle()
    const result = await service.organize()
    expect(result.consolidated).toBe(2)
    expect(modelCalls).toHaveLength(1)
    const { entries, categories } = await service.list()
    const inUse = categories.filter(record => record.entryCount > 0)
    expect(inUse.length).toBeLessThanOrEqual(3)
    expect(inUse.map(record => record.name)).toContain('other')
    expect(entries.filter(entry => entry.categoryName === 'other')).toHaveLength(2)
  })

  it('files a model-proposed name over the category limit under the default', async () => {
    const { service } = await harness({
      config: { provider: 'p', model: 'm', maxCategories: 2 },
      seed: [[
        'legacy',
        { id: 'legacy', title: 'Deploy checklist', content: 'body', tags: [], createdAt: 1, updatedAt: 1 },
      ]],
      noSessionQuery: true,
      replies: [
        JSON.stringify({ category: 'Gamma' }),
        JSON.stringify({
          categories: [
            { from: 'Alpha', to: 'Project' },
            { from: 'Beta', to: 'Project' },
          ],
        }),
      ],
    })
    await service.create({ title: 'Alpha fact', content: 'body', tags: [], category: 'Alpha' })
    await service.create({ title: 'Beta fact', content: 'body', tags: [], category: 'Beta' })
    await settle()
    const result = await service.organize()
    expect(result.reclassified).toBe(0)
    const { entries, categories } = await service.list()
    expect(entries.find(entry => entry.id === 'legacy')?.category).toBe('other')
    expect(categories.map(record => record.name)).not.toContain('Gamma')
  })

  it('reuses a category whose name differs only in case and surrounding spaces', async () => {
    const { service } = await harness({ noSessionQuery: true })
    const first = await service.create({ title: 'First', content: 'body', tags: [], category: 'Alpha' })
    const second = await service.create({ title: 'Second', content: 'body', tags: [], category: '  alpha  ' })
    if (!first.ok || !second.ok) throw new Error('knowledge base create failed')
    const { entries, categories } = await service.list()
    expect(second.entry?.category).toBe(first.entry?.category)
    expect(categories.filter(record => record.name === 'Alpha')).toHaveLength(1)
    expect(entries.map(entry => entry.category)).toEqual([first.entry?.category, first.entry?.category])
  })

  it('leaves a category alone when a model maps it to its own name', async () => {
    const { service } = await harness({
      config: { provider: 'p', model: 'm', maxCategories: 2 },
      noSessionQuery: true,
      replies: [JSON.stringify({ categories: [{ from: 'Alpha', to: 'alpha' }] })],
    })
    for (const [index, name] of ['Alpha', 'Alpha', 'Alpha', 'Beta', 'Gamma'].entries()) {
      const created = await service.create({
        title: `${name} fact ${index}`, content: 'body', tags: [], category: name,
      })
      if (!created.ok) throw new Error('knowledge base create failed')
    }
    await settle()
    const result = await service.organize()
    // The self-mapping merges nothing; only the fold over the limit moves entries.
    expect(result.consolidated).toBe(2)
    const { entries } = await service.list()
    expect(entries.filter(entry => entry.categoryName === 'Alpha')).toHaveLength(3)
  })

  it('keeps a renamed category a model maps back to its own seeded id', async () => {
    const { service } = await harness({
      config: { provider: 'p', model: 'm', maxCategories: 2 },
      noSessionQuery: true,
      replies: [JSON.stringify({
        categories: [
          { from: 'Docs', to: 'Reference' },
          { from: 'Alpha', to: 'Reference' },
          { from: 'Beta', to: 'Reference' },
        ],
      })],
    })
    for (const [title, category] of [['Docs fact', 'Reference'], ['Alpha fact', 'Alpha'], ['Beta fact', 'Beta']] as const) {
      const created = await service.create({ title, content: 'body', tags: [], category })
      if (!created.ok) throw new Error('knowledge base create failed')
    }
    await service.renameCategory({ id: 'reference', name: 'Docs' })
    await settle()
    const result = await service.organize()
    expect(result.consolidated).toBe(2)
    const { entries } = await service.list()
    expect(entries.map(entry => entry.categoryName)).toEqual(['Docs', 'Docs', 'Docs'])
  })

  it('folds down after a consolidation reply names an unknown category', async () => {
    const { service, warnings } = await harness({
      config: { provider: 'p', model: 'm', maxCategories: 2 },
      noSessionQuery: true,
      replies: [JSON.stringify({ categories: [{ from: 'Nowhere', to: 'Project' }] })],
    })
    for (const name of ['Alpha', 'Beta', 'Gamma']) {
      const created = await service.create({ title: `${name} fact`, content: 'body', tags: [], category: name })
      if (!created.ok) throw new Error('knowledge base create failed')
    }
    await settle()
    const result = await service.organize()
    expect(warnings.join('\n')).toContain('cannot consolidate categories')
    expect(result.consolidated).toBe(2)
    const { categories } = await service.list()
    expect(categories.filter(record => record.entryCount > 0).length).toBeLessThanOrEqual(2)
  })

  it('normalizes tags without re-judging an entry already filed under a category', async () => {
    const { service, modelCalls } = await harness({
      config: { provider: 'p', model: 'm' },
      seed: [[
        'note',
        {
          id: 'note',
          title: 'Note',
          content: 'body',
          tags: [' Alpha ', 'alpha', 'ops', 'x'.repeat(41), ''],
          category: 'reference',
          createdAt: 1,
          updatedAt: 1,
        },
      ]],
      noSessionQuery: true,
    })
    await settle()
    const result = await service.organize()
    expect(result).toMatchObject({ scanned: 1, tagsNormalized: 0, reclassified: 0, categorized: 0 })
    expect(modelCalls).toEqual([])
    const { entries } = await service.list()
    // The 40-character cap gates page writes; normalization only trims and dedups.
    expect(entries[0]!.tags).toEqual(['Alpha', 'ops', 'x'.repeat(41)])
    expect(entries[0]!.category).toBe('reference')
  })

  it('treats token-limit and tool-call finishes as completions and aborts as failures', async () => {
    const { service, warnings } = await harness({
      config: { provider: 'p', model: 'm' },
      seed: [
        ['a', { id: 'a', title: 'Deploy checklist', content: 'body', tags: [], createdAt: 1, updatedAt: 1 }],
        ['b', { id: 'b', title: 'Release note', content: 'body', tags: [], createdAt: 2, updatedAt: 2 }],
        ['c', { id: 'c', title: 'Runbook', content: 'body', tags: [], createdAt: 3, updatedAt: 3 }],
      ],
      noSessionQuery: true,
      replies: [
        { finish: 'max-tokens', reasoning: 'the category is', text: '{"category": "operation"}' },
        { finish: 'tool-calls', text: '{"category": "Reference"}' },
        { finish: 'aborted', text: '{"category": "operation"}' },
      ],
    })
    const result = await service.organize()
    expect(result).toMatchObject({ scanned: 3, reclassified: 2, degraded: 0 })
    const { entries } = await service.list()
    const byId = new Map(entries.map(entry => [entry.id, entry]))
    expect(byId.get('c')?.category).toBe('operation')
    expect(byId.get('b')?.category).toBe('reference')
    expect(byId.get('a')?.category).toBe('other')
    expect(warnings.join('\n')).toContain('cannot reclassify entry a: Error: call aborted')
  })

  it('contains a durability failure during the automatic startup pass', async () => {
    const { service, warnings } = await harness({
      config: { provider: 'p', model: 'm' },
      seed: [[
        'legacy',
        { id: 'legacy', title: 'Deploy checklist', content: 'body', tags: [], createdAt: 1, updatedAt: 1 },
      ]],
      noSessionQuery: true,
      failWritesAfterSeed: 1,
      replies: [JSON.stringify({ category: 'operation' })],
    })
    await settle()
    expect(warnings.join('\n')).toContain('automatic organization failed: Error: injected write failure')
    const result = await service.organize()
    expect(result).toMatchObject({ scanned: 1, imported: 0, entriesCreated: 0, degraded: 0 })
    expect(result.skipped).toEqual([])
    expect(result.organizedAt).toBeTypeOf('number')
    expect((await service.list()).entries).toHaveLength(1)
  })

  it('rejects a half-configured organize model', async () => {
    await expect(harness({ config: { provider: 'p' }, noSessionQuery: true }))
      .rejects.toThrow('provider and model must be configured together')
    await expect(harness({ config: { model: 'm' }, noSessionQuery: true }))
      .rejects.toThrow('provider and model must be configured together')
  })
})

describe('automatic recall', () => {
  it('injects the best matches into the first step of a turn', async () => {
    const { service, preStep } = await harness({ config: { autoRecall: true }, noSessionQuery: true })
    await service.create({ title: 'Canary window', content: 'The canary stays live for two hours.', tags: [] })
    const step = await preStep({ messages: [{ text: 'canary' }] })
    expect(step.kind).toBe('enter')
    expect(step.texts).toHaveLength(2)
    expect(step.texts[0]).toBe('canary')
    expect(step.texts[1]).toContain('Possibly relevant knowledge base entries from earlier work:')
    expect(step.texts[1]).toMatch(
      /1\. Canary window \[other\] \(updated \d{4}-\d{2}-\d{2}\) — The canary stays live for two hours\./u,
    )
    expect(step.texts[1]).toContain('They may be outdated; verify before relying on them.')
  })

  it('injects at most recallLimit entries', async () => {    const { service, preStep } = await harness({
    config: { autoRecall: true, recallLimit: 2 },
    noSessionQuery: true,
  })
  for (const title of ['Canary one', 'Canary two', 'Canary three']) {
    await service.create({ title, content: 'The canary stays live for two hours.', tags: [] })
  }
  const { texts } = await preStep({ messages: [{ text: 'canary' }] })
  expect(texts).toHaveLength(2)
  expect(texts[1]!.split('\n').filter(line => /^\d+\./.test(line))).toHaveLength(2)
  })

  it('leaves later steps, non-user turns, and rejected decisions alone', async () => {
    const { service, preStep } = await harness({ config: { autoRecall: true }, noSessionQuery: true })
    await service.create({ title: 'Canary window', content: 'The canary stays live for two hours.', tags: [] })
    const query = [{ text: 'canary' }]
    expect(await preStep({ messages: query, step: 2 }))
      .toEqual({ kind: 'enter', texts: ['canary'] })
    expect(await preStep({ messages: [{ text: query[0]!.text, sourceKind: 'dsh-goal-reminder' }] }))
      .toEqual({ kind: 'enter', texts: ['canary'] })
    expect(await preStep({ messages: [] })).toEqual({ kind: 'enter', texts: [] })
    expect(await preStep({ messages: query, terminal: 'reject' }))
      .toEqual({ kind: 'reject', texts: [] })
  })

  it('injects nothing when autoRecall is off or the scope lookup fails', async () => {
    const off = await harness({ noSessionQuery: true })
    await off.service.create({ title: 'Canary window', content: 'The canary stays live for two hours.', tags: [] })
    expect(await off.preStep({ messages: [{ text: 'canary' }] }))
      .toEqual({ kind: 'enter', texts: ['canary'] })

    const failing = await harness({
      config: { autoRecall: true },
      noSessionQuery: true,
      workspaceResolveFails: true,
    })
    await failing.service.create({ title: 'Canary window', content: 'The canary stays live for two hours.', tags: [] })
    expect(await failing.preStep({ cwd: '/repo', messages: [{ text: 'canary' }] }))
      .toEqual({ kind: 'enter', texts: ['canary'] })
  })

  it('recalls project entries when the path resolves to no workspace', async () => {
    const { service, preStep } = await harness({ config: { autoRecall: true }, noSessionQuery: true })
    await service.create({ title: 'Canary window', content: 'The canary stays live for two hours.', tags: [] })
    const step = await preStep({ cwd: '/unregistered', messages: [{ text: 'canary' }] })
    expect(step.texts[0]).toBe('canary')
    expect(step.texts[1]).toContain('1. Canary window [other]')
  })
})

describe('entry and category mutations', () => {
  it('lists categories most-used first and breaks equal counts by seed order then name', async () => {
    const { service } = await harness({ noSessionQuery: true })
    await settle()
    await service.create({ title: 'Zebra runbook', content: 'Watch the queue depth.', tags: [], category: 'Zebra' })
    await service.create({ title: 'Alpha runbook', content: 'Watch the queue depth.', tags: [], category: 'Alpha' })
    const categories = await service.categories()
    expect(categories.slice(0, 2).map(category => [category.name, category.entryCount]))
      .toEqual([['Alpha', 1], ['Zebra', 1]])
    expect(categories.slice(2).map(category => category.name)).toEqual([...SEEDED_KNOWLEDGE_BASE_CATEGORIES])
    expect(categories.slice(2).map(category => category.entryCount)).toEqual([0, 0, 0, 0, 0, 0])
  })

  it('seeds the fixed categories when the store has none', async () => {
    const { service, readTable } = await harness({ noSessionQuery: true, seedCategories: false })
    await settle()
    expect((await service.categories()).map(category => category.name))
      .toEqual([...SEEDED_KNOWLEDGE_BASE_CATEGORIES])
    expect(Object.keys(await readTable('categories'))).toEqual([...SEEDED_KNOWLEDGE_BASE_CATEGORIES])
  })

  it('rejects edits that name nothing usable', async () => {
    const { service } = await harness({ noSessionQuery: true })
    await settle()
    const created = await service.create({ title: 'Zebra runbook', content: 'Watch the queue depth.', tags: [], category: 'Zebra' })
    if (!created.ok || created.entry === undefined) throw new Error('create should succeed')
    const zebra = created.entry.category
    expect(await service.update({ id: 'gone', title: 'Title', content: 'body', tags: [] }))
      .toEqual({ ok: false, code: 'not-found', message: 'knowledge entry gone does not exist' })
    expect(await service.removeEntry({ id: 'gone' }))
      .toEqual({ ok: false, code: 'not-found', message: 'knowledge entry gone does not exist' })
    expect(await service.verify({ id: 'gone' }))
      .toEqual({ ok: false, code: 'not-found', message: 'knowledge entry gone does not exist' })
    expect(await service.renameCategory({ id: 'gone', name: 'Renamed' }))
      .toEqual({ ok: false, code: 'not-found', message: 'category gone does not exist' })
    expect(await service.mergeCategory({ from: 'gone', to: zebra }))
      .toEqual({ ok: false, code: 'not-found', message: 'category gone does not exist' })
    expect(await service.mergeCategory({ from: zebra, to: 'gone' }))
      .toEqual({ ok: false, code: 'not-found', message: 'category gone does not exist' })
    const tooLong = 'x'.repeat(MAX_CATEGORY_NAME_LENGTH + 1)
    const nameLimit = `category name must be 1 to ${MAX_CATEGORY_NAME_LENGTH} characters`
    expect(await service.renameCategory({ id: zebra, name: '   ' }))
      .toEqual({ ok: false, code: 'invalid', message: nameLimit })
    expect(await service.renameCategory({ id: zebra, name: tooLong }))
      .toEqual({ ok: false, code: 'invalid', message: nameLimit })
    expect(await service.create({ title: 'Zebra runbook', content: 'Watch the queue depth.', tags: [], category: tooLong }))
      .toEqual({ ok: false, code: 'invalid', message: `category name exceeds ${MAX_CATEGORY_NAME_LENGTH} characters` })
    expect(await service.mergeCategory({ from: zebra, to: zebra })).toEqual({ ok: true })
    expect((await service.categories()).some(category => category.name === 'Zebra')).toBe(true)
  })

  it('rejects request fields the store cannot hold', async () => {
    const { service } = await harness({ noSessionQuery: true })
    await settle()
    expect(await service.create({ title: '   ', content: 'body', tags: [] }))
      .toEqual({ ok: false, code: 'invalid', message: 'title must not be empty' })
    expect(await service.create({ title: 'x'.repeat(201), content: 'body', tags: [] }))
      .toMatchObject({ ok: false, code: 'invalid', message: expect.stringContaining('exceeds') as string })
    expect(await service.create({ title: 'Title', content: 'x'.repeat(200_001), tags: [] }))
      .toMatchObject({ ok: false, code: 'invalid', message: expect.stringContaining('exceeds') as string })
    expect(await service.create({ title: 'Title', content: 'body', tags: ['x'.repeat(41)] }))
      .toMatchObject({ ok: false, code: 'invalid', message: expect.stringContaining('exceeds') as string })
    expect(await service.create({ title: 'Title', content: 'body', tags: [], scope: { kind: 'project', workspaceId: '' } }))
      .toEqual({ ok: false, code: 'invalid', message: 'scope must be "user" or name a workspace id' })
    expect((await service.list()).entries).toEqual([])
  })

  it('renames a category only while the new name is free', async () => {
    const { service } = await harness({ noSessionQuery: true })
    await settle()
    await service.create({ title: 'Alpha runbook', content: 'Watch the queue depth.', tags: [], category: 'Alpha' })
    const created = await service.create({ title: 'Zebra runbook', content: 'Check the drain rate.', tags: [], category: 'Zebra' })
    if (!created.ok || created.entry === undefined) throw new Error('create should succeed')
    expect(await service.renameCategory({ id: created.entry.category, name: ' alpha ' }))
      .toEqual({
        ok: false,
        code: 'invalid',
        message: 'category "Alpha" already uses that name; merge them instead',
      })
    expect(await service.renameCategory({ id: created.entry.category, name: 'Zebra runbooks' })).toEqual({ ok: true })
    const entries = (await service.list()).entries
    expect(entries.find(entry => entry.title === 'Zebra runbook')?.categoryName).toBe('Zebra runbooks')
    expect(entries.find(entry => entry.title === 'Zebra runbook')?.category).toBe(created.entry.category)
  })

  it('merges one category into another and re-files its entries', async () => {
    const { service } = await harness({ noSessionQuery: true })
    await settle()
    const alpha = await service.create({ title: 'Alpha runbook', content: 'Watch the queue depth.', tags: [], category: 'Alpha' })
    const zebra = await service.create({ title: 'Zebra runbook', content: 'Check the drain rate.', tags: [], category: 'Zebra' })
    if (!alpha.ok || !zebra.ok || alpha.entry === undefined || zebra.entry === undefined) {
      throw new Error('create should succeed')
    }
    expect(await service.mergeCategory({ from: zebra.entry.category, to: alpha.entry.category })).toEqual({ ok: true })
    const moved = (await service.list()).entries.find(entry => entry.title === 'Zebra runbook')
    expect(moved?.category).toBe(alpha.entry.category)
    expect(moved?.categoryName).toBe('Alpha')
    expect((await service.categories()).some(category => category.name === 'Zebra')).toBe(false)
  })

  it('falls back to the category id when its record has been merged away', async () => {
    const { service } = await harness({ noSessionQuery: true })
    await settle()
    const alpha = await service.create({ title: 'Alpha runbook', content: 'Watch the queue depth.', tags: [], category: 'Alpha' })
    if (!alpha.ok || alpha.entry === undefined) throw new Error('create should succeed')
    expect(await service.mergeCategory({ from: 'other', to: alpha.entry.category })).toEqual({ ok: true })
    const created = await service.create({ title: 'Default filing', content: 'Names no category.', tags: [] })
    if (!created.ok || created.entry === undefined) throw new Error('create should succeed')
    expect(created.entry).toMatchObject({ category: 'other', categoryName: 'other' })
    const updated = await service.update({ id: created.entry.id, title: 'Default filing', content: 'Still unnamed.', tags: [] })
    if (!updated.ok || updated.entry === undefined) throw new Error('update should succeed')
    expect(updated.entry).toMatchObject({ category: 'other', categoryName: 'other', createdAt: created.entry.createdAt })
    // Reading the entry back takes the same fallback: its category record is gone.
    const listed = (await service.list()).entries.find(entry => entry.id === created.entry!.id)
    expect(listed).toMatchObject({ category: 'other', categoryName: 'other' })
  })

  it('edits an entry in place and re-files it under a new category name', async () => {
    const { service } = await harness({
      noSessionQuery: true,
      seed: [['e1', entrySeed({
        id: 'e1',
        title: 'Canary window',
        content: 'Two hours.',
        tags: ['deploy'],
        aliases: ['Canary rule', 'freeze window'],
        createdAt: 7,
        updatedAt: 7,
      })]],
    })
    await settle()
    const kept = await service.update({ id: 'e1', title: '  Canary freeze  ', content: 'Four hours.', tags: ['ops', ''] })
    if (!kept.ok || kept.entry === undefined) throw new Error('update should succeed')
    expect(kept.entry).toMatchObject({
      id: 'e1',
      title: 'Canary freeze',
      content: 'Four hours.',
      tags: ['ops'],
      aliases: ['Canary rule', 'freeze window'],
      category: 'other',
      categoryName: 'other',
      createdAt: 7,
    })
    expect(kept.entry.updatedAt).toBeGreaterThan(7)
    const refilled = await service.update({ id: 'e1', title: 'Canary freeze', content: 'Four hours.', tags: ['ops'], category: 'Decisions' })
    if (!refilled.ok || refilled.entry === undefined) throw new Error('update should succeed')
    expect(refilled.entry.categoryName).toBe('Decisions')
    expect((await service.list()).entries.find(entry => entry.id === 'e1')?.categoryName).toBe('Decisions')
  })

  it('logs a failed background capture pass without cancelling later passes', async () => {
    vi.useFakeTimers()
    const { warnings, setSession, emitSessionEvent, modelCalls } = await harness({
      config: withModel({ captureDebounceMs: 1000 }),
      sessionListFails: true,
    })
    await settle()
    setSession({ id: 's1', events: conversation('Canary rollout window') })
    emitSessionEvent('s1', 'turn/end')
    await vi.advanceTimersByTimeAsync(1000)
    const failed = warnings.filter(warning => warning.includes('capture pass failed'))
    expect(failed).toEqual(['knowledge-base: capture pass failed: Error: session list failed'])
    expect(modelCalls).toEqual([])

    emitSessionEvent('s1', 'turn/end')
    await vi.advanceTimersByTimeAsync(1000)
    expect(warnings.filter(warning => warning.includes('capture pass failed'))).toHaveLength(2)
  })

  it('leaves user turns without visible text out of the transcript', async () => {
    const { service, setSession, modelCalls } = await harness({
      config: withModel(),
      replies: [remembers(capturedItem('canary', 'Canary freeze window'))],
    })
    setSession({
      id: 's1',
      events: [
        { type: 'user', text: '' },
        { type: 'user', text: '   ' },
        ...conversation('Canary rollout window'),
      ],
    })
    expect(await service.captureNow({})).toMatchObject({ captured: 1, failed: 0 })
    expect(modelCalls[0]!.input.match(/User: /gu)).toHaveLength(1)
    expect(modelCalls[0]!.input).toContain('User: Canary rollout window.')
  })

  it('cuts the transcript at its character cap before fitting the input', async () => {
    const { service, setSession, modelCalls } = await harness({
      config: withModel({ maxInputBytes: 900 }),
      replies: [remembers(capturedItem('canary', 'Canary rule'))],
    })
    setSession({
      id: 's1',
      // Past the 200 000-character transcript cap, so head/tail fitting never sees the tail.
      events: [
        { type: 'user', text: `HEAD_SENTINEL ${'x'.repeat(200_001)} TAIL_SENTINEL` },
        { type: 'assistant', text: 'Noted.' },
      ],
    })
    await service.captureNow({})
    expect(modelCalls).toHaveLength(1)
    expect(modelCalls[0]!.input).toContain('HEAD_SENTINEL')
    expect(modelCalls[0]!.input).toContain(OMISSION_MARKER)
    expect(modelCalls[0]!.input).not.toContain('TAIL_SENTINEL')
    expect(Buffer.byteLength(modelCalls[0]!.input, 'utf8')).toBeLessThanOrEqual(900)
  })

  it('carries the attempt count across retries of an unchanged conversation', async () => {
    const { service, setSession, modelCalls, readTable } = await harness({
      config: withModel({ maxAttempts: 2 }),
      replies: [
        { error: 'capture model unavailable' },
        { error: 'capture model unavailable' },
        remembers(capturedItem('canary', 'Canary rule')),
      ],
    })
    setSession({ id: 's1', events: conversation('Canary rollout window') })
    expect(await service.captureNow({})).toMatchObject({ captured: 0, failed: 1 })
    expect(await service.captureNow({})).toMatchObject({ captured: 0, failed: 1 })
    expect((await readTable<{ attempts: number }>('captures')).s1).toMatchObject({ attempts: 2 })

    // The cap stops automatic passes, not a person-requested one.
    expect(await service.captureNow({})).toMatchObject({ captured: 1, created: 1, failed: 0, skipped: [] })
    expect(modelCalls).toHaveLength(3)
  })

  it('captures without a title when that snapshot read rejects', async () => {
    const { service, setSession, modelCalls } = await harness({
      config: withModel(),
      replies: [remembers(capturedItem('canary', 'Canary rule'))],
    })
    setSession({ id: 's1', titleResultFails: true, events: conversation('Canary rollout window') })
    expect(await service.captureNow({})).toMatchObject({ captured: 1, failed: 0 })
    expect(modelCalls[0]!.input).not.toContain('Conversation title:')
  })

  it('prunes expired call-budget rows and leaves an unreadable key alone', async () => {
    const { service, setSession, readTable } = await harness({
      config: withModel(),
      replies: [remembers(capturedItem('canary', 'Canary rule'))],
      seedUsage: [
        ['hour-0', { key: 'hour-0', count: 5, updatedAt: 0 }],
        ['day-0', { key: 'day-0', count: 5, updatedAt: 0 }],
        ['hour-legacy', { key: 'hour-legacy', count: 5, updatedAt: 0 }],
      ],
    })
    setSession({ id: 's1', events: conversation('Canary rollout window') })
    expect(await service.captureNow({})).toMatchObject({ captured: 1 })
    const usage = await readTable<{ key: string; count: number; updatedAt: number }>('capture_usage')
    expect(usage['hour-0']).toBeUndefined()
    expect(usage['day-0']).toBeUndefined()
    expect(usage['hour-legacy']).toMatchObject({ count: 5 })
    // A window key becomes a record file name in the `per-record` layout, which
    // rejects anything outside `[a-zA-Z0-9_-]` and fails the whole capture pass.
    expect(Object.keys(usage).every(key => /^[a-zA-Z0-9_-]+$/.test(key))).toBe(true)
  })

  it('ignores a turn that did not end and cancels the capture it still owes', async () => {
    vi.useFakeTimers()
    const { setSession, emitSessionEvent, modelCalls } = await harness({
      config: withModel({ captureDebounceMs: 5_000 }),
      replies: [remembers(capturedItem('canary', 'Canary rule'))],
    })
    await settle()
    setSession({ id: 's1', events: conversation('Canary rollout window') })
    emitSessionEvent('s1', 'turn/start')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(modelCalls).toEqual([])
    emitSessionEvent('s1', 'turn/end')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(modelCalls).toEqual([])
  })
})

describe('organize model inputs and replies', () => {
  it('fits an oversized legacy entry into the model byte budget', async () => {
    const { service, modelCalls } = await harness({
      config: { provider: 'p', model: 'm', maxInputBytes: 256 },
      noSessionQuery: true,
      seed: [[
        'legacy',
        {
          id: 'legacy',
          title: 'Deploy checklist',
          content: `${'x'.repeat(30_000)} TAIL_SENTINEL`,
          tags: [],
          createdAt: 1,
          updatedAt: 1,
        },
      ]],
      replies: [JSON.stringify({ category: 'operation' })],
    })
    expect(await service.organize()).toMatchObject({ scanned: 1, reclassified: 1 })
    const input = modelCalls[0]!.input
    expect(input).toContain('Title: Deploy checklist')
    expect(input).toContain('\n\n…\n\nExisting categories, most-used first:')
    expect(input).not.toContain('TAIL_SENTINEL')
    expect(Buffer.byteLength(input, 'utf8')).toBeLessThanOrEqual(256)
  })

  it('leaves an entry alone when the organize model answers with nothing usable', async () => {
    const { service, warnings } = await harness({
      config: { provider: 'p', model: 'm' },
      noSessionQuery: true,
      seed: [
        ['silent', entrySeed({ id: 'silent', title: 'Runbook', updatedAt: 2 })],
        ['blank', entrySeed({ id: 'blank', title: 'Release note', updatedAt: 1 })],
      ],
      replies: [{ finish: 'tool-calls' }, 'null'],
    })
    expect(await service.organize()).toMatchObject({ scanned: 2, reclassified: 0 })
    expect(warnings.join('\n'))
      .toContain('cannot reclassify entry silent: Error: organize model returned no text')
    expect(warnings.join('\n'))
      .toContain('cannot reclassify entry blank: Error: organize model reply is not a JSON object')
    expect((await service.list()).entries.map(entry => entry.categoryName).sort())
      .toEqual(['other', 'other'])
  })

  it('leaves an entry on its category when the model repeats it', async () => {
    const { service, modelCalls } = await harness({
      config: { provider: 'p', model: 'm' },
      noSessionQuery: true,
      seed: [['legacy', entrySeed({ id: 'legacy', title: 'Deploy checklist', updatedAt: 1 })]],
      replies: ['{"category":"Other"}'],
    })
    expect(await service.organize()).toMatchObject({ scanned: 1, reclassified: 0 })
    expect(modelCalls).toHaveLength(1)
    expect((await service.list()).entries[0]!.categoryName).toBe('other')
  })

  it('names an empty inventory and refuses a budget too small to hold any text', () => {
    expect(renderInventory([])).toBe('No categories exist yet.')
    expect(renderInventory([{ name: 'Deploy', entryCount: 2 }]))
      .toBe('Existing categories, most-used first:\n- Deploy (2 entries)')
    expect(composeInput('User: hello', [], 4_096))
      .toBe('User: hello\n\nNo categories exist yet.')
    expect(headTail('rollback the canary release', Buffer.byteLength(OMISSION_MARKER, 'utf8')))
      .toBe(OMISSION_MARKER)
    expect(headTail('rollback the canary release', -10)).toBe(OMISSION_MARKER)
    expect(() => parseJsonObject('null')).toThrow('organize model reply is not a JSON object')
    expect(() => parseJsonObject('"Deploy"')).toThrow('organize model reply is not a JSON object')
    expect(() => parseJsonObject('[]')).toThrow('organize model reply is not a JSON object')
  })
})

describe('automatic recall edges', () => {
  it('injects nothing when the store holds no match', async () => {
    const { service, preStep } = await harness({ config: { autoRecall: true }, noSessionQuery: true })
    await service.create({ title: 'Canary window', content: 'The canary stays live for two hours.', tags: [] })
    expect(await preStep({ messages: [{ text: 'quantum tunneling notes' }] }))
      .toEqual({ kind: 'enter', texts: ['quantum tunneling notes'] })
  })

  it('reads the query from the last user turn that carries visible text', async () => {
    const { service, preStep } = await harness({ config: { autoRecall: true }, noSessionQuery: true })
    await service.create({ title: 'Canary window', content: 'The canary stays live for two hours.', tags: [] })
    const { texts } = await preStep({
      messages: [
        { text: 'canary' },
        {
          text: '',
          blocks: [
            { type: 'reasoning', text: 'planning the answer' },
            { type: 'text', text: '   ' },
          ],
        },
      ],
    })
    expect(texts[0]).toBe('canary')
    expect(texts[1]).toBe('   ')
    expect(texts[2]).toContain('1. Canary window [other]')
  })

  it('searches the project scope once the working directory names a workspace', async () => {
    const { service, preStep } = await harness({
      config: { autoRecall: true },
      noSessionQuery: true,
      workspaces: { '/repo': 'w1' },
    })
    await service.create({
      title: 'Canary window',
      content: 'The canary stays live for two hours.',
      tags: [],
      category: 'Project',
      scope: { kind: 'project', workspaceId: WorkspaceId('w1') },
    })
    const withoutWorkspace = await preStep({ cwd: '/unregistered', messages: [{ text: 'canary window' }] })
    expect(withoutWorkspace.texts).toEqual(['canary window'])

    const { texts } = await preStep({ cwd: '/repo', messages: [{ text: 'canary window' }] })
    expect(texts[0]).toBe('canary window')
    expect(texts[1]).toContain('1. Canary window [project]')
  })
})

describe('write validation and stored row limits', () => {
  it('returns the field failure from update without rewriting the stored row', async () => {
    const { service } = await harness({
      noSessionQuery: true,
      seed: [['e1', entrySeed({ id: 'e1', title: 'Canary freeze', content: 'Short body.', tags: ['ops'], updatedAt: 1 })]],
    })
    expect(await service.update({
      id: 'e1',
      title: '   ',
      content: 'Roll back within two hours.',
      tags: [],
    })).toMatchObject({ ok: false, message: 'title must not be empty' })
    const { entries } = await service.list()
    expect(entries[0]).toMatchObject({ title: 'Canary freeze', content: 'Short body.', tags: ['ops'] })
  })

  it('caps the tags one request sends at the page limit', async () => {
    const { service } = await harness({ noSessionQuery: true })
    await service.create({
      title: 'Rollback rule',
      content: 'Roll back within two hours.',
      tags: ['Deploy', 'deploy', '', ...Array.from({ length: 22 }, (_, index) => `tag-${index}`)],
    })
    const { entries } = await service.list()
    expect(entries[0]!.tags).toEqual(['Deploy', ...Array.from({ length: 19 }, (_, index) => `tag-${index}`)])
  })

  it('repairs a stored row whose title, tags and aliases predate the limits', async () => {
    const { service } = await harness({
      noSessionQuery: true,
      seed: [[
        'legacy',
        {
          id: 'legacy',
          title: '   ',
          content: 'Roll back within two hours.',
          tags: ['Deploy', 'deploy', '', ...Array.from({ length: 22 }, (_, index) => `tag-${index}`)],
          aliases: ['', 'Rollback', 'rollback', ...Array.from({ length: 9 }, (_, index) => `alias-${index}`)],
          category: 'other',
          createdAt: 1,
          updatedAt: 1,
        },
      ]],
    })
    await settle()
    const { entries } = await service.list()
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      title: '   ',
      tags: ['Deploy', ...Array.from({ length: 19 }, (_, index) => `tag-${index}`)],
      aliases: ['Rollback', ...Array.from({ length: 7 }, (_, index) => `alias-${index}`)],
    })
  })
})

describe('entry source and verification', () => {
  it('marks a page-created entry as user-authored and self-verified', async () => {
    const { service } = await harness({ noSessionQuery: true })
    await settle()
    await service.create({ title: 'Deploy freeze', content: 'Freeze before holidays.', tags: [] })
    const { entries } = await service.list()
    expect(entries[0]).toMatchObject({
      source: 'user',
      confidence: 1,
      projectId: null,
      scopeReason: null,
    })
    expect(entries[0]!.lastVerifiedAt).toBeGreaterThan(0)
  })

  it('raises a captured entry to the verified tier and lowers it back when deleted', async () => {
    const { service } = await harness({
      config: withModel(),
      sessions: [{ id: 's1', events: conversation('Canary rollout window') }],
      replies: [remembers(capturedItem('canary', 'Canary rule'))],
    })
    await settle()
    const [captured] = (await service.list()).entries
    if (captured === undefined) throw new Error('expected one captured entry')
    expect(captured).toMatchObject({ source: 'capture', confidence: 0.5, lastVerifiedAt: null })

    const verified = await service.verify({ id: captured.id })
    if (!verified.ok || verified.entry === undefined) throw new Error('verify should succeed')
    expect(verified.entry).toMatchObject({ source: 'capture', confidence: 0.75 })
    expect(verified.entry.lastVerifiedAt).toBeGreaterThan(0)

    expect(await service.removeEntry({ id: captured.id })).toEqual({ ok: true })
    expect((await service.list()).entries).toHaveLength(0)
  })

  it('lets a user edit claim authorship and re-verification', async () => {
    const { service } = await harness({
      config: withModel(),
      sessions: [{ id: 's1', events: conversation('Canary rollout window') }],
      replies: [remembers(capturedItem('canary', 'Canary rule'))],
    })
    await settle()
    const [captured] = (await service.list()).entries
    if (captured === undefined) throw new Error('expected one captured entry')
    const edited = await service.update({
      id: captured.id,
      title: captured.title,
      content: 'Updated body.',
      tags: [],
    })
    if (!edited.ok || edited.entry === undefined) throw new Error('update should succeed')
    expect(edited.entry).toMatchObject({ source: 'user', confidence: 1 })
    expect(edited.entry.lastVerifiedAt).toBeGreaterThan(0)
  })

  it('drops a stale scope reason when an edit moves the entry to another scope', async () => {
    const { service } = await harness({
      config: withModel(),
      workspaces: { '/repo': 'w1' },
      sessions: [{ id: 's1', cwd: '/repo', events: conversation('Canary rollout window') }],
      replies: [remembers(capturedItem('canary', 'Canary rule'))],
    })
    await settle()
    const [captured] = (await service.list()).entries
    if (captured === undefined) throw new Error('expected one captured entry')
    expect(captured.scopeReason).not.toBeNull()
    const moved = await service.update({
      id: captured.id,
      title: captured.title,
      content: captured.content,
      tags: [],
      scope: { kind: 'user' },
    })
    if (!moved.ok || moved.entry === undefined) throw new Error('update should succeed')
    expect(moved.entry.scope).toEqual({ kind: 'user' })
    expect(moved.entry.scopeReason).toBeNull()
  })

  it('stores no scope reason for an entry that never carried one', async () => {
    const { service } = await harness({ noSessionQuery: true })
    await settle()
    await service.create({ title: 'Deploy freeze', content: 'Freeze.', tags: [] })
    const [created] = (await service.list()).entries
    if (created === undefined) throw new Error('expected one created entry')
    const edited = await service.update({
      id: created.id,
      title: 'Deploy freeze',
      content: 'Freeze now.',
      tags: [],
    })
    if (!edited.ok || edited.entry === undefined) throw new Error('update should succeed')
    expect(edited.entry.scopeReason).toBeNull()
  })

  it('flags a superseded entry when it injects a subject stated twice', async () => {
    vi.useFakeTimers()
    const { service, preStep } = await harness({
      config: { autoRecall: true, recallLimit: 3 },
      noSessionQuery: true,
    })
    await settle()
    await service.create({ title: 'Canary window', content: 'Live for two hours.', tags: [] })
    await vi.advanceTimersByTimeAsync(1000)
    await service.create({ title: 'Canary window', content: 'Live for four hours.', tags: [] })
    const { texts } = await preStep({ messages: [{ text: 'canary' }] })
    expect(texts).toHaveLength(2)
    expect(texts[1]).toContain('possibly superseded by a newer entry')
  })
})
