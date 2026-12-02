/**
 * Scope of one knowledge base entry: user-level memory or one project's
 * memory. Scopes persist as encoded strings, so records written before scopes
 * shipped read as user-level.
 * @module @deepseek-ai/dsh-knowledge-base/src/scope
 */

import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'

/**
 * Brand a workspace id read from a scope.
 *
 * The `WorkspaceId` factory lives in the package entry, whose Cordis `Context`
 * augmentation must not reach the types-only consumers of this module.
 * @param value - Workspace id already validated by the calling parse.
 * @returns The id branded as `WorkspaceId`.
 */
function brandWorkspaceId(value: string): WorkspaceId {
  return value as WorkspaceId
}

/** Scope of one knowledge base entry. */
export type KnowledgeBaseScope =
  | { readonly kind: 'user' }
  | { readonly kind: 'project'; readonly workspaceId: WorkspaceId }

/**
 * Scope as it crosses the wire on a create or update request: the workspace id
 * is an unbranded string until the service brands it.
 */
export type KnowledgeBaseScopeInput =
  | { readonly kind: 'user' }
  | { readonly kind: 'project'; readonly workspaceId: string }

/** Prefix introducing a project scope in the encoded persistence form. */
const PROJECT_PREFIX = 'project:'

/** Shared user scope; entries reference it, so it stays frozen. */
export const USER_SCOPE: KnowledgeBaseScope = Object.freeze({ kind: 'user' })

/**
 * Decode a stored scope string.
 * @param value - Encoded scope read from storage; absent on records written before scopes shipped.
 * @returns The scope; absent or malformed values fall back to the user scope.
 */
export function parseScope(value: string | undefined): KnowledgeBaseScope {
  if (value === undefined || value === 'user') return USER_SCOPE
  if (!value.startsWith(PROJECT_PREFIX)) return USER_SCOPE
  const workspaceId = value.slice(PROJECT_PREFIX.length)
  if (workspaceId === '') return USER_SCOPE
  return { kind: 'project', workspaceId: brandWorkspaceId(workspaceId) }
}

/**
 * Encode a scope for storage.
 * @param scope - Scope to encode.
 * @returns The string persisted as the entry's `scope` field.
 */
export function encodeScope(scope: KnowledgeBaseScope): string {
  return scope.kind === 'user' ? 'user' : `${PROJECT_PREFIX}${scope.workspaceId}`
}

/**
 * Build the project scope a working directory owns when no workspace registry
 * entry matches it. The directory doubles as the workspace id, so conversations
 * captured from an unregistered folder still share one memory group.
 * @param directory - Non-empty directory the session ran in.
 * @returns The project scope keyed by that directory.
 */
export function directoryScope(directory: string): KnowledgeBaseScope {
  return { kind: 'project', workspaceId: brandWorkspaceId(directory) }
}

/**
 * Validate a request scope and brand its workspace id.
 * @param value - Scope carried by a create or update request; absent means user level.
 * @returns The resolved scope, or `undefined` when a project scope names an empty workspace id.
 */
export function resolveScope(value: KnowledgeBaseScopeInput | undefined): KnowledgeBaseScope | undefined {
  if (value === undefined || value.kind === 'user') return USER_SCOPE
  if (value.workspaceId === '') return undefined
  return { kind: 'project', workspaceId: brandWorkspaceId(value.workspaceId) }
}
