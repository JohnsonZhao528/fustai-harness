/**
 * Mirror the provider routes configured on one device through the account
 * center, so every device signed in to the same account serves the same model
 * channels with the same keys.
 *
 * The local `llm-pi-ai` provider set is the source of truth for what this
 * device serves. A synchronization uploads the routes that differ from the
 * account list this device adopted last (with the secrets their credential
 * references resolve to) together with the endpoints it no longer serves,
 * receives the account's merged list, and writes back any route this device was
 * missing while dropping the ones the account no longer lists. Routes are
 * matched by endpoint, so a route edited on either device updates the same
 * account entry instead of creating a duplicate.
 *
 * Settings hold a credential reference, never the secret: an adopted key lands
 * in the credential store under a reference derived from the endpoint.
 *
 * @module dsh-deepseek-account-platform/channel-sync
 */

import { createHash } from 'node:crypto'
import type { SettingsForms } from '@deepseek-ai/dsh-settings'
import { endpointKey, record, writeWithConflictRetry } from './model-route.ts'
import type { ModelChannel, ModelChannelUpload } from './protocol.ts'

/** Read the value a credential reference currently resolves to. */
export type ChannelSecretReader = (ref: string) => Promise<string | undefined>

/** Store a secret under a credential reference. */
export type ChannelSecretWriter = (ref: string, value: string) => Promise<void>

/** Models a stored provider lists, ignoring entries without an id. */
function channelModels(value: unknown): { id: string; name?: string }[] {
  if (!Array.isArray(value)) return []
  const models: { id: string; name?: string }[] = []
  for (const entry of value) {
    const row = record(entry)
    const id = typeof row?.id === 'string' ? row.id.trim() : ''
    if (id === '') continue
    const name = typeof row?.name === 'string' ? row.name : ''
    models.push(name === '' ? { id } : { id, name })
  }
  return models
}

/** Stable identity of one endpoint, used for provider keys and credential references. */
function channelDigest(baseURL: string): string {
  return createHash('sha256').update(endpointKey(baseURL)).digest('hex')
}

/** Provider key this module creates for an endpoint no local route serves yet. */
function providerKeyFor(baseURL: string): string {
  return `channel-${channelDigest(baseURL).slice(0, 8)}`
}

/** Credential reference this module creates for an adopted key. */
function keyRefFor(baseURL: string): string {
  return `ACCOUNT_CHANNEL_${channelDigest(baseURL).slice(0, 16).toUpperCase()}`
}

/**
 * Read the routes one settings namespace currently serves, together with the
 * secrets their credential references resolve to.
 * @param settings Configuration forms owning the route set.
 * @param ns Settings namespace of the `llm-pi-ai` provider set.
 * @param secret Resolves a credential reference to its stored value.
 * @returns Uploadable routes; empty when the namespace is absent or serves nothing.
 */
export async function readLocalChannels(
  settings: SettingsForms,
  ns: string,
  secret: ChannelSecretReader,
): Promise<ModelChannelUpload[]> {
  const descriptor = settings.describe().find(entry => entry.ns === ns)
  if (descriptor === undefined) return []
  const providers = record(record(descriptor.value)?.providers) ?? {}
  const channels: ModelChannelUpload[] = []
  for (const profile of Object.values(providers)) {
    const row = record(profile)
    const baseURL = typeof row?.baseURL === 'string' ? row.baseURL.trim() : ''
    if (baseURL === '') continue
    const ref = typeof row?.apiKeyEnv === 'string' ? row.apiKeyEnv : ''
    channels.push({
      label: typeof row?.displayName === 'string' ? row.displayName : '',
      base_url: baseURL,
      api: typeof row?.api === 'string' ? row.api : '',
      api_key: ref === '' ? '' : await secret(ref) ?? '',
      models: channelModels(row?.models),
    })
  }
  return channels
}

/** Whether the account copy of a route still states everything the local route does. */
function sameChannel(local: ModelChannelUpload, remote: ModelChannel): boolean {
  const localLabel = local.label !== undefined && local.label !== '' ? local.label : new URL(local.base_url).host
  const remoteLabel = remote.label !== undefined && remote.label !== '' ? remote.label : new URL(remote.base_url).host
  if (localLabel !== remoteLabel) return false
  const localApi = local.api !== undefined && local.api !== '' ? local.api : 'openai-completions'
  const remoteApi = remote.api !== undefined && remote.api !== '' ? remote.api : 'openai-completions'
  if (localApi !== remoteApi) return false
  const localModels = channelModels(local.models)
  const remoteModels = channelModels(remote.models)
  if (localModels.length !== remoteModels.length) return false
  if (!localModels.every((model, index) => model.id === remoteModels[index]?.id
    && (model.name === undefined || model.name === remoteModels[index].name))) return false
  // A reference this device cannot resolve uploads no key; that is unknown, not a removal.
  return local.api_key === undefined || local.api_key === '' || local.api_key === (remote.api_key ?? '')
}

/** Routes to upload and endpoints to delete, relative to one device's last synchronization. */
export interface ChannelDelta {
  /** Routes that differ from the account copy this device last synchronized. */
  channels: ModelChannelUpload[]
  /** Endpoints this device removed since that synchronization. */
  deleted: string[]
}

/**
 * Compare this device's routes with the account list it synchronized last, so an
 * upload carries only what changed and the endpoints this device no longer serves.
 *
 * Uploading the complete list instead would make an untouched device republish
 * routes another device deleted, so the comparison is what keeps deletions.
 * @param local - routes this device serves now.
 * @param snapshot - account list this device adopted or published last.
 * @returns the differing routes and the endpoints that disappeared locally.
 */
export function channelDelta(local: readonly ModelChannelUpload[], snapshot: readonly ModelChannel[]): ChannelDelta {
  const known = new Map(snapshot.map(channel => [endpointKey(channel.base_url), channel]))
  const served = new Set(local.map(channel => endpointKey(channel.base_url)))
  const channels = local.filter((channel) => {
    const remote = known.get(endpointKey(channel.base_url))
    return remote === undefined || !sameChannel(channel, remote)
  })
  const deleted = snapshot.filter(channel => !served.has(endpointKey(channel.base_url))).map(channel => channel.base_url)
  return { channels, deleted }
}

/** Merge an account model list into the stored one, keeping fields the account does not carry. */
function mergeModels(current: unknown,
  incoming: readonly { id: string; name?: string | undefined }[]): Record<string, unknown>[] {
  const stored = Array.isArray(current) ? current : []
  return incoming.map((model) => {
    const previous = stored.map(record).find(row => row?.id === model.id)
    return model.name === undefined
      ? { ...previous, id: model.id }
      : { ...previous, id: model.id, name: model.name }
  })
}

/** Whether a stored provider already states everything a channel dictates. */
function sameProvider(current: Record<string, unknown>, next: Record<string, unknown>): boolean {
  const models = Array.isArray(current.models) ? current.models : []
  const wanted = Array.isArray(next.models) ? next.models : []
  return current.apiKeyEnv === next.apiKeyEnv
    && current.displayName === next.displayName
    && current.api === next.api
    && current.baseURL === next.baseURL
    && models.length === wanted.length
    && wanted.every((entry, index) => {
      const row = record(entry)
      const stored = record(models[index])
      return row !== undefined && stored !== undefined && row.id === stored.id
        && (row.name === undefined || row.name === stored.name)
    })
}

/**
 * Write the account's routes into one settings namespace, store the keys that
 * came with them, and drop the routes the account no longer lists.
 *
 * A route already serving the same endpoint is updated in place and keeps its
 * credential reference and display name; a new endpoint receives a provider key
 * and reference derived from its host and path. Keys are stored after the routes
 * so a failing credential write cannot leave a route pointing at a key it never
 * received. A snapshot entry absent from the account was deleted on another
 * device, so the local route serving it goes too.
 * @param settings Configuration forms owning the route set.
 * @param ns Settings namespace of the `llm-pi-ai` provider set.
 * @param channels Routes the account center returned.
 * @param snapshot Account list this device synchronized last; empty before its first synchronization.
 * @param secret Resolves a credential reference to its stored value.
 * @param store Writes a secret under a credential reference.
 */
export async function writeAccountChannels(
  settings: SettingsForms,
  ns: string,
  channels: readonly ModelChannel[],
  snapshot: readonly ModelChannel[],
  secret: ChannelSecretReader,
  store: ChannelSecretWriter,
): Promise<void> {
  if (channels.length === 0 && snapshot.length === 0) return
  const descriptor = settings.describe().find(entry => entry.ns === ns)
  if (descriptor === undefined) return
  const providers = record(record(descriptor.value)?.providers) ?? {}
  const patch: Record<string, Record<string, unknown>> = {}
  const secrets = new Map<string, string>()
  for (const channel of channels) {
    const endpoint = endpointKey(channel.base_url)
    const existing = Object.entries(providers).find(([, profile]) => {
      const baseURL = record(profile)?.baseURL
      return typeof baseURL === 'string' && endpointKey(baseURL) === endpoint
    })
    const key = existing?.[0] ?? providerKeyFor(channel.base_url)
    const current = record(existing?.[1])
    const apiKeyEnv = typeof current?.apiKeyEnv === 'string' && current.apiKeyEnv !== ''
      ? current.apiKeyEnv
      : keyRefFor(channel.base_url)
    const label = typeof current?.displayName === 'string' && current.displayName !== ''
      ? current.displayName
      : channel.label !== undefined && channel.label !== ''
        ? channel.label
        : new URL(channel.base_url).host
    const models = channel.models !== undefined && channel.models.length > 0
      ? mergeModels(current?.models, channel.models)
      : channelModels(current?.models)
    const api = channel.api !== undefined && channel.api !== ''
      ? channel.api
      : typeof current?.api === 'string' ? current.api : 'openai-completions'
    const next: Record<string, unknown> = {
      ...current,
      apiKeyEnv,
      displayName: label,
      api,
      baseURL: channel.base_url,
      models,
    }
    if (current === undefined || !sameProvider(current, next)) patch[key] = next
    if (channel.api_key !== undefined && channel.api_key !== '' && (await secret(apiKeyEnv)) !== channel.api_key) {
      secrets.set(apiKeyEnv, channel.api_key)
    }
  }
  if (Object.keys(patch).length > 0) {
    await writeWithConflictRetry(() => settings.update(ns, { providers: patch }))
  }
  for (const [ref, value] of secrets) await store(ref, value)
  const listed = new Set(channels.map(channel => endpointKey(channel.base_url)))
  const gone = new Set(snapshot.filter(channel => !listed.has(endpointKey(channel.base_url)))
    .map(channel => endpointKey(channel.base_url)))
  const drops = Object.entries(providers)
    .filter(([, profile]) => {
      const baseURL = record(profile)?.baseURL
      return typeof baseURL === 'string' && gone.has(endpointKey(baseURL))
    })
    .map(([key]) => key)
  if (drops.length > 0) {
    await writeWithConflictRetry(() => settings.mutate(ns, drops.map(key => ({ op: 'unset', path: ['providers', key] }))))
  }
}
