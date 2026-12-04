/** Preset roster, the new-task default and the read-only composition viewer for the settings section. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { AgentPresetRow } from '@deepseek-ai/dsh-agent-preset-registry/types'
import { AGENT_PRESET_SETTINGS_NS, requiresCodingTools, writeDefaultPreset } from './settings-store.ts'

/** The read-only composition viewer over one preset. */
export interface PresetView {
  /** The preset being read. */
  id: string
  /** Display name the preset published, or its id. */
  title: string
  /** The declared child plugin list as YAML. */
  content: string
}
/** Settings page state. */
export interface AgentPresetSectionState {
  status: 'idle' | 'loading' | 'ready' | 'error'
  error: string | null
  saving: boolean
  rows: readonly AgentPresetRow[]
  /** Preset ids a removable bundle declares; those cards are the user's own, so they
   * group as custom and can be deleted here even when they reuse a shipped preset id. */
  removable: readonly string[]
  /** A completed change that still needs a restart (or was overridden), or null. */
  notice: string | null
  /** The open viewer, or null. */
  view: PresetView | null
}
const INITIAL: AgentPresetSectionState = {
  status: 'idle', error: null, saving: false, rows: [], removable: [], notice: null, view: null,
}
const message = (error: unknown): string => error instanceof Error ? error.message : String(error)
/** Loader row id a preset declaration uses for preset `id`. */
const presetRowId = (id: string): string => `preset-${id}`
const PRESET_ROW_PREFIX = 'preset-'

/** Loads the roster, writes the default, and reads one composition at a time. */
export class AgentPresetSectionController {
  /** Observable roster, selection and viewer state. */
  readonly store: SnapshotStore<AgentPresetSectionState> = createSnapshotStore(INITIAL)
  private loading: Promise<void> | undefined
  private pendingSave: Promise<void> | undefined
  private viewRequest = 0
  constructor(private readonly ctx: Context) {}

  private set(patch: Partial<AgentPresetSectionState>): void { this.store.set({ ...this.store.getSnapshot(), ...patch }) }

  /** Refresh the roster; concurrent calls share one read.
   * @returns Once the roster read settles.
   */
  load(): Promise<void> {
    return this.loading ??= this.readRoster().finally(() => { this.loading = undefined })
  }
  private async readRoster(): Promise<void> {
    try {
      const [result, declared] = await Promise.all([
        this.ctx.remote.agentPresets.list(),
        this.readRemovable(),
      ])
      if (!result.ok) throw new Error(result.error.message)
      const listed = new Set(result.value.presets.map(row => row.id))
      this.set({
        status: 'ready', error: null, rows: result.value.presets, removable: declared.filter(id => listed.has(id)),
      })
    } catch (error) { this.set({ status: 'error', error: message(error) }) }
  }
  /** Presets declared by a bundle this profile can remove; a host without the
   * plugin manager offers none rather than failing the whole roster. A bundle may
   * declare a preset through its own wrapper module, so the row id names the
   * declaration and the roster rejects a row that is not a listed preset.
   * @returns Preset ids whose cards belong to the user's bundle: grouped as custom and offering deletion.
   */
  private async readRemovable(): Promise<readonly string[]> {
    const result = await this.ctx.remote.pluginManager.listBundles()
    if (!result.ok) return []
    return result.value.filter(bundle => bundle.removable)
      .flatMap(bundle => bundle.rows
        .filter(row => row.rowId.startsWith(PRESET_ROW_PREFIX))
        .map(row => row.rowId.slice(PRESET_ROW_PREFIX.length)))
  }

  /** Delete a custom preset by removing the bundle that declares it.
   * @param id Preset to delete.
   * @param sync Blank-session synchronization for the fallback default.
   * @returns Once the removal, any default fallback, and the roster refresh settle.
   */
  async remove(id: string, sync?: (id: string) => Promise<string | undefined>): Promise<void> {
    await this.save(async () => {
      const t = this.ctx.locale.bind('settings.agentPreset')
      const bundles = await this.ctx.remote.pluginManager.listBundles()
      if (!bundles.ok) return bundles.error.message
      const source = bundles.value.find(bundle => bundle.removable
        && bundle.rows.some(row => row.rowId === presetRowId(id)))
      if (source === undefined) return t('removeUnavailable')
      const rows = this.store.getSnapshot().rows
      const wasDefault = rows.find(row => row.id === id)?.isDefault === true
      const healthy = rows.filter(row => row.id !== id && row.broken === undefined)
      const fallback = healthy.find(row => row.id === 'standard') ?? healthy.at(0)
      const result = await this.ctx.remote.pluginManager.removeBundle(source.name)
      if (!result.ok) return result.error.message
      const outcome = result.value
      // `bundle-in-use` means the rollback restored the selection, so another declaration still provides the preset.
      if (outcome.application === 'failed') {
        if (outcome.error?.code === 'bundle-in-use') return t('removeOverridden')
        return outcome.error?.diagnostic ?? t('removeFailed')
      }
      // Nothing changed, or a higher-precedence declaration still provides the preset.
      if (outcome.application === 'cancelled' || outcome.application === 'overridden') {
        if (outcome.application === 'overridden') this.set({ notice: t('removeOverridden') })
        return undefined
      }
      if (outcome.application === 'restart-required') this.set({ notice: t('removeRestartRequired') })
      // A new task must not point at a preset this profile no longer provides.
      return wasDefault && fallback !== undefined ? writeDefaultPreset(this.ctx, fallback.id) : undefined
    }, sync)
  }

  /** Open one preset's declared composition in the viewer.
   * @param id Preset to read.
   * @returns Once the read settles; a current failure lands in `error`, while a read superseded by close or another read is ignored.
   */
  async view(id: string): Promise<void> {
    const request = ++this.viewRequest
    this.set({ error: null, view: null })
    try {
      const result = await this.ctx.remote.agentPresets.read(id)
      if (request !== this.viewRequest) return
      if (!result.ok) throw new Error(result.error.message)
      const { name, content } = result.value
      this.set({ view: { id, title: name ?? id, content } })
    } catch (error) { if (request === this.viewRequest) this.set({ error: message(error) }) }
  }
  /** Close the viewer. */
  closeView(): void { this.viewRequest++; this.set({ view: null }) }

  /** Set the default and synchronize the current blank task when supplied.
   * @param id Selected default.
   * @param sync Blank-session synchronization callback.
   * @returns Once saved and refreshed.
   */
  async makeDefault(id: string, sync?: (id: string) => Promise<string | undefined>): Promise<void> {
    await this.save(() => writeDefaultPreset(this.ctx, id), sync)
  }

  /** Replace a hidden built-in default after accepted Coding Tools changes.
   * @param shouldReset Rechecked after waiting; false when tools are enabled or this owner is disposed.
   * @returns Once the conditional save settles; errors remain visible in the section.
   */
  async reconcileCodingTools(shouldReset: () => boolean): Promise<void> {
    while (this.pendingSave !== undefined) await this.pendingSave
    if (!shouldReset()) return
    const settings = this.ctx.configForms.get(AGENT_PRESET_SETTINGS_NS).getSnapshot()
    if (settings.status !== 'ready' || !settings.writable || settings.revision === undefined) return
    await this.load()
    if (!shouldReset() || this.store.getSnapshot().status !== 'ready') return
    const rows = this.store.getSnapshot().rows
    if (!requiresCodingTools(rows.find(row => row.isDefault))) return
    if (!rows.some(row => row.id === 'standard' && row.broken === undefined)) {
      this.set({ error: this.ctx.locale.bind('settings.agentPreset')('standardUnavailable') })
      return
    }
    await this.save(() => writeDefaultPreset(this.ctx, 'standard', settings.revision))
  }

  private async save(write: () => Promise<string | undefined>, sync?: (id: string) => Promise<string | undefined>): Promise<void> {
    if (this.store.getSnapshot().saving) return
    const completion = Promise.withResolvers<void>()
    this.pendingSave = completion.promise
    this.set({ saving: true, error: null, notice: null })
    try {
      const error = await write()
      await this.load()
      if (error !== undefined) throw new Error(error)
      const selected = this.store.getSnapshot().rows.find(row => row.isDefault)
      if (selected !== undefined) {
        const error = await sync?.(selected.id)
        if (error !== undefined) throw new Error(error)
      }
    } catch (error) { this.set({ error: message(error) }) }
    finally {
      this.pendingSave = undefined
      this.set({ saving: false })
      completion.resolve()
    }
  }
}
