import { describe, expect, it, vi } from 'vitest'
import type { LlmDiscoveredModel } from '@deepseek-ai/dsh-llm'
import {
  SettingsConflictError, type SettingsDescriptor, type SettingsNamespace, type SettingsPathOp,
} from '@deepseek-ai/dsh-settings'
import { syncAccountModelRoute, type AccountModelRouteHost, type AccountModelRouteSpec } from '../src/model-route.ts'

const SETTINGS_NS = 'llm-pi-ai'
const DEFAULT_NS = 'agent-default-model'
const BASE_URL = 'https://api.deepseek.com'

function spec(overrides: Partial<AccountModelRouteSpec> = {}): AccountModelRouteSpec {
  return {
    settingsNs: SETTINGS_NS,
    defaultModelNs: DEFAULT_NS,
    provider: 'account',
    displayName: 'DeepSeek Account',
    api: 'openai-completions',
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    baseURL: BASE_URL,
    apiKey: 'sk-test',
    ...overrides,
  }
}

function descriptor(ns: string, value: unknown, revision = 0): SettingsDescriptor {
  return { ns: ns as SettingsNamespace, autoGenerate: true, schema: {}, value, revision, applies: 'live' }
}

const FIRST_MODEL = { id: 'deepseek-chat', name: 'DeepSeek Chat', contextWindow: 64_000, maxTokens: 8_192, input: ['text', 'image'] }
const SECOND_MODEL = { id: 'deepseek-reasoner' }

const DISCOVERED: readonly LlmDiscoveredModel[] = [
  { id: 'deepseek-chat', name: 'DeepSeek Chat', contextWindow: 64_000, maxTokens: 8_192, inputModalities: ['text', 'image'] },
  { id: 'deepseek-reasoner' },
]

function models(): LlmDiscoveredModel[] {
  return [...DISCOVERED]
}

function routeProfile(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    displayName: 'DeepSeek Account',
    api: 'openai-completions',
    baseURL: BASE_URL,
    models: [FIRST_MODEL, SECOND_MODEL],
    ...overrides,
  }
}

interface UpdateCall {
  ns: string
  patch: Record<string, unknown>
}

interface MutationCall {
  ns: string
  ops: readonly SettingsPathOp[]
  revision: number | undefined
}

function harness(discovered: readonly LlmDiscoveredModel[], descriptors: SettingsDescriptor[]) {
  const state = {
    descriptors,
    updates: [] as UpdateCall[],
    mutations: [] as MutationCall[],
    updateFailures: [] as unknown[],
    mutateFailures: [] as unknown[],
    describes: 0,
    onDescribe: undefined as (() => void) | undefined,
  }
  const forms = {
    describe: (): SettingsDescriptor[] => {
      state.describes += 1
      state.onDescribe?.()
      return state.descriptors
    },
    update: async (ns: string, patch: object): Promise<void> => {
      if (state.updateFailures.length > 0) throw state.updateFailures.shift()
      state.updates.push({ ns, patch: patch as Record<string, unknown> })
    },
    mutate: async (ns: string, ops: readonly SettingsPathOp[], revision?: number): Promise<void> => {
      if (state.mutateFailures.length > 0) throw state.mutateFailures.shift()
      state.mutations.push({ ns, ops, revision })
    },
  }
  const discover = vi.fn(async () => discovered)
  const host: AccountModelRouteHost = { discover, settings: forms as never }
  return { host, discover, state }
}

describe('syncAccountModelRoute route writes', () => {
  it('asks the gateway for models and writes the account route', async () => {
    const { host, discover, state } = harness(models(), [
      descriptor(SETTINGS_NS, { providers: {} }),
      descriptor(DEFAULT_NS, { provider: '', model: '' }, 7),
    ])
    await syncAccountModelRoute(host, spec())
    expect(discover).toHaveBeenCalledWith({ baseURL: BASE_URL, api: 'openai-completions', apiKey: 'sk-test' })
    expect(state.updates).toEqual([{
      ns: SETTINGS_NS,
      patch: {
        providers: {
          account: {
            apiKeyEnv: 'DEEPSEEK_API_KEY',
            displayName: 'DeepSeek Account',
            api: 'openai-completions',
            baseURL: BASE_URL,
            models: [
              { id: 'deepseek-chat', name: 'DeepSeek Chat', contextWindow: 64_000, maxTokens: 8_192, input: ['text', 'image'] },
              { id: 'deepseek-reasoner' },
            ],
          },
        },
      },
    }])
    expect(state.mutations).toEqual([{
      ns: DEFAULT_NS,
      ops: [
        { op: 'set', path: ['provider'], value: 'account' },
        { op: 'set', path: ['model'], value: 'deepseek-chat' },
      ],
      revision: 7,
    }])
  })

  it('writes nothing when the gateway discloses no models', async () => {
    const { host, state } = harness([], [descriptor(SETTINGS_NS, { providers: {} }), descriptor(DEFAULT_NS, {})])
    await syncAccountModelRoute(host, spec())
    expect(state.updates).toEqual([])
    expect(state.mutations).toEqual([])
  })

  it('writes nothing when the route namespace is not mounted', async () => {
    const { host, state } = harness(models(), [descriptor(DEFAULT_NS, { provider: '', model: '' })])
    await syncAccountModelRoute(host, spec())
    expect(state.updates).toEqual([])
    expect(state.mutations).toEqual([])
  })

  it.each([
    ['null', null],
    ['an array', []],
    ['text', 'text'],
    ['a numeric provider set', { providers: 5 }],
    ['a malformed provider', { providers: { broken: 3 } }],
    ['a non-string endpoint', { providers: { broken: { baseURL: 5 } } }],
  ])('treats a route value with %s as an empty provider set', async (_label, value) => {
    const { host, state } = harness(models(), [descriptor(SETTINGS_NS, value)])
    await syncAccountModelRoute(host, spec())
    expect(state.updates).toHaveLength(1)
    expect(state.updates[0]!.patch).toMatchObject({ providers: { account: { baseURL: BASE_URL } } })
  })

  it('names a new route after the endpoint host when no display name is configured', async () => {
    const { host, state } = harness(models(), [descriptor(SETTINGS_NS, { providers: {} })])
    await syncAccountModelRoute(host, spec({ displayName: '' }))
    expect(state.updates[0]!.patch).toMatchObject({ providers: { account: { displayName: 'api.deepseek.com' } } })
  })

  it('reuses the route already serving the account endpoint and keeps its display name', async () => {
    const { host, state } = harness(models(), [descriptor(SETTINGS_NS, {
      providers: { existing: routeProfile({ displayName: 'Existing Gateway', models: [] }) },
    })])
    await syncAccountModelRoute(host, spec({ displayName: 'DeepSeek Account' }))
    expect(state.updates).toHaveLength(1)
    expect(state.updates[0]!.patch).toEqual({
      providers: { existing: routeProfile({ displayName: 'Existing Gateway' }) },
    })
  })

  it('compares endpoints without scheme case or trailing slashes', async () => {
    const { host, state } = harness(models(), [descriptor(SETTINGS_NS, {
      providers: { existing: routeProfile({ baseURL: 'https://API.deepseek.com/' }) },
    })])
    await syncAccountModelRoute(host, spec())
    expect(state.updates).toHaveLength(1)
    expect(state.updates[0]!.patch).toMatchObject({ providers: { existing: { baseURL: BASE_URL } } })
  })

  it('compares endpoints that are not URLs as literal text', async () => {
    const { host, state } = harness(models(), [descriptor(SETTINGS_NS, {
      providers: { local: routeProfile({ baseURL: '  local-endpoint/ ', models: [] }) },
    })])
    await syncAccountModelRoute(host, spec({ baseURL: 'local-endpoint' }))
    expect(state.updates).toHaveLength(1)
    expect(state.updates[0]!.patch).toMatchObject({ providers: { local: { baseURL: 'local-endpoint' } } })
  })

  it('takes a configured display name when the stored route has none', async () => {
    const { host, state } = harness(models(), [descriptor(SETTINGS_NS, {
      providers: { existing: routeProfile({ displayName: '' }) },
    })])
    await syncAccountModelRoute(host, spec())
    expect(state.updates[0]!.patch).toMatchObject({ providers: { existing: { displayName: 'DeepSeek Account' } } })
  })

  it('replaces a stored display name that is not text', async () => {
    const { host, state } = harness(models(), [descriptor(SETTINGS_NS, {
      providers: { existing: routeProfile({ displayName: 7 }) },
    })])
    await syncAccountModelRoute(host, spec())
    expect(state.updates[0]!.patch).toMatchObject({ providers: { existing: { displayName: 'DeepSeek Account' } } })
  })

  it('leaves an already exact route untouched', async () => {
    const { host, state } = harness(models(), [
      descriptor(SETTINGS_NS, { providers: { account: routeProfile() } }),
      descriptor(DEFAULT_NS, { provider: 'account', model: 'deepseek-reasoner' }),
    ])
    await syncAccountModelRoute(host, spec())
    expect(state.updates).toEqual([])
    expect(state.mutations).toEqual([])
  })

  it.each([
    ['the credential reference', routeProfile({ apiKeyEnv: 'OTHER_KEY' })],
    ['the wire protocol', routeProfile({ api: 'openai-responses' })],
    ['the endpoint spelling', routeProfile({ baseURL: `${BASE_URL}/v1` })],
    ['the model list', routeProfile({ models: [] })],
    ['a non-array model list', routeProfile({ models: {} })],
    ['a shorter model list', routeProfile({ models: [FIRST_MODEL] })],
    ['a non-record model entry', routeProfile({ models: [5, SECOND_MODEL] })],
    ['a different model id', routeProfile({ models: [{ ...FIRST_MODEL, id: 'other' }, SECOND_MODEL] })],
    ['a different model name', routeProfile({ models: [{ ...FIRST_MODEL, name: 'Other' }, SECOND_MODEL] })],
    ['a different context window', routeProfile({ models: [{ ...FIRST_MODEL, contextWindow: 1 }, SECOND_MODEL] })],
    ['a different output limit', routeProfile({ models: [{ ...FIRST_MODEL, maxTokens: 1 }, SECOND_MODEL] })],
  ])('rewrites a route that differs in %s', async (_label, profile) => {
    const { host, state } = harness(models(), [descriptor(SETTINGS_NS, { providers: { account: profile } })])
    await syncAccountModelRoute(host, spec())
    expect(state.updates).toHaveLength(1)
    expect(state.updates[0]!.patch).toMatchObject({ providers: { account: routeProfile() } })
  })

  it('retries a settings conflict once', async () => {
    const { host, state } = harness(models(), [descriptor(SETTINGS_NS, { providers: {} })])
    state.updateFailures.push(new SettingsConflictError(SETTINGS_NS as SettingsNamespace, 0, 1))
    await syncAccountModelRoute(host, spec())
    expect(state.updates).toHaveLength(1)
  })

  it('propagates a second conflict', async () => {
    const { host, state } = harness(models(), [descriptor(SETTINGS_NS, { providers: {} })])
    const first = new SettingsConflictError(SETTINGS_NS as SettingsNamespace, 0, 1)
    const second = new SettingsConflictError(SETTINGS_NS as SettingsNamespace, 0, 2)
    state.updateFailures.push(first, second)
    await expect(syncAccountModelRoute(host, spec())).rejects.toBe(second)
    expect(state.updates).toEqual([])
  })

  it.each([
    ['a plain error', () => new Error('disk')],
    ['an error with another code', () => Object.assign(new Error('nope'), { code: 'OTHER' })],
    ['a non-Error rejection', () => 'offline'],
  ])('propagates %s without retrying', async (_label, failure) => {
    const { host, state } = harness(models(), [descriptor(SETTINGS_NS, { providers: {} })])
    const error = failure()
    state.updateFailures.push(error)
    await expect(syncAccountModelRoute(host, spec())).rejects.toBe(error)
    expect(state.updates).toEqual([])
  })
})

describe('syncAccountModelRoute default model alignment', () => {
  it('keeps a default model that still names another mounted provider', async () => {
    const { host, state } = harness(models(), [
      descriptor(SETTINGS_NS, { providers: { account: routeProfile(), other: { baseURL: 'https://other.example' } } }),
      descriptor(DEFAULT_NS, { provider: 'other', model: 'some-model' }),
    ])
    await syncAccountModelRoute(host, spec())
    expect(state.mutations).toEqual([])
  })

  it('moves the default model when its provider is no longer mounted', async () => {
    const { host, state } = harness(models(), [
      descriptor(SETTINGS_NS, { providers: { account: routeProfile() } }),
      descriptor(DEFAULT_NS, { provider: 'gone', model: 'some-model' }, 4),
    ])
    await syncAccountModelRoute(host, spec())
    expect(state.mutations).toEqual([{
      ns: DEFAULT_NS,
      ops: [
        { op: 'set', path: ['provider'], value: 'account' },
        { op: 'set', path: ['model'], value: 'deepseek-chat' },
      ],
      revision: 4,
    }])
  })

  it('moves the default model when the account route no longer serves it', async () => {
    const { host, state } = harness(models(), [
      descriptor(SETTINGS_NS, { providers: { account: routeProfile() } }),
      descriptor(DEFAULT_NS, { provider: 'account', model: 'removed-model' }),
    ])
    await syncAccountModelRoute(host, spec())
    expect(state.mutations).toHaveLength(1)
  })

  it('keeps the default model when the account route serves it', async () => {
    const { host, state } = harness(models(), [
      descriptor(SETTINGS_NS, { providers: { account: routeProfile() } }),
      descriptor(DEFAULT_NS, { provider: 'account', model: 'deepseek-reasoner' }),
    ])
    await syncAccountModelRoute(host, spec())
    expect(state.mutations).toEqual([])
  })

  it('does not touch the default model when its namespace is not mounted', async () => {
    const { host, state } = harness(models(), [descriptor(SETTINGS_NS, { providers: {} })])
    await syncAccountModelRoute(host, spec())
    expect(state.updates).toHaveLength(1)
    expect(state.mutations).toEqual([])
  })

  it.each([
    ['missing fields', undefined],
    ['text', 'text'],
    ['non-string fields', { provider: 5, model: 7 }],
  ])('moves a default model with %s', async (_label, value) => {
    const { host, state } = harness(models(), [
      descriptor(SETTINGS_NS, { providers: {} }),
      descriptor(DEFAULT_NS, value),
    ])
    await syncAccountModelRoute(host, spec())
    expect(state.mutations).toHaveLength(1)
  })

  it('moves the default model when the route namespace vanished mid-sync', async () => {
    const { host, state } = harness(models(), [
      descriptor(SETTINGS_NS, { providers: {} }),
      descriptor(DEFAULT_NS, { provider: 'gone', model: 'some-model' }),
    ])
    state.onDescribe = () => {
      if (state.describes === 2) state.descriptors = [descriptor(DEFAULT_NS, { provider: 'gone', model: 'some-model' })]
    }
    await syncAccountModelRoute(host, spec())
    expect(state.mutations).toHaveLength(1)
  })
})
