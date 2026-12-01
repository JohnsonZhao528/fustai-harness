/**
 * Mirror the models the account's inference gateway serves into the local
 * provider settings, so every device signed in to the same account offers the
 * same route and the same model list.
 *
 * The account center already shares one inference key across devices. What a
 * fresh device does not have is the route that key addresses: this module asks
 * the gateway which models it serves, writes them into the pi-ai settings
 * section (reusing the route already serving that endpoint, if any), and moves
 * the default model onto that route when the previous selection is gone.
 *
 * Discovery never stores the key: it travels with the one request that lists
 * the endpoint's models. Settings remain the only place that decides which
 * routes the harness serves.
 *
 * @module dsh-deepseek-account-platform/model-route
 */

import type { LlmDiscoveredModel, LlmModelDiscoveryRequest } from '@deepseek-ai/dsh-llm'
import type { SettingsDescriptor, SettingsForms } from '@deepseek-ai/dsh-settings'

/** Endpoint, credential, and settings targets for one account-owned route. */
export interface AccountModelRouteSpec {
  /** Settings namespace of the route set; the `llm-pi-ai` profile entry id. */
  settingsNs: string
  /** Settings namespace of the default-model selection. */
  defaultModelNs: string
  /** Route key to create when no existing route already serves this endpoint. */
  provider: string
  /** Display name for a route this module creates; empty uses the endpoint host. */
  displayName: string
  /** Wire protocol every model on the route speaks. */
  api: string
  /** Credential reference the route resolves its key from per request. */
  apiKeyEnv: string
  /** Endpoint every model on the route is served from. */
  baseURL: string
  /** Account key used for this discovery request alone. */
  apiKey: string
}

/** Host services one synchronization needs. */
export interface AccountModelRouteHost {
  /** Interrogate this host's route settings namespace for its model list. */
  discover(request: LlmModelDiscoveryRequest): Promise<readonly LlmDiscoveredModel[]>
  /** Schema-derived plugin configuration forms. */
  settings: SettingsForms
}

/** The route a synchronization settled on, with the models it now lists. */
interface WrittenRoute {
  /** Route key the models were written to. */
  key: string
  /** Model ids in gateway order. */
  models: readonly string[]
}

/**
 * A plain data object, or `undefined` for anything else.
 * @param value Value read from stored settings JSON.
 * @returns The value as a string-keyed record, or `undefined` when it is not a plain object.
 */
export function record(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

/**
 * Key identifying one endpoint regardless of trailing slashes and host case.
 * @param value Endpoint URL.
 * @returns Host and path used to compare two routes for the same gateway.
 */
export function endpointKey(value: string): string {
  let url: URL
  try { url = new URL(value) } catch {
    // Not a URL: compare the literal text, which is all the account gave us.
    return value.trim().replace(/\/+$/, '')
  }
  return `${url.host.toLowerCase()}${url.pathname.replace(/\/+$/, '')}`
}

/** One gateway model as a pi-ai `models` entry, omitting capabilities it did not disclose. */
function modelEntry(model: LlmDiscoveredModel): Record<string, unknown> {
  const entry: Record<string, unknown> = { id: model.id }
  if (model.name !== undefined) entry.name = model.name
  if (model.contextWindow !== undefined) entry.contextWindow = model.contextWindow
  if (model.maxTokens !== undefined) entry.maxTokens = model.maxTokens
  if (model.inputModalities !== undefined) entry.input = [...model.inputModalities]
  return entry
}

/** Whether an existing model list already carries every gateway-disclosed field. */
function sameModels(current: unknown, next: readonly Record<string, unknown>[]): boolean {
  if (!Array.isArray(current) || current.length !== next.length) return false
  return next.every((wanted, index) => {
    const stored = record(current[index])
    return stored !== undefined && stored.id === wanted.id
      && (wanted.name === undefined || stored.name === wanted.name)
      && (wanted.contextWindow === undefined || stored.contextWindow === wanted.contextWindow)
      && (wanted.maxTokens === undefined || stored.maxTokens === wanted.maxTokens)
  })
}

/** Whether a stored route already states exactly what the gateway reports. */
function sameRoute(current: Record<string, unknown> | undefined, next: Record<string, unknown>): boolean {
  if (current === undefined) return false
  return current.apiKeyEnv === next.apiKeyEnv
    && current.displayName === next.displayName
    && current.api === next.api
    && current.baseURL === next.baseURL
    && sameModels(current.models, next.models as readonly Record<string, unknown>[])
}

/**
 * Settings refuse a write whose namespace moved since it was read. That is a
 * concurrent edit, not a contradictory one: re-reading and applying the same
 * edit again is the documented recovery.
 * @param error Value thrown by a settings write.
 * @returns Whether the write may be retried against a fresh revision.
 */
function isSettingsConflict(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'SETTINGS_CONFLICT'
}

/**
 * Run a settings write, re-reading the namespace once if another writer intervened.
 * @param operation Settings write to attempt, retried once against a fresh revision after a conflict.
 */
export async function writeWithConflictRetry(operation: () => Promise<void>): Promise<void> {
  try {
    await operation()
  } catch (error) {
    if (!isSettingsConflict(error)) throw error
    await operation()
  }
}

/** The descriptor one namespace currently exposes, if it is mounted and configurable. */
function descriptorOf(descriptors: readonly SettingsDescriptor[], ns: string): SettingsDescriptor | undefined {
  return descriptors.find(descriptor => descriptor.ns === ns)
}

/**
 * Create or refresh the route serving the account endpoint and return it.
 * @param settings Configuration forms owning the route set.
 * @param spec Account endpoint and credential reference.
 * @param models Models the gateway reported, in its order.
 * @returns The route written, or `undefined` when the settings entry is absent.
 */
async function writeRoute(
  settings: SettingsForms,
  spec: AccountModelRouteSpec,
  models: readonly LlmDiscoveredModel[],
): Promise<WrittenRoute | undefined> {
  const descriptor = descriptorOf(settings.describe(), spec.settingsNs)
  if (descriptor === undefined) return undefined
  const providers = record(record(descriptor.value)?.providers) ?? {}
  const existing = Object.entries(providers).find(([, profile]) => {
    const baseURL = record(profile)?.baseURL
    return typeof baseURL === 'string' && endpointKey(baseURL) === endpointKey(spec.baseURL)
  })
  const key = existing?.[0] ?? spec.provider
  const current = record(existing?.[1])
  const displayName = typeof current?.displayName === 'string' && current.displayName.length > 0
    ? current.displayName
    : spec.displayName === '' ? new URL(spec.baseURL).host : spec.displayName
  const next = {
    apiKeyEnv: spec.apiKeyEnv,
    displayName,
    api: spec.api,
    baseURL: spec.baseURL,
    models: models.map(modelEntry),
  }
  if (!sameRoute(current, next)) {
    await writeWithConflictRetry(() => settings.update(spec.settingsNs, { providers: { [key]: next } }))
  }
  return { key, models: models.map(model => model.id) }
}

/**
 * Point the default-model selection at the account route when its current
 * choice no longer exists, keeping a selection that still names a mounted
 * route and a model the account gateway serves.
 * @param settings Configuration forms owning the default-model entry.
 * @param spec Account endpoint and route targets.
 * @param route Route the models were written to.
 * @param fallback First model id the gateway reported.
 */
async function alignDefaultModel(
  settings: SettingsForms,
  spec: AccountModelRouteSpec,
  route: WrittenRoute,
  fallback: string,
): Promise<void> {
  const descriptors = settings.describe()
  const descriptor = descriptorOf(descriptors, spec.defaultModelNs)
  if (descriptor === undefined) return
  const value = record(descriptor.value)
  const provider = typeof value?.provider === 'string' ? value.provider : ''
  const model = typeof value?.model === 'string' ? value.model : ''
  if (provider === route.key && route.models.includes(model)) return
  const providers = record(record(descriptorOf(descriptors, spec.settingsNs)?.value)?.providers) ?? {}
  if (provider !== '' && provider !== route.key && Object.hasOwn(providers, provider)) return
  await writeWithConflictRetry(() => settings.mutate(spec.defaultModelNs, [
    { op: 'set', path: ['provider'], value: route.key },
    { op: 'set', path: ['model'], value: fallback },
  ], descriptor.revision))
}

/**
 * Ask the gateway for its models and make the local route list match them.
 *
 * A gateway that discloses nothing leaves the stored routes untouched: an empty
 * answer says the endpoint did not report a list, which is not evidence that the
 * account serves no models.
 * @param host Discovery and settings services.
 * @param spec Account endpoint and route targets.
 */
export async function syncAccountModelRoute(host: AccountModelRouteHost, spec: AccountModelRouteSpec): Promise<void> {
  const models = await host.discover({ baseURL: spec.baseURL, api: spec.api, apiKey: spec.apiKey })
  const fallback = models[0]
  if (fallback === undefined) return
  const written = await writeRoute(host.settings, spec, models)
  if (written === undefined) return
  await alignDefaultModel(host.settings, spec, written, fallback.id)
}
