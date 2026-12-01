/** MCP market page state and the Remote mutations that change it. */

import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'
import type {
  McpMarketIdRequest,
  McpMarketIndexRequest,
  McpMarketMutationResult,
  McpMarketSetEnabledRequest,
  McpMarketSnapshot,
} from '@deepseek-ai/dsh-mcp-market/types'

/** Remote methods the MCP page calls. */
export interface McpMarketRemote {
  /** Read the catalog merged with local install state. */
  snapshot(): Promise<RemoteResult<McpMarketSnapshot>>
  /** Re-read every index, ignoring the Host cache. */
  refresh(): Promise<RemoteResult<McpMarketSnapshot>>
  /** Install one catalog server and mount it. */
  installServer(request: McpMarketIdRequest): Promise<RemoteResult<McpMarketMutationResult>>
  /** Remove one installed server and dispose its mount. */
  removeServer(request: McpMarketIdRequest): Promise<RemoteResult<McpMarketMutationResult>>
  /** Mount or unmount one installed server. */
  setEnabled(request: McpMarketSetEnabledRequest): Promise<RemoteResult<McpMarketMutationResult>>
  /** Remember one index URL. */
  addIndex(request: McpMarketIndexRequest): Promise<RemoteResult<McpMarketMutationResult>>
  /** Forget one page-added index URL. */
  removeIndex(request: McpMarketIndexRequest): Promise<RemoteResult<McpMarketMutationResult>>
}

/** Transient outcome announced above the list. */
export type MarketNotice =
  | {
    readonly kind: 'success'
    readonly action: 'installed' | 'removed' | 'enabled' | 'disabled' | 'indexAdded' | 'indexRemoved'
    readonly target: string
  }
  | { readonly kind: 'error'; readonly text: string }

/** Page-visible MCP market state. */
export interface MarketView {
  /** Query state of the last catalog read. */
  readonly status: 'loading' | 'ready' | 'error'
  /** Last successful payload; absent until the first read settles. */
  readonly data?: McpMarketSnapshot | undefined
  /** Server ids with a mutation in flight. */
  readonly pending: readonly string[]
  /** Whether an index source mutation is in flight. */
  readonly busyIndex: boolean
  /** Outcome of the latest mutation, cleared on dismissal. */
  readonly notice?: MarketNotice | undefined
}

/** Observables and actions injected into the MCP page. */
export interface McpMarketInjected {
  /** Market state shared by every mounted instance of the page. */
  readonly hooks: { readonly market: HostObservable<MarketView> }
  /** Re-read the catalog using the Host cache. */
  readonly onRetry: () => Promise<void>
  /** Re-read every index, ignoring the Host cache. */
  readonly onRefresh: () => Promise<void>
  /**
   * Install one catalog server.
   * @param id - catalog id.
   */
  readonly onInstall: (id: string) => Promise<void>
  /**
   * Remove one installed server.
   * @param id - installed server id.
   */
  readonly onRemove: (id: string) => Promise<void>
  /**
   * Mount or unmount one installed server.
   * @param id - installed server id.
   * @param enabled - desired state.
   */
  readonly onSetEnabled: (id: string, enabled: boolean) => Promise<void>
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
export interface MarketSource extends McpMarketInjected {}

/**
 * Create market state that reloads whenever the last subscriber leaves, so a
 * reopened page never shows a snapshot from a previous mount.
 * @param remote - MCP market Remote methods.
 * @returns observable state and the page's actions.
 */
export function createMarketSource(remote: McpMarketRemote): MarketSource {
  let view: MarketView = { status: 'loading', pending: [], busyIndex: false }
  const listeners = new Set<() => void>()
  const publish = (next: Partial<MarketView>): void => {
    view = { ...view, ...next }
    for (const listener of listeners) listener()
  }

  const read = async (refresh: boolean): Promise<void> => {
    publish({ status: 'loading' })
    let result: RemoteResult<McpMarketSnapshot>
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
    id: string,
    action: Extract<MarketNotice, { kind: 'success' }>['action'],
    call: () => Promise<RemoteResult<McpMarketMutationResult>>,
  ): Promise<void> => {
    publish({ pending: [...view.pending, id] })
    try {
      const result = await call()
      if (!result.ok) {
        publish({ notice: { kind: 'error', text: result.error.message } })
      } else if (!result.value.ok) {
        publish({ notice: { kind: 'error', text: result.value.message } })
      } else {
        publish({ notice: { kind: 'success', action, target: id } })
        await read(false)
      }
    } catch (error: unknown) {
      publish({ notice: { kind: 'error', text: messageOf(error) } })
    } finally {
      publish({ pending: view.pending.filter(value => value !== id) })
    }
  }

  const mutateIndex = async (
    action: 'indexAdded' | 'indexRemoved',
    call: () => Promise<RemoteResult<McpMarketMutationResult>>,
  ): Promise<void> => {
    publish({ busyIndex: true })
    try {
      const result = await call()
      if (!result.ok) {
        publish({ notice: { kind: 'error', text: result.error.message } })
      } else if (!result.value.ok) {
        publish({ notice: { kind: 'error', text: result.value.message } })
      } else {
        publish({ notice: { kind: 'success', action, target: result.value.id } })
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
    onInstall: id => mutate(id, 'installed', () => remote.installServer({ id })),
    onRemove: id => mutate(id, 'removed', () => remote.removeServer({ id })),
    onSetEnabled: (id, enabled) => mutate(id, enabled ? 'enabled' : 'disabled', () => remote.setEnabled({ id, enabled })),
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
