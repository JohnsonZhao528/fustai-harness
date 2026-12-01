/**
 * Filesystem side of the skill market: stage, validate, and atomically swap a
 * downloaded skill directory, plus the enable/disable and removal moves.
 * @module @deepseek-ai/dsh-skill-market/src/installer
 */

import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { ArchiveError, readTarGz, type ArchiveLimits } from './archive.ts'

/** Directories the installer writes to. */
export interface SkillRoots {
  /** Directory the skill loader scans; enabled skills live here. */
  readonly skills: string
  /** Holding directory for disabled skills. */
  readonly disabled: string
  /** Where replaced directories are kept for rollback. */
  readonly backups: string
}

/** Frontmatter fields required in a skill package. */
export interface SkillManifest {
  /** Skill name; must match the catalog entry. */
  readonly name: string
  /** One-line description shown by the skill loader. */
  readonly description: string
}

/** One file of a skill bundled with the market. */
export interface BundledSkillFile {
  /** Install-relative path such as `SKILL.md`. */
  readonly path: string
  /** File contents. */
  readonly content: string
}

/** A package that cannot be installed. */
export class SkillInstallError extends Error {
  /**
   * @param message - Why the package was rejected.
   */
  constructor(message: string) {
    super(message)
    this.name = 'SkillInstallError'
  }
}

/**
 * Parse `SKILL.md` frontmatter.
 * @param text - Full `SKILL.md` contents.
 * @returns The declared name and description.
 * @throws SkillInstallError when the frontmatter is absent or incomplete.
 */
export function parseSkillManifest(text: string): SkillManifest {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!match) throw new SkillInstallError('SKILL.md has no frontmatter')
  const fields = readFrontmatterFields(match[1] ?? '')
  const name = fields.get('name')
  const description = fields.get('description')
  if (name === undefined || !name.trim()) {
    throw new SkillInstallError('SKILL.md frontmatter declares no name')
  }
  if (description === undefined || !description.trim()) {
    throw new SkillInstallError('SKILL.md frontmatter declares no description')
  }
  return { name: name.trim(), description: description.trim() }
}

/**
 * Read the scalar fields this installer needs from a frontmatter block,
 * folding block scalars into one line.
 * @param block - Lines between the two `---` fences.
 * @returns Field values by key.
 */
function readFrontmatterFields(block: string): Map<string, string> {
  const fields = new Map<string, string>()
  let key: string | undefined
  let folded: string[] = []
  const flush = (): void => {
    if (key !== undefined) fields.set(key, folded.join(' ').trim())
    key = undefined
    folded = []
  }
  for (const line of block.split(/\r?\n/)) {
    if (/^[ \t]/.test(line)) {
      if (key === undefined) continue
      const text = line.trim()
      if (text !== '') folded.push(text)
      continue
    }
    flush()
    const pair = /^([A-Za-z][\w-]*):(.*)$/.exec(line)
    if (pair === null) continue
    const field = pair[1] as string
    const value = (pair[2] ?? '').trim()
    if (value === '' || /^[|>][+-]?$/.test(value)) {
      key = field
      continue
    }
    fields.set(field, unquote(value))
  }
  flush()
  return fields
}

/**
 * @param value - Inline frontmatter scalar.
 * @returns The value without matching surrounding quotes.
 */
function unquote(value: string): string {
  const quote = value[0]
  if ((quote === '"' || quote === "'") && value.length > 1 && value.endsWith(quote)) {
    return value.slice(1, -1)
  }
  return value
}

/**
 * Compute the SHA-256 digest of package bytes.
 * @param bytes - Downloaded package.
 * @returns Lowercase hexadecimal digest.
 */
export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * Stage a verified package, validate its manifest, and swap it into place.
 * @param roots - Install, disabled, and backup directories.
 * @param name - Expected skill name from the catalog.
 * @param version - Version being installed.
 * @param bytes - Downloaded package bytes.
 * @param maxUnpackedBytes - Decompressed size ceiling.
 * @returns Absolute path of the installed directory.
 * @throws SkillInstallError (or ArchiveError) without leaving a partial install.
 */
export async function installSkillPackage(
  roots: SkillRoots,
  name: string,
  version: string,
  bytes: Uint8Array,
  maxUnpackedBytes: number,
): Promise<string> {
  const limits: ArchiveLimits = { maxUnpackedBytes, maxEntries: 2000 }
  const entries = readTarGz(bytes, limits)
  const files = planFiles(entries)
  const manifestEntry = files.get('SKILL.md')
  if (!manifestEntry) throw new SkillInstallError('package has no SKILL.md at its root')
  const manifest = parseSkillManifest(manifestEntry.toString('utf8'))
  if (manifest.name !== name) {
    throw new SkillInstallError(`package declares skill "${manifest.name}" but the index lists "${name}"`)
  }

  await mkdir(roots.skills, { recursive: true })
  await mkdir(roots.disabled, { recursive: true })
  await mkdir(roots.backups, { recursive: true })

  const staging = join(roots.skills, `.staging-${randomUUID()}`)
  await mkdir(staging, { recursive: true })
  try {
    for (const [path, data] of files) {
      const target = join(staging, path)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, data)
    }
    return await swapIntoPlace(roots, name, version, staging)
  } catch (error) {
    await rm(staging, { recursive: true, force: true })
    throw error
  }
}

/**
 * Install a skill whose files ship inside the market package, bypassing the
 * download and archive steps. The manifest is validated exactly like a
 * downloaded package before the directory is swapped into place.
 * @param roots - Install, disabled, and backup directories.
 * @param name - Expected skill name from the catalog.
 * @param version - Version being installed.
 * @param files - Bundled files keyed by install-relative path.
 * @returns Absolute path of the installed directory.
 * @throws SkillInstallError without leaving a partial install.
 */
export async function installBundledSkill(
  roots: SkillRoots,
  name: string,
  version: string,
  files: readonly BundledSkillFile[],
): Promise<string> {
  const manifestEntry = files.find(file => file.path === 'SKILL.md')
  if (!manifestEntry) throw new SkillInstallError('bundled skill has no SKILL.md')
  const manifest = parseSkillManifest(manifestEntry.content)
  if (manifest.name !== name) {
    throw new SkillInstallError(`bundled skill declares "${manifest.name}" but the index lists "${name}"`)
  }

  await mkdir(roots.skills, { recursive: true })
  await mkdir(roots.disabled, { recursive: true })
  await mkdir(roots.backups, { recursive: true })

  const staging = join(roots.skills, `.staging-${randomUUID()}`)
  await mkdir(staging, { recursive: true })
  try {
    for (const file of files) {
      const target = join(staging, file.path)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, file.content)
    }
    return await swapIntoPlace(roots, name, version, staging)
  } catch (error) {
    await rm(staging, { recursive: true, force: true })
    throw error
  }
}

/**
 * Move a disabled skill back under the enabled root.
 * @param roots - Install and disabled directories.
 * @param name - Skill name.
 * @returns The enabled directory path.
 * @throws SkillInstallError when no disabled copy exists.
 */
export async function enableSkill(roots: SkillRoots, name: string): Promise<string> {
  const from = join(roots.disabled, name)
  const to = join(roots.skills, name)
  if (!existsSync(from)) throw new SkillInstallError(`skill ${name} has no disabled copy`)
  await mkdir(roots.skills, { recursive: true })
  await rm(to, { recursive: true, force: true })
  await rename(from, to)
  return to
}

/**
 * Move an enabled skill under the disabled root.
 * @param roots - Install and disabled directories.
 * @param name - Skill name.
 * @returns The disabled directory path.
 * @throws SkillInstallError when no enabled copy exists.
 */
export async function disableSkill(roots: SkillRoots, name: string): Promise<string> {
  const from = join(roots.skills, name)
  const to = join(roots.disabled, name)
  if (!existsSync(from)) throw new SkillInstallError(`skill ${name} has no enabled copy`)
  await mkdir(roots.disabled, { recursive: true })
  await rm(to, { recursive: true, force: true })
  await rename(from, to)
  return to
}

/**
 * Delete a skill from either root.
 * @param roots - Install and disabled directories.
 * @param name - Skill name.
 * @returns True when at least one copy was removed.
 */
export async function removeSkillDirectory(roots: SkillRoots, name: string): Promise<boolean> {
  let removed = false
  for (const root of [roots.skills, roots.disabled]) {
    const target = join(root, name)
    if (existsSync(target)) {
      await rm(target, { recursive: true, force: true })
      removed = true
    }
  }
  return removed
}

/**
 * Read the manifest of an installed skill.
 * @param directory - Installed skill directory.
 * @returns The parsed manifest.
 */
export async function readInstalledManifest(directory: string): Promise<SkillManifest> {
  return parseSkillManifest(await readFile(join(directory, 'SKILL.md'), 'utf8'))
}

/**
 * Map archive entries to root-relative file paths, stripping a single wrapper
 * directory when the package uses one.
 * @param entries - Entries read from the package.
 * @returns File contents keyed by install-relative path.
 * @throws SkillInstallError when two entries claim the same path or the package is empty.
 */
function planFiles(entries: readonly { path: string; data: Buffer; directory: boolean }[]): Map<string, Buffer> {
  const files = entries.filter(entry => !entry.directory)
  if (files.length === 0) throw new SkillInstallError('package contains no files')
  const roots = new Set(entries.map(entry => entry.path.split('/')[0]))
  const wrapper = roots.size === 1 && !files.some(file => file.path === 'SKILL.md') ? [...roots][0] : undefined
  const planned = new Map<string, Buffer>()
  for (const file of files) {
    const relative = wrapper ? file.path.slice(wrapper.length + 1) : file.path
    if (!relative) continue
    if (planned.has(relative)) throw new SkillInstallError(`package contains duplicate entry ${relative}`)
    planned.set(relative, file.data)
  }
  if (!planned.has('SKILL.md')) throw new SkillInstallError('package has no SKILL.md at its root')
  return planned
}

/**
 * Replace the installed directory with a validated staging directory.
 * @param roots - Install and backup directories.
 * @param name - Skill name.
 * @param version - Version being installed, used in the backup name.
 * @param staging - Validated directory ready to become the install.
 * @returns Absolute path of the installed directory.
 */
async function swapIntoPlace(
  roots: SkillRoots,
  name: string,
  version: string,
  staging: string,
): Promise<string> {
  const target = join(roots.skills, name)
  let backup: string | undefined
  if (existsSync(target)) {
    backup = join(roots.backups, `${name}-${version}-${Date.now()}`)
    await rename(target, backup)
  }
  try {
    await rename(staging, target)
  } catch (error) {
    if (backup) await rename(backup, target)
    throw error
  }
  return target
}

/**
 * Convert an archive failure into the market's structure failure class.
 * @param error - Error raised while reading or validating a package.
 * @returns True when the failure is about package structure or contents.
 */
export function isStructureFailure(error: unknown): boolean {
  return error instanceof ArchiveError || error instanceof SkillInstallError
}
