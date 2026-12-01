/**
 * REAL-composition proof: the shipped storage shape (hub + JSON backend +
 * domain facility) and the knowledge base boot together through the vendored
 * Loader from a cordis.yml, and an entry created through the composed service
 * outlives the process as a document under the JSON backend's root.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomainPlugin from '@deepseek-ai/dsh-storage-domain'
import * as StorageJsonPlugin from '@deepseek-ai/dsh-storage-json'
import KnowledgeBaseService from '@deepseek-ai/dsh-knowledge-base'

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

/**
 * Boot the shipped storage stack and the knowledge base through the Loader over
 * one JSON root. `llm` and `workspaceRegistry` are stubbed because they are the
 * non-deterministic model boundary and an unrelated project lookup; every
 * storage service the entry is durable against is the real shipped plugin.
 * @param directory - Directory holding the YAML and the JSON backend's root.
 * @returns The context that owns the loaded tree.
 */
async function boot(directory: string): Promise<Context> {
  const configPath = join(directory, 'cordis.yml')
  await writeFile(configPath, [
    "- name: '@deepseek-ai/dsh-storage'",
    "- name: '@deepseek-ai/dsh-storage-json'",
    '  config:',
    `    root: ${JSON.stringify(join(directory, 'units'))}`,
    "- name: '@deepseek-ai/dsh-storage-domain'",
    '  config:',
    '    backend: json',
    "- name: '@deepseek-ai/dsh-knowledge-base'",
    '  config:',
    '    provider: account',
    '    model: deepseek-flash',
    '',
  ].join('\n'))

  const booted = new Context()
  booted.baseUrl = pathToFileURL(directory).href + '/'
  await booted.plugin(Loader)
  booted.loader.builtins.include = Include
  booted.provide('llm', {
    prepareCall: async () => { throw new Error('the composition test scripts no model call') },
  } as never)
  booted.provide('workspaceRegistry', { resolveByPath: async () => undefined } as never)
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-storage', Storage],
    ['@deepseek-ai/dsh-storage-json', StorageJsonPlugin],
    ['@deepseek-ai/dsh-storage-domain', StorageDomainPlugin],
    ['@deepseek-ai/dsh-knowledge-base', KnowledgeBaseService],
  ])
  // A complete `ModuleLoaderV2` literal rather than an assertion: the `version` discriminant
  // narrows `loader.internal` to V2, and the members the composed plugins never reach throw.
  booted.loader.internal = {
    version: 'v2',
    loadCache: new Map(),
    async import(specifier: string) {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return modules.get(specifier)
    },
    register(): never { throw new Error('unexpected module hook registration') },
    getOrCreateModuleJob(): never { throw new Error('unexpected module job creation') },
    resolveSync(): never { throw new Error('unexpected synchronous module resolution') },
    load(): never { throw new Error('unexpected module load') },
  }
  await booted.loader.create({
    name: 'cordis:include',
    config: { path: pathToFileURL(configPath).href },
  })
  await booted.loader.await()
  return booted
}

describe('real Loader composition', () => {
  it('loads every entry and serves a created entry through the composed service', async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-knowledge-base-loader-'))
    context = await boot(root)

    const unloaded = [...context.loader.entries()]
      .filter(entry => entry.fiber === undefined && !entry.disabled)
      .map(entry => entry.options.name)
    expect(unloaded).toEqual([])

    const created = await context.knowledgeBase.create({
      title: 'Composed entry',
      content: 'Created through the Loader.',
      tags: ['loader'],
    })
    expect(created).toMatchObject({ ok: true })
    await expect(context.knowledgeBase.list()).resolves.toMatchObject({
      entries: [{ title: 'Composed entry', content: 'Created through the Loader.', tags: ['loader'] }],
    })
  })

  it('keeps a created entry across a restart of the same JSON root', async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-knowledge-base-loader-'))
    const first = await boot(root)
    await first.knowledgeBase.create({ title: 'Durable entry', content: 'Survives a restart.', tags: [] })
    await first.fiber.dispose()

    context = await boot(root)
    await expect(context.knowledgeBase.list()).resolves.toMatchObject({
      entries: [{ title: 'Durable entry', content: 'Survives a restart.' }],
    })
  })
})
