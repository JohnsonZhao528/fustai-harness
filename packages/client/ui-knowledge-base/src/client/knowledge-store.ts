/** Knowledge page state and the Remote mutations that change it. */

import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'
import type {
  KnowledgeBaseCaptureRequest,
  KnowledgeBaseCaptureResult,
  KnowledgeBaseCreateRequest,
  KnowledgeBaseMutationResult,
  KnowledgeBaseOrganizeResult,
  KnowledgeBaseSnapshot,
  KnowledgeBaseUpdateRequest,
} from '@deepseek-ai/dsh-knowledge-base/types'

/** Remote methods the Knowledge page calls. */
export interface KnowledgeBaseRemote {
  /** Read every entry. */
  list(): Promise<RemoteResult<KnowledgeBaseSnapshot>>
  /** Create one entry. */
  create(request: KnowledgeBaseCreateRequest): Promise<RemoteResult<KnowledgeBaseMutationResult>>
  /** Replace one entry's editable fields. */
  update(request: KnowledgeBaseUpdateRequest): Promise<RemoteResult<KnowledgeBaseMutationResult>>
  /** Delete one entry. */
  removeEntry(request: { readonly id: string }): Promise<RemoteResult<KnowledgeBaseMutationResult>>
  /** Confirm one entry is still correct, refreshing its verification time. */
  verify(request: { readonly id: string }): Promise<RemoteResult<KnowledgeBaseMutationResult>>
  /** Capture durable facts from recent conversations, then reclassify, normalize categories and tags, and merge exact duplicates. */
  organize(): Promise<RemoteResult<KnowledgeBaseOrganizeResult>>
  /** Re-capture one conversation now; `force` re-judges content the store already holds. */
  capture(request: KnowledgeBaseCaptureRequest): Promise<RemoteResult<KnowledgeBaseCaptureResult>>
}

/** Transient outcome announced above the list. */
export type KnowledgeNotice =
  | {
    readonly kind: 'success'
    readonly action: 'created' | 'updated' | 'removed' | 'verified' | 'captured'
    readonly target: string
  }
  | {
    readonly kind: 'success'
    readonly action: 'organized'
    readonly organized: KnowledgeBaseOrganizeResult
  }
  | { readonly kind: 'error'; readonly text: string }

/** Page-visible knowledge state. */
export interface KnowledgeView {
  /** Query state of the last read. */
  readonly status: 'loading' | 'ready' | 'error'
  /** Last successful payload; absent until the first read settles. */
  readonly data?: KnowledgeBaseSnapshot | undefined
  /** Whether a mutation is in flight. */
  readonly busy: boolean
  /** Outcome of the latest mutation, cleared on dismissal. */
  readonly notice?: KnowledgeNotice | undefined
}

/** Observables and actions injected into the Knowledge page. */
export interface KnowledgeInjected {
  /** Knowledge state shared by every mounted instance of the page. */
  readonly hooks: { readonly knowledge: HostObservable<KnowledgeView> }
  /** Re-read every entry. */
  readonly onReload: () => Promise<void>
  /**
   * Create one entry.
   * @param fields - title, body, tags, and scope.
   */
  readonly onCreate: (fields: KnowledgeBaseCreateRequest) => Promise<boolean>
  /**
   * Replace one entry.
   * @param id - entry id.
   * @param fields - new title, body, tags, and scope.
   */
  readonly onUpdate: (id: string, fields: KnowledgeBaseCreateRequest) => Promise<boolean>
  /**
   * Delete one entry.
   * @param entry - entry being removed, used in the success notice.
   */
  readonly onRemove: (entry: { readonly id: string; readonly title: string }) => Promise<void>
  /**
   * Confirm one entry is still correct.
   * @param entry - entry being confirmed, used in the success notice.
   */
  readonly onVerify: (entry: { readonly id: string; readonly title: string }) => Promise<void>
  /** Import recent conversations, then reclassify, normalize categories and tags, and merge exact duplicates. */
  readonly onOrganize: () => Promise<void>
  /**
   * Re-capture one conversation the last organize pass listed as skipped.
   * @param skip - skipped conversation being retried, used in the success notice.
   */
  readonly onCapture: (skip: { readonly sessionId: string; readonly title: string }) => Promise<void>
  /** Clear the announced outcome. */
  readonly onDismissNotice: () => void
}

/** Remote calls and state the page binds to. */
export interface KnowledgeSource extends KnowledgeInjected {
  /**
   * Re-read entries when the Host reports an asynchronous change. No-op while no
   * page is mounted, since the next subscriber reads the current snapshot.
   */
  refresh(): void
}

/**
 * Create knowledge state that reloads whenever the last subscriber leaves.
 * @param remote - knowledge base Remote methods.
 * @returns observable state and the page's actions.
 */
export function createKnowledgeSource(remote: KnowledgeBaseRemote): KnowledgeSource {
  let view: KnowledgeView = { status: 'loading', busy: false }
  const listeners = new Set<() => void>()
  const publish = (next: Partial<KnowledgeView>): void => {
    view = { ...view, ...next }
    for (const listener of listeners) listener()
  }

  const read = async (): Promise<void> => {
    publish({ status: 'loading' })
    let result: RemoteResult<KnowledgeBaseSnapshot>
    try {
      result = await remote.list()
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

  const refresh = (): void => {
    if (listeners.size === 0) return
    void read()
  }

  const mutate = async (
    action: 'created' | 'updated' | 'verified',
    target: string,
    call: () => Promise<RemoteResult<KnowledgeBaseMutationResult>>,
  ): Promise<boolean> => {
    publish({ busy: true })
    try {
      const result = await call()
      if (!result.ok) {
        publish({ notice: { kind: 'error', text: result.error.message } })
        return false
      }
      if (!result.value.ok) {
        publish({ notice: { kind: 'error', text: result.value.message } })
        return false
      }
      publish({ notice: { kind: 'success', action, target } })
      await read()
      return true
    } catch (error: unknown) {
      publish({ notice: { kind: 'error', text: messageOf(error) } })
      return false
    } finally {
      publish({ busy: false })
    }
  }

  return {
    hooks: {
      knowledge: {
        getSnapshot: () => view,
        subscribe(listener) {
          listeners.add(listener)
          if (listeners.size === 1) void read()
          return () => {
            listeners.delete(listener)
            if (listeners.size !== 0) return
            view = { status: 'loading', busy: false }
          }
        },
      },
    },
    refresh,
    onReload: read,
    onCreate: fields => mutate('created', fields.title, () => remote.create(fields)),
    onUpdate: (id, fields) => mutate('updated', fields.title, () => remote.update({ id, ...fields })),
    onRemove: async (entry) => {
      publish({ busy: true })
      try {
        const result = await remote.removeEntry({ id: entry.id })
        if (!result.ok) {
          publish({ notice: { kind: 'error', text: result.error.message } })
          return
        }
        if (!result.value.ok) {
          publish({ notice: { kind: 'error', text: result.value.message } })
          return
        }
        publish({ notice: { kind: 'success', action: 'removed', target: entry.title } })
        await read()
      } catch (error: unknown) {
        publish({ notice: { kind: 'error', text: messageOf(error) } })
      } finally {
        publish({ busy: false })
      }
    },
    onVerify: async (entry) => {
      publish({ busy: true })
      try {
        const result = await remote.verify({ id: entry.id })
        if (!result.ok) {
          publish({ notice: { kind: 'error', text: result.error.message } })
          return
        }
        if (!result.value.ok) {
          publish({ notice: { kind: 'error', text: result.value.message } })
          return
        }
        publish({ notice: { kind: 'success', action: 'verified', target: entry.title } })
        await read()
      } catch (error: unknown) {
        publish({ notice: { kind: 'error', text: messageOf(error) } })
      } finally {
        publish({ busy: false })
      }
    },
    onCapture: async (skip) => {
      publish({ busy: true })
      try {
        const result = await remote.capture({ sessionId: skip.sessionId, force: true })
        if (!result.ok) {
          publish({ notice: { kind: 'error', text: result.error.message } })
          return
        }
        publish({ notice: { kind: 'success', action: 'captured', target: skip.title } })
        await read()
      } catch (error: unknown) {
        publish({ notice: { kind: 'error', text: messageOf(error) } })
      } finally {
        publish({ busy: false })
      }
    },
    onDismissNotice: () => { publish({ notice: undefined }) },
    onOrganize: async () => {
      publish({ busy: true })
      try {
        const result = await remote.organize()
        if (!result.ok) {
          publish({ notice: { kind: 'error', text: result.error.message } })
          return
        }
        publish({ notice: { kind: 'success', action: 'organized', organized: result.value } })
        await read()
      } catch (error: unknown) {
        publish({ notice: { kind: 'error', text: messageOf(error) } })
      } finally {
        publish({ busy: false })
      }
    },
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
