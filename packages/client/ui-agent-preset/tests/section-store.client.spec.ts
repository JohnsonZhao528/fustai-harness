import { describe, expect, it, vi } from 'vitest'
import { AgentPresetSectionController } from '../src/client/section-store.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { AgentPresetRow } from '@deepseek-ai/dsh-agent-preset-registry/types'
import { en } from '../src/client/locales.ts'

/** One loader bundle row as the plugin manager reports it. */
interface TestBundleRow { rowId: string; moduleName: string }
/** One installed bundle as the plugin manager reports it. */
interface TestBundle { name: string; removable: boolean; rows: TestBundleRow[] }
type BundleList = { ok: true; value: TestBundle[] } | { ok: false; error: { message: string } }
type BundleRemoval = { ok: true; value: { application: 'applied' | 'restart-required' | 'overridden' | 'cancelled' | 'failed'; error?: { code?: string; diagnostic?: string } } }
  | { ok: false; error: { message: string } }

function fixture() {
  const form = createSnapshotStore<ConfigFormSnapshot<{ selectedDefault: string }>>({
    status: 'ready', writable: true, revision: 7, value: { selectedDefault: 'minimal' }, base: {}, user: {},
  })
  const remote = { agentPresets: {
    list: vi.fn(async (): Promise<{ ok: true; value: { presets: AgentPresetRow[] } }> => ({
      ok: true, value: { presets: [{ id: 'standard', isDefault: true }] },
    })),
    read: vi.fn(async (id: string) => ({ ok: true as const, value: { agentPreset: id, name: 'Standard', content: '- name: fs\n' } })),
  }, settings: {
    update: vi.fn(async (_ns: string, _patch: { selectedDefault: string }, _revision?: number) => ({ ok: true as const, value: {} })),
  }, pluginManager: {
    listBundles: vi.fn(async (): Promise<BundleList> => ({ ok: true, value: [] })),
    removeBundle: vi.fn(async (_name: string): Promise<BundleRemoval> => ({ ok: true, value: { application: 'applied' as const } })),
  } }
  const controller = new AgentPresetSectionController({ remote, configForms: { get: () => form },
    locale: { bind: () => (key: keyof typeof en) => en[key] },
  } as never)
  return { remote, controller, form, state: () => controller.store.getSnapshot() }
}

describe('the preset roster', () => {
  it('reads the roster once for simultaneous loads and surfaces failed reads', async () => {
    const { controller, remote, state } = fixture()
    await Promise.all([controller.load(), controller.load()])
    expect(remote.agentPresets.list).toHaveBeenCalledOnce()
    expect(state()).toMatchObject({ status: 'ready', rows: [{ id: 'standard', isDefault: true }], view: null })
    remote.agentPresets.list.mockRejectedValueOnce(new Error('offline'))
    await controller.load()
    expect(state()).toMatchObject({ status: 'error', error: 'offline' })
    remote.agentPresets.list.mockResolvedValueOnce({ ok: false, error: { message: 'refused' } } as never)
    await controller.load()
    expect(state().error).toBe('refused')
    remote.agentPresets.list.mockRejectedValueOnce('gone')
    await controller.load()
    expect(state().error).toBe('gone')
  })

  it('opens one declared composition for reading and keeps a failed read out of the viewer', async () => {
    const { controller, remote, state } = fixture()
    await controller.view('standard')
    expect(remote.agentPresets.read).toHaveBeenCalledWith('standard')
    expect(state().view).toEqual({ id: 'standard', title: 'Standard', content: '- name: fs\n' })
    controller.closeView()
    expect(state().view).toBeNull()
    remote.agentPresets.read.mockResolvedValueOnce({ ok: true, value: { agentPreset: 'mine', content: '[]\n' } } as never)
    await controller.view('mine')
    expect(state().view).toEqual({ id: 'mine', title: 'mine', content: '[]\n' })
    remote.agentPresets.read.mockResolvedValueOnce({ ok: false, error: { message: 'Unknown agent preset: gone' } } as never)
    await controller.view('gone')
    expect(state()).toMatchObject({ view: null, error: 'Unknown agent preset: gone' })
    remote.agentPresets.read.mockRejectedValueOnce(new Error('offline'))
    await controller.view('standard')
    expect(state()).toMatchObject({ view: null, error: 'offline' })
  })

  it('ignores a read that settles after the viewer closes or a newer read opens', async () => {
    const { controller, remote, state } = fixture()
    const late = Promise.withResolvers<Awaited<ReturnType<typeof remote.agentPresets.read>>>()
    remote.agentPresets.read.mockImplementationOnce(() => late.promise)
    const first = controller.view('standard')
    controller.closeView()
    late.resolve({ ok: true, value: { agentPreset: 'standard', name: 'Standard', content: 'old' } })
    await first
    expect(state().view).toBeNull()

    const failed = Promise.withResolvers<Awaited<ReturnType<typeof remote.agentPresets.read>>>()
    remote.agentPresets.read.mockImplementationOnce(() => failed.promise)
    const stale = controller.view('standard')
    await controller.view('mine')
    failed.reject(new Error('stale read'))
    await stale
    expect(state()).toMatchObject({ error: null, view: { id: 'mine', content: '- name: fs\n' } })
  })

  it('keeps default selection and blank-session synchronization on their existing settings path', async () => {
    const { controller, remote, state } = fixture()
    const sync = vi.fn(async () => undefined)
    await controller.makeDefault('standard', sync)
    expect(remote.settings.update).toHaveBeenCalledWith('agent-preset-registry', { selectedDefault: 'standard' }, undefined)
    expect(sync).toHaveBeenCalledWith('standard')
    remote.settings.update.mockRejectedValueOnce(new Error('read only'))
    await controller.makeDefault('minimal')
    expect(state()).toMatchObject({ saving: false, error: 'read only' })
  })

  it('prevents a second default write and reports blank-session synchronization failures', async () => {
    const { controller, remote, state } = fixture()
    let release!: () => void
    const wait = new Promise<void>((resolve) => { release = resolve })
    remote.settings.update.mockImplementationOnce(async () => { await wait; return { ok: true, value: {} } })
    const pending = controller.makeDefault('standard', async () => 'Session already started')
    await controller.makeDefault('standard')
    expect(remote.settings.update).toHaveBeenCalledOnce()
    release()
    await pending
    expect(state().error).toBe('Session already started')
  })

  it('skips blank-session synchronization when the roster marks no default', async () => {
    const { controller, remote } = fixture()
    const sync = vi.fn(async () => undefined)
    remote.agentPresets.list.mockResolvedValueOnce({ ok: true, value: { presets: [{ id: 'standard', isDefault: false }] } })

    await controller.makeDefault('standard', sync)

    expect(remote.settings.update).toHaveBeenCalledOnce()
    expect(sync).not.toHaveBeenCalled()
  })
})

describe('Coding Tools default reconciliation', () => {
  function setup(defaultId = 'minimal', name?: string) {
    const f = fixture()
    let rows: AgentPresetRow[] = [
      { id: 'standard', isDefault: defaultId === 'standard' },
      ...(defaultId === 'standard' ? [] : [{ id: defaultId, isDefault: true, ...(name === undefined ? {} : { name }) }]),
    ]
    f.remote.agentPresets.list.mockImplementation(async () => ({ ok: true, value: { presets: rows } }))
    f.remote.settings.update.mockImplementation(async (_ns, patch) => {
      rows = rows.map(row => ({ ...row, isDefault: row.id === patch.selectedDefault }))
      return { ok: true, value: {} }
    })
    return { ...f, rows: () => rows, setRows: (next: AgentPresetRow[]) => { rows = next } }
  }

  it.each(['ptc', 'minimal'])('saves Standard instead of built-in %s with the accepted revision', async (id) => {
    const f = setup(id)
    await f.controller.reconcileCodingTools(() => true)
    expect(f.remote.settings.update).toHaveBeenCalledExactlyOnceWith('agent-preset-registry', { selectedDefault: 'standard' }, 7)
    expect(f.state().rows.find(row => row.isDefault)?.id).toBe('standard')
    expect(f.state().error).toBeNull()
    await f.controller.reconcileCodingTools(() => true)
    expect(f.remote.settings.update).toHaveBeenCalledOnce()
  })

  it.each([['standard', undefined], ['cordis', undefined], ['custom', 'Custom'], ['ptc', 'My PTC'], ['minimal', 'My Minimal']] as const)(
    'preserves the allowed default %s (%s)', async (id, name) => {
      const f = setup(id, name)
      await f.controller.reconcileCodingTools(() => true)
      expect(f.remote.settings.update).not.toHaveBeenCalled()
      expect(f.rows().find(row => row.isDefault)?.id).toBe(id)
    },
  )

  it.each([
    { status: 'loading' as const }, { status: 'unavailable' as const },
    { writable: false }, { revision: undefined },
  ])('does not write without a writable accepted Host form: %j', async (patch) => {
    const f = setup()
    f.form.set({ ...f.form.getSnapshot(), ...patch })
    await f.controller.reconcileCodingTools(() => true)
    expect(f.remote.settings.update).not.toHaveBeenCalled()
  })

  it.each([false, true])('waits for a pending default write and checks the latest toggle (re-enabled: %s)', async (reEnabled) => {
    const f = setup('standard')
    f.setRows([{ id: 'standard', isDefault: true }, { id: 'minimal', isDefault: false }])
    const reply = Promise.withResolvers<undefined>()
    f.remote.settings.update.mockImplementationOnce(async () => {
      await reply.promise
      f.setRows([{ id: 'standard', isDefault: false }, { id: 'minimal', isDefault: true }])
      return { ok: true, value: {} }
    })
    const pending = f.controller.makeDefault('minimal')
    let off = true
    const reconcile = f.controller.reconcileCodingTools(() => off)
    expect(f.remote.settings.update).toHaveBeenCalledOnce()
    if (reEnabled) off = false
    reply.resolve(undefined)
    await Promise.all([pending, reconcile])
    expect(f.remote.settings.update).toHaveBeenCalledTimes(reEnabled ? 1 : 2)
    expect(f.state().rows.find(row => row.isDefault)?.id).toBe(reEnabled ? 'minimal' : 'standard')
  })

  it('rechecks the toggle after a roster read', async () => {
    const f = setup()
    const roster = Promise.withResolvers<{ ok: true; value: { presets: AgentPresetRow[] } }>()
    f.remote.agentPresets.list.mockImplementationOnce(() => roster.promise)
    let off = true
    const pending = f.controller.reconcileCodingTools(() => off)
    off = false
    roster.resolve({ ok: true, value: { presets: f.rows() } })
    await pending
    expect(f.remote.settings.update).not.toHaveBeenCalled()
  })

  it.each([false, true])('reports unavailable Standard without a default write (broken: %s)', async (broken) => {
    const f = setup()
    f.setRows([{ id: 'minimal', isDefault: true }, ...(broken ? [{ id: 'standard', isDefault: false, broken: 'Missing plugin' }] : [])])
    await f.controller.reconcileCodingTools(() => true)
    expect(f.remote.settings.update).not.toHaveBeenCalled()
    expect(f.state().error).toBe(en.standardUnavailable)
    expect(f.state().rows.find(row => row.isDefault)?.id).toBe('minimal')
  })

  it('reports one refused reset without hiding the actual default or retrying itself', async () => {
    const f = setup()
    f.remote.settings.update.mockResolvedValueOnce({ ok: false, error: { message: 'Revision changed' } } as never)
    await f.controller.reconcileCodingTools(() => true)
    expect(f.remote.settings.update).toHaveBeenCalledOnce()
    expect(f.state()).toMatchObject({ saving: false, error: 'Revision changed' })
    expect(f.state().rows.find(row => row.isDefault)?.id).toBe('minimal')
  })
})

describe('deleting a custom preset', () => {
  const presetBundle = (name: string, id: string, removable = true): TestBundle => ({
    name, removable, rows: [{ rowId: `preset-${id}`, moduleName: '@deepseek-ai/dsh-agent-preset' }],
  })

  it('offers deletion only for presets a removable bundle declares', async () => {
    const { controller, remote, state } = fixture()
    remote.agentPresets.list.mockResolvedValueOnce({ ok: true, value: { presets: [
      { id: 'standard', isDefault: true }, { id: 'mine', isDefault: false }, { id: 'wrapped', isDefault: false },
      { id: 'coding', isDefault: false }, { id: 'cordis', isDefault: false },
    ] } })
    remote.pluginManager.listBundles.mockResolvedValueOnce({ ok: true, value: [
      presetBundle('my-mode', 'mine'),
      presetBundle('locked-mode', 'locked', false),
      // A bundle may declare its preset through a wrapper module of its own.
      { name: 'video-tools', removable: true, rows: [{ rowId: 'preset-wrapped', moduleName: 'video-tools/presets/wrapped' }] },
      { name: 'other', removable: true, rows: [
        { rowId: 'preset-elsewhere', moduleName: '@deepseek-ai/dsh-agent-preset' },
        { rowId: 'not-a-preset', moduleName: '@deepseek-ai/dsh-agent-preset' },
      ] },
      // An installed bundle can reuse a shipped preset's row id; the shipped row is
      // then the user's declaration, so it stays deletable.
      presetBundle('my-coding', 'coding'),
      presetBundle('shipped-cordis', 'cordis', false),
    ] })
    await controller.load()
    expect(state()).toMatchObject({ status: 'ready', removable: ['mine', 'wrapped', 'coding'] })
  })

  it('keeps the roster readable when the plugin manager refuses to list bundles', async () => {
    const { controller, remote, state } = fixture()
    remote.pluginManager.listBundles.mockResolvedValueOnce({ ok: false, error: { message: 'unavailable' } })
    await controller.load()
    expect(state()).toMatchObject({ status: 'ready', error: null, removable: [] })
  })

  it('removes the bundle that declares the preset and refreshes the roster', async () => {
    const { controller, remote, state } = fixture()
    await controller.load()
    remote.pluginManager.listBundles.mockResolvedValue({ ok: true, value: [presetBundle('my-mode', 'mine')] })
    await controller.remove('mine')
    expect(remote.pluginManager.removeBundle).toHaveBeenCalledExactlyOnceWith('my-mode')
    expect(remote.agentPresets.list).toHaveBeenCalledTimes(2)
    expect(remote.settings.update).not.toHaveBeenCalled()
    expect(state()).toMatchObject({ saving: false, error: null, notice: null })
  })

  it('falls back to Standard and synchronizes a blank task when the default is deleted', async () => {
    const { controller, remote } = fixture()
    let deleted = false
    remote.agentPresets.list.mockImplementation(async () => ({ ok: true, value: { presets: deleted
      ? [{ id: 'standard', isDefault: true }]
      : [{ id: 'standard', isDefault: false }, { id: 'mine', isDefault: true }] } }))
    remote.pluginManager.listBundles.mockImplementation(async () => ({ ok: true, value: deleted ? [] : [presetBundle('my-mode', 'mine')] }))
    remote.pluginManager.removeBundle.mockImplementation(async () => {
      deleted = true
      return { ok: true, value: { application: 'applied' } }
    })
    await controller.load()
    const sync = vi.fn(async () => undefined)
    await controller.remove('mine', sync)
    expect(remote.settings.update).toHaveBeenCalledExactlyOnceWith('agent-preset-registry', { selectedDefault: 'standard' }, undefined)
    expect(sync).toHaveBeenCalledExactlyOnceWith('standard')
  })

  it('reports a preset no removable bundle declares instead of removing anything', async () => {
    const { controller, remote, state } = fixture()
    await controller.load()
    await controller.remove('mine')
    expect(remote.pluginManager.removeBundle).not.toHaveBeenCalled()
    expect(state().error).toBe(en.removeUnavailable)
  })

  it('surfaces a refused bundle list, a failed removal, and a refused removal', async () => {
    const { controller, remote, state } = fixture()
    await controller.load()
    remote.pluginManager.listBundles.mockResolvedValueOnce({ ok: false, error: { message: 'no manager' } })
    await controller.remove('mine')
    expect(state().error).toBe('no manager')

    remote.pluginManager.listBundles.mockResolvedValue({ ok: true, value: [presetBundle('my-mode', 'mine')] })
    remote.pluginManager.removeBundle.mockResolvedValueOnce({ ok: true, value: { application: 'failed', error: { diagnostic: 'restart blocked' } } })
    await controller.remove('mine')
    expect(state().error).toBe('restart blocked')

    remote.pluginManager.removeBundle.mockResolvedValueOnce({ ok: true, value: { application: 'failed' } })
    await controller.remove('mine')
    expect(state().error).toBe(en.removeFailed)

    remote.pluginManager.removeBundle.mockResolvedValueOnce({ ok: false, error: { message: 'locked' } })
    await controller.remove('mine')
    expect(state().error).toBe('locked')
  })

  it('reports a removal another configuration blocks as still provided', async () => {
    const { controller, remote, state } = fixture()
    await controller.load()
    remote.pluginManager.listBundles.mockResolvedValue({ ok: true, value: [presetBundle('my-mode', 'mine')] })
    remote.pluginManager.removeBundle.mockResolvedValueOnce({ ok: true, value: { application: 'failed', error: { code: 'bundle-in-use' } } })
    await controller.remove('mine')
    expect(state().error).toBe(en.removeOverridden)
  })

  it('keeps the restart notice and a preset another configuration still provides', async () => {
    const { controller, remote, state } = fixture()
    await controller.load()
    remote.pluginManager.listBundles.mockResolvedValue({ ok: true, value: [presetBundle('my-mode', 'mine')] })
    remote.pluginManager.removeBundle.mockResolvedValueOnce({ ok: true, value: { application: 'restart-required' } })
    await controller.remove('mine')
    expect(state()).toMatchObject({ error: null, notice: en.removeRestartRequired, saving: false })

    remote.pluginManager.removeBundle.mockResolvedValueOnce({ ok: true, value: { application: 'overridden' } })
    await controller.remove('mine')
    expect(state().notice).toBe(en.removeOverridden)
    expect(remote.settings.update).not.toHaveBeenCalled()
  })
})
