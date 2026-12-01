/**
 * Integrity of the pinned asset lock against a local copy of the real bge-small-zh-v1.5 files.
 * Self-skips when the fixture directory is absent so CI never downloads weights.
 */
import { existsSync } from 'node:fs'
import { copyFile, mkdtemp, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { Config } from '../src/config.ts'
import { assetPath, cacheComplete, readLock, verifyRuntime } from '../src/runtime.ts'

const fixtureRoot = process.env.DSH_EMBEDDING_FIXTURE_DIR ?? join(tmpdir(), 'bge-files')
const lock = readLock()
const hasFixture = lock.files.every(file => existsSync(join(fixtureRoot, file.path.replace(/\//g, '_'))))
const check = hasFixture ? it : it.skip

check('verifies the pinned hashes and sizes against the real files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-embed-real-'))
  const config = Config({ dataRoot: root })
  for (const file of lock.files) {
    const destination = assetPath(config, lock, file)
    await mkdir(dirname(destination), { recursive: true })
    await copyFile(join(fixtureRoot, file.path.replace(/\//g, '_')), destination)
  }
  expect(cacheComplete(config, lock)).toBe(true)
  expect(await verifyRuntime(config, lock, new AbortController().signal)).toBe(true)
})
