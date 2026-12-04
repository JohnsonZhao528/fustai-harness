// @vitest-environment jsdom
/**
 * ui-knowledge-base halves: the node apply stays inert, and the browser half
 * registers the Knowledge main panel and its sidebar row over real slot and
 * locale services with a scripted knowledge Remote. The main entry injects the
 * one shared page source, the sidebar label resolves through the registered
 * dictionaries, and disposal drops both contributions (HMR safety).
 */
import { Context, Service } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { KnowledgeBaseOrganizeResult, KnowledgeBaseSnapshot } from '@deepseek-ai/dsh-knowledge-base/types'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { resolveSlotLabel, type StoredEntry } from '@deepseek-ai/dsh-client-ui-slots'
import { cleanup } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'
import type { KnowledgeInjected } from '../src/client/knowledge-store.ts'
import { NS, en, zh } from '../src/client/locales.ts'
import { apply as nodeApply } from '../src/index.ts'

afterEach(cleanup)

const Empty = () => null

const SNAPSHOT: KnowledgeBaseSnapshot = {
  entries: [],
  categories: [{ id: 'other', name: 'other', entryCount: 0 }],
  refreshedAt: 1,
}

const ORGANIZED: KnowledgeBaseOrganizeResult = {
  scanned: 0, imported: 0, entriesCreated: 0, skipped: [], deferred: 0,
  conversationsChecked: 0, conversationsHandled: 0,
  categorized: 0, tagsNormalized: 0,
  duplicatesRemoved: 0, reclassified: 0, consolidated: 0, degraded: 0, redacted: 0, organizedAt: 1,
}

/** The knowledge Remote methods the page source binds; every method succeeds. */
function knowledgeRemote(): Record<string, ReturnType<typeof vi.fn>> {
  return {
    list: vi.fn(async () => ({ ok: true, value: SNAPSHOT })),
    create: vi.fn(async () => ({ ok: true, value: { ok: true } })),
    update: vi.fn(async () => ({ ok: true, value: { ok: true } })),
    removeEntry: vi.fn(async () => ({ ok: true, value: { ok: true } })),
    verify: vi.fn(async () => ({ ok: true, value: { ok: true } })),
    organize: vi.fn(async () => ({ ok: true, value: ORGANIZED })),
    capture: vi.fn(async () => ({
      ok: true,
      value: {
        captured: 0, created: 0, redacted: 0, unchanged: 0, skipped: [], deferred: 0, failed: 0, capturedAt: 1,
      },
    })),
  }
}

/** A Service preserves the namespace lookup shape the inject face declares. */
class RemoteStub extends Service {
  /** Forwarded-event listeners keyed by event name. */
  readonly forwarded = new Map<string, Set<() => void>>()

  constructor(ctx: Context) {
    super(ctx, 'remote')
  }

  /**
   * Register a forwarded-event listener.
   * @param event - forwarded event name.
   * @param listener - callback the Host forwards the event to.
   * @returns disposer removing the listener.
   */
  $on(event: string, listener: () => void): () => void {
    const set = this.forwarded.get(event) ?? new Set<() => void>()
    set.add(listener)
    this.forwarded.set(event, set)
    return () => { set.delete(listener) }
  }

  /**
   * Deliver one forwarded event to its listeners.
   * @param event - forwarded event name.
   */
  fire(event: string): void {
    for (const listener of this.forwarded.get(event) ?? []) listener()
  }
}

/**
 * Boot the browser half over real slot/locale services, the Remote stub, and
 * the two root seats (`main`, `sidebar.panellist`) the shell declares.
 */
async function bench() {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SlotRegistry).await()
  const stub = new RemoteStub(ctx)
  const remote = knowledgeRemote()
  ctx.provide('remote.knowledgeBase', remote)
  const locale = new LocaleRuntime(ctx)
  ctx.provide('locale', locale)
  ctx.slots.installLocale(locale)
  ctx.slots.register({
    name: 'root',
    children: {
      main: { kind: 'keyed', scope: 'root' },
      'sidebar.panellist': { kind: 'list', scope: 'root' },
    },
  } as never, Empty as never)
  const fiber = ctx.plugin({ inject: [...inject], apply })
  return { ctx, fiber, remote, locale, stub }
}

/** Read the one registered entry of a slot, failing the test when absent. */
function entryOf(ctx: Context, key: 'main' | 'sidebar.panellist'): StoredEntry {
  const entry = ctx.slots.entries(key)[0]
  if (entry === undefined) throw new Error(`no entry registered for ${key}`)
  return entry
}

/** Read the inject face one registered entry carries; stored entries are type-erased. */
function injectedFace(entry: StoredEntry): KnowledgeInjected {
  const face: unknown = entry.inject?.()
  if (face === undefined) throw new Error('slot entry injected no face')
  return face as KnowledgeInjected
}

/** Read a stored component's display name; stored entries are type-erased. */
function componentName(entry: StoredEntry): string | undefined {
  const name: unknown = (entry.component as { name?: unknown }).name
  return typeof name === 'string' ? name : undefined
}

describe('ui-knowledge-base node half', () => {
  it('keeps the node half inert', () => {
    expect(() => { nodeApply() }).not.toThrow()
  })
})

describe('ui-knowledge-base browser half', () => {
  it('declares only the services used by registration', () => {
    expect(inject).toEqual(['slots', 'locale', 'remote', 'remote.knowledgeBase'])
  })

  it('registers the Knowledge page, its sidebar row, and both dictionaries', async () => {
    const { ctx, fiber, locale } = await bench()
    await fiber.await()
    locale.setLocale('en')

    const panel = entryOf(ctx, 'main')
    expect(componentName(panel)).toBe('KnowledgeBasePage')
    expect(panel.options).toMatchObject({ key: 'knowledge' })
    expect(panel.locale).toBe(NS)

    const row = entryOf(ctx, 'sidebar.panellist')
    expect(componentName(row)).toBe('KnowledgeBaseIcon')
    expect(row.options).toMatchObject({ id: 'knowledge', order: 10 })
    expect(row.locale).toBe(NS)
    expect(resolveSlotLabel(row.options.label)).toBe(en['panel'])

    const translate = locale.bind(NS)
    expect(translate('title')).toBe(en['title'])
    locale.setLocale('zh')
    expect(resolveSlotLabel(row.options.label)).toBe(zh['panel'])
    expect(translate('title')).toBe(zh['title'])
  })

  it('injects the shared page source that rereads through the knowledge Remote', async () => {
    const { ctx, fiber, remote } = await bench()
    await fiber.await()
    const face = injectedFace(entryOf(ctx, 'main'))
    const dispose = face.hooks.knowledge.subscribe(() => {})
    try {
      await vi.waitFor(() => { expect(face.hooks.knowledge.getSnapshot().status).toBe('ready') })
      expect(remote.list).toHaveBeenCalledOnce()
      await face.onReload()
      expect(remote.list).toHaveBeenCalledTimes(2)
      await face.onOrganize()
      expect(remote.organize).toHaveBeenCalledOnce()
    } finally {
      dispose()
    }
  })

  it('rereads the shared page source when the Host forwards a knowledge-base change', async () => {
    const { ctx, fiber, remote, stub } = await bench()
    await fiber.await()
    const face = injectedFace(entryOf(ctx, 'main'))
    const dispose = face.hooks.knowledge.subscribe(() => {})
    try {
      await vi.waitFor(() => { expect(face.hooks.knowledge.getSnapshot().status).toBe('ready') })
      expect(remote.list).toHaveBeenCalledOnce()
      stub.fire('knowledge-base/changed')
      await vi.waitFor(() => { expect(remote.list).toHaveBeenCalledTimes(2) })
    } finally {
      dispose()
    }
  })

  it('drops the page, the sidebar row, and the dictionaries with its fiber (HMR safety)', async () => {
    const { ctx, fiber, locale } = await bench()
    await fiber.await()
    const translate = locale.bind(NS)
    expect(translate('title')).toBe(en['title'])

    await fiber.dispose()
    expect(ctx.slots.entries('main')).toEqual([])
    expect(ctx.slots.entries('sidebar.panellist')).toEqual([])
    expect(translate('title')).not.toBe(en['title'])
  })
})
