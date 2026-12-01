/** Market page state and the Remote mutations that change it. */

import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'
import type {
  SkillMarketIndexRequest,
  SkillMarketInstallRequest,
  SkillMarketMutationResult,
  SkillMarketNameRequest,
  SkillMarketSetEnabledRequest,
  SkillMarketSnapshot,
} from '@deepseek-ai/dsh-skill-market/types'

/** Remote methods the market page calls. */
export interface SkillMarketRemote {
  /** Read the catalog merged with local install state. */
  snapshot(): Promise<RemoteResult<SkillMarketSnapshot>>
  /** Re-read every index, ignoring the Host cache. */
  refresh(): Promise<RemoteResult<SkillMarketSnapshot>>
  /** Install or upgrade one catalog skill. */
  installSkill(request: SkillMarketInstallRequest): Promise<RemoteResult<SkillMarketMutationResult>>
  /** Remove one installed skill. */
  removeSkill(request: SkillMarketNameRequest): Promise<RemoteResult<SkillMarketMutationResult>>
  /** Move one installed skill between enabled and disabled. */
  setEnabled(request: SkillMarketSetEnabledRequest): Promise<RemoteResult<SkillMarketMutationResult>>
  /** Remember one index URL. */
  addIndex(request: SkillMarketIndexRequest): Promise<RemoteResult<SkillMarketMutationResult>>
  /** Forget one page-added index URL. */
  removeIndex(request: SkillMarketIndexRequest): Promise<RemoteResult<SkillMarketMutationResult>>
}

/** Transient outcome announced above the list. */
export type MarketNotice =
  | {
    readonly kind: 'success'
    readonly action: 'installed' | 'removed' | 'enabled' | 'disabled' | 'indexAdded' | 'indexRemoved'
    readonly target: string
  }
  | { readonly kind: 'error'; readonly text: string }

/** Page-visible market state. */
export interface MarketView {
  /** Query state of the last catalog read. */
  readonly status: 'loading' | 'ready' | 'error'
  /** Last successful payload; absent until the first read settles. */
  readonly data?: SkillMarketSnapshot | undefined
  /** Skill names with a mutation in flight. */
  readonly pending: readonly string[]
  /** Whether an index source mutation is in flight. */
  readonly busyIndex: boolean
  /** Outcome of the latest mutation, cleared on dismissal. */
  readonly notice?: MarketNotice | undefined
}

/** Observables and actions injected into the market page. */
export interface SkillMarketInjected {
  /** Market state shared by every mounted instance of the page. */
  readonly hooks: { readonly market: HostObservable<MarketView> }
  /** Re-read the catalog using the Host cache. */
  readonly onRetry: () => Promise<void>
  /** Re-read every index, ignoring the Host cache. */
  readonly onRefresh: () => Promise<void>
  /**
   * Install or upgrade one skill.
   * @param name - catalog name.
   * @param version - version to install, defaulting to the indexed one.
   */
  readonly onInstall: (name: string, version?: string) => Promise<void>
  /**
   * Remove one installed skill.
   * @param name - installed skill name.
   */
  readonly onRemove: (name: string) => Promise<void>
  /**
   * Enable or disable one installed skill.
   * @param name - installed skill name.
   * @param enabled - desired state.
   */
  readonly onSetEnabled: (name: string, enabled: boolean) => Promise<void>
  /**
   * Remember one index URL.
   * @param url - absolute index URL.
   */
  readonly onAddIndex: (url: string) => Promise<void>
  /**
   * Forget one page-added index URL.
   * @param url - index URL to remove.
   */
  readonly onRemoveIndex: (url: string) => Promise<void>
  /** Clear the announced outcome. */
  readonly onDismissNotice: () => void
}

/** Remote calls and state the page binds to. */
export interface MarketSource extends SkillMarketInjected {}

/**
 * Create market state that reloads whenever the last subscriber leaves, so a
 * reopened page never shows a snapshot from a previous mount.
 * @param remote - skill market Remote methods.
 * @returns observable state and the page's actions.
 */
export function createMarketSource(remote: SkillMarketRemote): MarketSource {
  let view: MarketView = { status: 'loading', pending: [], busyIndex: false }
  const listeners = new Set<() => void>()
  const publish = (next: Partial<MarketView>): void => {
    view = { ...view, ...next }
    for (const listener of listeners) listener()
  }

  const read = async (refresh: boolean): Promise<void> => {
    publish({ status: 'loading' })
    let result: RemoteResult<SkillMarketSnapshot>
    try {
      result = refresh ? await remote.refresh() : await remote.snapshot()
    } catch (error: unknown) {
      publish({ status: 'error', notice: { kind: 'error', text: messageOf(error) } })
      return
    }
    if (!result.ok) {
      publish({ status: 'error' })
      return
    }
    publish({ status: 'ready', data: result.value })
  }

  const mutate = async (
    name: string,
    action: Extract<MarketNotice, { kind: 'success' }>['action'],
    call: () => Promise<RemoteResult<SkillMarketMutationResult>>,
  ): Promise<void> => {
    publish({ pending: [...view.pending, name] })
    try {
      const result = await call()
      if (!result.ok) {
        publish({ notice: { kind: 'error', text: result.error.message } })
      } else if (!result.value.ok) {
        publish({ notice: { kind: 'error', text: result.value.message } })
      } else {
        publish({ notice: { kind: 'success', action, target: name } })
        await read(false)
      }
    } catch (error: unknown) {
      publish({ notice: { kind: 'error', text: messageOf(error) } })
    } finally {
      publish({ pending: view.pending.filter(value => value !== name) })
    }
  }

  const mutateIndex = async (
    action: 'indexAdded' | 'indexRemoved',
    call: () => Promise<RemoteResult<SkillMarketMutationResult>>,
  ): Promise<void> => {
    publish({ busyIndex: true })
    try {
      const result = await call()
      if (!result.ok) {
        publish({ notice: { kind: 'error', text: result.error.message } })
      } else if (!result.value.ok) {
        publish({ notice: { kind: 'error', text: result.value.message } })
      } else {
        publish({ notice: { kind: 'success', action, target: result.value.name } })
        await read(false)
      }
    } catch (error: unknown) {
      publish({ notice: { kind: 'error', text: messageOf(error) } })
    } finally {
      publish({ busyIndex: false })
    }
  }

  return {
    hooks: {
      market: {
        getSnapshot: () => view,
        subscribe(listener) {
          listeners.add(listener)
          if (listeners.size === 1) void read(false)
          return () => {
            listeners.delete(listener)
            if (listeners.size !== 0) return
            view = { status: 'loading', pending: [], busyIndex: false }
          }
        },
      },
    },
    onRetry: () => read(false),
    onRefresh: () => read(true),
    onInstall: (name, version) => mutate(name, 'installed', () => remote.installSkill({
      name,
      ...(version === undefined ? {} : { version }),
    })),
    onRemove: name => mutate(name, 'removed', () => remote.removeSkill({ name })),
    onSetEnabled: (name, enabled) => mutate(name, enabled ? 'enabled' : 'disabled', () => remote.setEnabled({ name, enabled })),
    onAddIndex: url => mutateIndex('indexAdded', () => remote.addIndex({ url })),
    onRemoveIndex: url => mutateIndex('indexRemoved', () => remote.removeIndex({ url })),
    onDismissNotice: () => { publish({ notice: undefined }) },
  }
}

/**
 * @param error - Thrown value from a Remote call.
 * @returns A display-safe message.
 */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}
