/** Knowledge page store: read lifecycle, mutation outcomes, and reset semantics. */
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import type {
  KnowledgeBaseCaptureResult,
  KnowledgeBaseEntry,
  KnowledgeBaseOrganizeResult,
  KnowledgeBaseSnapshot,
} from '@deepseek-ai/dsh-knowledge-base/types'
import { describe, expect, it, vi } from 'vitest'
import {
  createKnowledgeSource,
  type KnowledgeBaseRemote,
  type KnowledgeView,
} from '../src/client/knowledge-store.ts'

function entry(id: string, title: string): KnowledgeBaseEntry {
  return {
    id,
    title,
    content: `${title} body`,
    tags: [],
    aliases: [],
    category: 'reference',
    categoryName: 'reference',
    scope: { kind: 'user' },
    source: 'user',
    originSessionIds: [],
    confidence: 1,
    lastVerifiedAt: null,
    projectId: null,
    scopeReason: null,
    createdAt: 1,
    updatedAt: 1,
  }
}

const SNAPSHOT: KnowledgeBaseSnapshot = {
  entries: [entry('a', 'Alpha')],
  categories: [{ id: 'reference', name: 'reference', entryCount: 1 }],
  refreshedAt: 1,
}

const ORGANIZED: KnowledgeBaseOrganizeResult = {
  scanned: 1, imported: 0, entriesCreated: 0, skipped: [], deferred: 0,
  conversationsChecked: 1, conversationsHandled: 0,
  categorized: 0, tagsNormalized: 0,
  duplicatesRemoved: 0, reclassified: 0, consolidated: 0, degraded: 0, redacted: 0, organizedAt: 1,
}

const CAPTURE: KnowledgeBaseCaptureResult = {
  captured: 1, created: 1, redacted: 0, unchanged: 0, skipped: [], deferred: 0, failed: 0, capturedAt: 1,
  conversationsChecked: 1, conversationsHandled: 0,
}

/**
 * A Remote stub whose methods resolve successfully by default; tests override single methods.
 * Each method is returned as a standalone mock so assertions never read a method off the object.
 */
function remoteStub() {
  const list = vi.fn(async () => ({ ok: true, value: SNAPSHOT }) as const)
  const create = vi.fn(async () => ({ ok: true, value: { ok: true } }) as const)
  const update = vi.fn(async () => ({ ok: true, value: { ok: true } }) as const)
  const removeEntry = vi.fn(async () => ({ ok: true, value: { ok: true } }) as const)
  const verify = vi.fn(async () => ({ ok: true, value: { ok: true } }) as const)
  const organize = vi.fn(async () => ({ ok: true, value: ORGANIZED }) as const)
  const capture = vi.fn(async () => ({ ok: true, value: CAPTURE }) as const)
  const remote: KnowledgeBaseRemote = { list, create, update, removeEntry, verify, organize, capture }
  return { remote, list, create, update, removeEntry, verify, organize, capture }
}

/** Subscribe one listener and let the initial read settle. */
async function subscribed(source: ReturnType<typeof createKnowledgeSource>): Promise<() => void> {
  const dispose = source.hooks.knowledge.subscribe(() => {})
  await vi.waitFor(() => { expect(source.hooks.knowledge.getSnapshot().status).toBe('ready') })
  return dispose
}

describe('knowledge source read lifecycle', () => {
  it('loads on the first subscription and publishes ready with the snapshot', async () => {
    const { remote } = remoteStub()
    const source = createKnowledgeSource(remote)
    const seen: KnowledgeView[] = []
    const dispose = source.hooks.knowledge.subscribe(() => { seen.push(source.hooks.knowledge.getSnapshot()) })
    expect(source.hooks.knowledge.getSnapshot().status).toBe('loading')
    await vi.waitFor(() => {
      expect(source.hooks.knowledge.getSnapshot()).toMatchObject({ status: 'ready', busy: false })
    })
    expect(source.hooks.knowledge.getSnapshot().data).toEqual(SNAPSHOT)
    expect(seen.length).toBeGreaterThan(0)
    dispose()
  })

  it('does not start a second read for a co-subscriber', async () => {
    const { remote, list } = remoteStub()
    const source = createKnowledgeSource(remote)
    const first = source.hooks.knowledge.subscribe(() => {})
    await vi.waitFor(() => { expect(source.hooks.knowledge.getSnapshot().status).toBe('ready') })
    const second = source.hooks.knowledge.subscribe(() => {})
    expect(list).toHaveBeenCalledOnce()
    first()
    second()
  })

  it('announces a thrown read as an error notice without data', async () => {
    const { remote } = remoteStub()
    remote.list = vi.fn(async () => { throw new Error('gateway unreachable') })
    const source = createKnowledgeSource(remote)
    source.hooks.knowledge.subscribe(() => {})
    await vi.waitFor(() => { expect(source.hooks.knowledge.getSnapshot().status).toBe('error') })
    expect(source.hooks.knowledge.getSnapshot()).toMatchObject({
      notice: { kind: 'error', text: 'gateway unreachable' },
    })
    expect(source.hooks.knowledge.getSnapshot().data).toBeUndefined()
  })

  it('reports a failed read without an error object as a bare error state', async () => {
    const { remote } = remoteStub()
    remote.list = vi.fn(async () => ({ ok: false, error: new RemoteError('gateway/internal', 'boom', {}) }) as const)
    const source = createKnowledgeSource(remote)
    source.hooks.knowledge.subscribe(() => {})
    await vi.waitFor(() => { expect(source.hooks.knowledge.getSnapshot().status).toBe('error') })
    expect(source.hooks.knowledge.getSnapshot().notice).toBeUndefined()
  })

  it('rereads from the reload action', async () => {
    const { remote, list } = remoteStub()
    const source = createKnowledgeSource(remote)
    const dispose = await subscribed(source)
    await source.onReload()
    expect(list).toHaveBeenCalledTimes(2)
    dispose()
  })
})

describe('knowledge source mutations', () => {
  it('creates an entry, announces success, and rereads', async () => {
    const { remote, create, list } = remoteStub()
    const source = createKnowledgeSource(remote)
    const dispose = await subscribed(source)
    const request = { title: 'Note', content: 'body', tags: [] }
    expect(await source.onCreate(request)).toBe(true)
    expect(source.hooks.knowledge.getSnapshot()).toMatchObject({
      busy: false,
      status: 'ready',
      notice: { kind: 'success', action: 'created', target: 'Note' },
    })
    expect(create).toHaveBeenCalledExactlyOnceWith(request)
    expect(list).toHaveBeenCalledTimes(2)
    dispose()
  })

  it('keeps the page open when the wire failed the create', async () => {
    const { remote, list } = remoteStub()
    remote.create = vi.fn(async () => ({ ok: false, error: new RemoteError('gateway/internal', 'wire failure', {}) }) as const)
    const source = createKnowledgeSource(remote)
    const dispose = await subscribed(source)
    expect(await source.onCreate({ title: 'Note', content: 'body', tags: [] })).toBe(false)
    expect(source.hooks.knowledge.getSnapshot()).toMatchObject({
      busy: false,
      notice: { kind: 'error', text: 'wire failure' },
    })
    expect(list).toHaveBeenCalledOnce()
    dispose()
  })

  it('keeps the page open when the service refused the create', async () => {
    const { remote, list } = remoteStub()
    remote.create = vi.fn(async () => ({
      ok: true,
      value: { ok: false, code: 'invalid', message: 'title must not be empty' },
    } as const))
    const source = createKnowledgeSource(remote)
    const dispose = await subscribed(source)
    expect(await source.onCreate({ title: '', content: 'body', tags: [] })).toBe(false)
    expect(source.hooks.knowledge.getSnapshot()).toMatchObject({
      busy: false,
      notice: { kind: 'error', text: 'title must not be empty' },
    })
    expect(list).toHaveBeenCalledOnce()
    dispose()
  })

  it('reports a thrown create as an Error message', async () => {
    const { remote } = remoteStub()
    remote.create = vi.fn(async () => { throw new Error('assembly fault') })
    const source = createKnowledgeSource(remote)
    const dispose = await subscribed(source)
    expect(await source.onCreate({ title: 'Note', content: 'body', tags: [] })).toBe(false)
    expect(source.hooks.knowledge.getSnapshot()).toMatchObject({
      busy: false,
      notice: { kind: 'error', text: 'assembly fault' },
    })
    dispose()
  })

  it('reports a thrown create as the stringified value for a non-Error refusal', async () => {
    const { remote } = remoteStub()
    remote.create = vi.fn(async () => { throw 'plain refusal' })
    const source = createKnowledgeSource(remote)
    const dispose = await subscribed(source)
    expect(await source.onCreate({ title: 'Note', content: 'body', tags: [] })).toBe(false)
    expect(source.hooks.knowledge.getSnapshot()).toMatchObject({
      busy: false,
      notice: { kind: 'error', text: 'plain refusal' },
    })
    dispose()
  })

  it('updates an entry and announces the updated target', async () => {
    const { remote, update, list } = remoteStub()
    const source = createKnowledgeSource(remote)
    const dispose = await subscribed(source)
    const request = { title: 'Renamed', content: 'body', tags: [] }
    expect(await source.onUpdate('a', request)).toBe(true)
    expect(update).toHaveBeenCalledExactlyOnceWith({ id: 'a', ...request })
    expect(source.hooks.knowledge.getSnapshot()).toMatchObject({
      busy: false,
      notice: { kind: 'success', action: 'updated', target: 'Renamed' },
    })
    expect(list).toHaveBeenCalledTimes(2)
    dispose()
  })

  it('removes an entry, announces the target, and rereads', async () => {
    const { remote, removeEntry, list } = remoteStub()
    const source = createKnowledgeSource(remote)
    const dispose = await subscribed(source)
    await source.onRemove({ id: 'a', title: 'Alpha' })
    expect(removeEntry).toHaveBeenCalledExactlyOnceWith({ id: 'a' })
    expect(source.hooks.knowledge.getSnapshot()).toMatchObject({
      busy: false,
      status: 'ready',
      notice: { kind: 'success', action: 'removed', target: 'Alpha' },
    })
    expect(list).toHaveBeenCalledTimes(2)
    dispose()
  })

  it('reports a failed removal without rereading', async () => {
    const { remote, list } = remoteStub()
    remote.removeEntry = vi.fn(async () => ({
      ok: false,
      error: new RemoteError('gateway/internal', 'unavailable', {}),
    } as const))
    const source = createKnowledgeSource(remote)
    const dispose = await subscribed(source)
    await source.onRemove({ id: 'a', title: 'Alpha' })
    expect(source.hooks.knowledge.getSnapshot()).toMatchObject({
      busy: false,
      notice: { kind: 'error', text: 'unavailable' },
    })
    expect(list).toHaveBeenCalledOnce()
    dispose()
  })

  it('reports a refused removal with the service message', async () => {
    const { remote, list } = remoteStub()
    remote.removeEntry = vi.fn(async () => ({
      ok: true,
      value: { ok: false, code: 'not-found', message: 'knowledge entry a does not exist' },
    } as const))
    const source = createKnowledgeSource(remote)
    const dispose = await subscribed(source)
    await source.onRemove({ id: 'a', title: 'Alpha' })
    expect(source.hooks.knowledge.getSnapshot()).toMatchObject({
      busy: false,
      notice: { kind: 'error', text: 'knowledge entry a does not exist' },
    })
    expect(list).toHaveBeenCalledOnce()
    dispose()
  })

  it('reports a thrown removal through the error text', async () => {
    const { remote } = remoteStub()
    remote.removeEntry = vi.fn(async () => { throw new Error('assembly fault') })
    const source = createKnowledgeSource(remote)
    const dispose = await subscribed(source)
    await source.onRemove({ id: 'a', title: 'Alpha' })
    expect(source.hooks.knowledge.getSnapshot()).toMatchObject({
      busy: false,
      notice: { kind: 'error', text: 'assembly fault' },
    })
    dispose()
  })

  it('confirms an entry, announces the target, and rereads', async () => {
    const { remote, verify, list } = remoteStub()
    const source = createKnowledgeSource(remote)
    const dispose = await subscribed(source)
    await source.onVerify({ id: 'a', title: 'Alpha' })
    expect(verify).toHaveBeenCalledExactlyOnceWith({ id: 'a' })
    expect(source.hooks.knowledge.getSnapshot()).toMatchObject({
      busy: false,
      status: 'ready',
      notice: { kind: 'success', action: 'verified', target: 'Alpha' },
    })
    expect(list).toHaveBeenCalledTimes(2)
    dispose()
  })

  it('reports a failed wire verify without rereading', async () => {
    const { remote, list } = remoteStub()
    remote.verify = vi.fn(async () => ({
      ok: false,
      error: new RemoteError('gateway/internal', 'unavailable', {}),
    } as const))
    const source = createKnowledgeSource(remote)
    const dispose = await subscribed(source)
    await source.onVerify({ id: 'a', title: 'Alpha' })
    expect(source.hooks.knowledge.getSnapshot()).toMatchObject({
      busy: false,
      notice: { kind: 'error', text: 'unavailable' },
    })
    expect(list).toHaveBeenCalledOnce()
    dispose()
  })

  it('reports a refused verify with the service message', async () => {
    const { remote, list } = remoteStub()
    remote.verify = vi.fn(async () => ({
      ok: true,
      value: { ok: false, code: 'not-found', message: 'knowledge entry a does not exist' },
    } as const))
    const source = createKnowledgeSource(remote)
    const dispose = await subscribed(source)
    await source.onVerify({ id: 'a', title: 'Alpha' })
    expect(source.hooks.knowledge.getSnapshot()).toMatchObject({
      busy: false,
      notice: { kind: 'error', text: 'knowledge entry a does not exist' },
    })
    expect(list).toHaveBeenCalledOnce()
    dispose()
  })

  it('reports a thrown verify through the error text', async () => {
    const { remote } = remoteStub()
    remote.verify = vi.fn(async () => { throw new Error('assembly fault') })
    const source = createKnowledgeSource(remote)
    const dispose = await subscribed(source)
    await source.onVerify({ id: 'a', title: 'Alpha' })
    expect(source.hooks.knowledge.getSnapshot()).toMatchObject({
      busy: false,
      notice: { kind: 'error', text: 'assembly fault' },
    })
    dispose()
  })

  it('organizes, announces the counts, and rereads', async () => {
    const { remote, organize, list } = remoteStub()
    const source = createKnowledgeSource(remote)
    const dispose = await subscribed(source)
    await source.onOrganize()
    expect(organize).toHaveBeenCalledOnce()
    expect(source.hooks.knowledge.getSnapshot()).toMatchObject({
      busy: false,
      status: 'ready',
      notice: { kind: 'success', action: 'organized', organized: ORGANIZED },
    })
    expect(list).toHaveBeenCalledTimes(2)
    dispose()
  })

  it('reports a failed organize without rereading', async () => {
    const { remote, list } = remoteStub()
    remote.organize = vi.fn(async () => ({
      ok: false,
      error: new RemoteError('gateway/internal', 'unavailable', {}),
    } as const))
    const source = createKnowledgeSource(remote)
    const dispose = await subscribed(source)
    await source.onOrganize()
    expect(source.hooks.knowledge.getSnapshot()).toMatchObject({
      busy: false,
      notice: { kind: 'error', text: 'unavailable' },
    })
    expect(list).toHaveBeenCalledOnce()
    dispose()
  })

  it('reports a thrown organize through the error text', async () => {
    const { remote } = remoteStub()
    remote.organize = vi.fn(async () => { throw new Error('assembly fault') })
    const source = createKnowledgeSource(remote)
    const dispose = await subscribed(source)
    await source.onOrganize()
    expect(source.hooks.knowledge.getSnapshot()).toMatchObject({
      busy: false,
      notice: { kind: 'error', text: 'assembly fault' },
    })
    dispose()
  })

  it('clears the notice on dismissal', async () => {
    const { remote } = remoteStub()
    const source = createKnowledgeSource(remote)
    const dispose = await subscribed(source)
    await source.onCreate({ title: 'Note', content: 'body', tags: [] })
    expect(source.hooks.knowledge.getSnapshot().notice).toBeDefined()
    source.onDismissNotice()
    expect(source.hooks.knowledge.getSnapshot().notice).toBeUndefined()
    dispose()
  })

  it('resets to a blank loading view once the last subscriber leaves and rereads on re-subscribe', async () => {
    const { remote, list } = remoteStub()
    const source = createKnowledgeSource(remote)
    const dispose = source.hooks.knowledge.subscribe(() => {})
    await vi.waitFor(() => { expect(source.hooks.knowledge.getSnapshot().status).toBe('ready') })
    dispose()
    expect(source.hooks.knowledge.getSnapshot()).toEqual({ status: 'loading', busy: false })
    source.hooks.knowledge.subscribe(() => {})
    await vi.waitFor(() => { expect(source.hooks.knowledge.getSnapshot().status).toBe('ready') })
    expect(list).toHaveBeenCalledTimes(2)
  })
})

describe('knowledge source change notifications and capture', () => {
  it('rereads on an external change while a page is mounted', async () => {
    const { remote, list } = remoteStub()
    const source = createKnowledgeSource(remote)
    const dispose = await subscribed(source)
    source.refresh()
    await vi.waitFor(() => { expect(list).toHaveBeenCalledTimes(2) })
    dispose()
  })

  it('ignores an external change while no page is mounted', () => {
    const { remote, list } = remoteStub()
    const source = createKnowledgeSource(remote)
    source.refresh()
    expect(list).not.toHaveBeenCalled()
  })

  it('re-captures a skipped conversation with force and rereads', async () => {
    const { remote, capture, list } = remoteStub()
    const source = createKnowledgeSource(remote)
    const dispose = await subscribed(source)
    await source.onCapture({ sessionId: 's1', title: 'Alpha' })
    expect(capture).toHaveBeenCalledExactlyOnceWith({ sessionId: 's1', force: true })
    expect(source.hooks.knowledge.getSnapshot()).toMatchObject({
      busy: false,
      status: 'ready',
      notice: { kind: 'success', action: 'captured', target: 'Alpha' },
    })
    expect(list).toHaveBeenCalledTimes(2)
    dispose()
  })

  it('reports a failed wire capture without rereading', async () => {
    const { remote, list } = remoteStub()
    remote.capture = vi.fn(async () => ({
      ok: false,
      error: new RemoteError('gateway/internal', 'unavailable', {}),
    } as const))
    const source = createKnowledgeSource(remote)
    const dispose = await subscribed(source)
    await source.onCapture({ sessionId: 's1', title: 'Alpha' })
    expect(source.hooks.knowledge.getSnapshot()).toMatchObject({
      busy: false,
      notice: { kind: 'error', text: 'unavailable' },
    })
    expect(list).toHaveBeenCalledOnce()
    dispose()
  })

  it('reports a thrown capture through the error text', async () => {
    const { remote } = remoteStub()
    remote.capture = vi.fn(async () => { throw new Error('assembly fault') })
    const source = createKnowledgeSource(remote)
    const dispose = await subscribed(source)
    await source.onCapture({ sessionId: 's1', title: 'Alpha' })
    expect(source.hooks.knowledge.getSnapshot()).toMatchObject({
      busy: false,
      notice: { kind: 'error', text: 'assembly fault' },
    })
    dispose()
  })
})
