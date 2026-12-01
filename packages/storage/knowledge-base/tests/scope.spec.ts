/** Scope encode/decode and request validation contracts. */
import { describe, expect, it } from 'vitest'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { encodeScope, parseScope, resolveScope, type KnowledgeBaseScope, USER_SCOPE } from '../src/scope.ts'

describe('scope persistence encoding', () => {
  it('round-trips both scope kinds', () => {
    const project: KnowledgeBaseScope = { kind: 'project', workspaceId: WorkspaceId('w1') }
    expect(encodeScope(USER_SCOPE)).toBe('user')
    expect(encodeScope(project)).toBe('project:w1')
    expect(parseScope('user')).toBe(USER_SCOPE)
    expect(parseScope('project:w1')).toEqual(project)
  })

  it('falls back to the user scope on absent or malformed stored values', () => {
    expect(parseScope(undefined)).toBe(USER_SCOPE)
    expect(parseScope('')).toBe(USER_SCOPE)
    expect(parseScope('workspace:w1')).toBe(USER_SCOPE)
    expect(parseScope('project:')).toBe(USER_SCOPE)
  })
})

describe('request scope resolution', () => {
  it('defaults absent and user scopes to the shared user scope', () => {
    expect(resolveScope(undefined)).toBe(USER_SCOPE)
    expect(resolveScope({ kind: 'user' })).toBe(USER_SCOPE)
  })

  it('brands the workspace id of a project scope', () => {
    expect(resolveScope({ kind: 'project', workspaceId: 'w1' })).toEqual({
      kind: 'project',
      workspaceId: WorkspaceId('w1'),
    })
  })

  it('rejects a project scope with an empty workspace id', () => {
    expect(resolveScope({ kind: 'project', workspaceId: '' })).toBeUndefined()
  })
})
