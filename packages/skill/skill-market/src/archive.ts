/**
 * Minimal, strict tar.gz reader for skill packages. Only regular files and
 * directories are accepted: links, device nodes, and extended headers are
 * rejected instead of interpreted, so a crafted package cannot escape the
 * staging directory.
 * @module @deepseek-ai/dsh-skill-market/src/archive
 */

import { gunzipSync } from 'node:zlib'

/** One regular file or directory read from a skill package. */
export interface ArchiveEntry {
  /** Normalized relative path using `/` separators. */
  readonly path: string
  /** File bytes; empty for a directory entry. */
  readonly data: Buffer
  /** Whether the entry is a directory. */
  readonly directory: boolean
}

/** Bounds applied while reading an archive. */
export interface ArchiveLimits {
  /** Maximum decompressed bytes across the whole package. */
  readonly maxUnpackedBytes: number
  /** Maximum number of archive entries. */
  readonly maxEntries: number
}

/** A package that violates the archive or path rules. */
export class ArchiveError extends Error {
  /**
   * @param message - Why the archive was rejected.
   */
  constructor(message: string) {
    super(message)
    this.name = 'ArchiveError'
  }
}

/**
 * Read a gzip-compressed tar package within the given bounds.
 * @param bytes - Compressed package bytes.
 * @param limits - Decompressed size and entry-count limits.
 * @returns Regular files and directories in archive order.
 * @throws ArchiveError when decompression fails or the archive breaks the rules.
 */
export function readTarGz(bytes: Uint8Array, limits: ArchiveLimits): ArchiveEntry[] {
  let raw: Buffer
  try {
    raw = gunzipSync(bytes, { maxOutputLength: limits.maxUnpackedBytes })
  } catch (error) {
    throw new ArchiveError(`package is not a readable gzip archive: ${(error as Error).message}`)
  }
  return readTar(raw, limits)
}

/**
 * Normalize one archive path and reject anything that could escape the target.
 * @param value - Raw path from a tar header.
 * @returns Relative path without a leading `./`.
 * @throws ArchiveError for absolute paths, traversal, or backslashes.
 */
export function normalizeArchivePath(value: string): string {
  const path = value.replace(/^(\.\/)+/, '')
  if (!path || path === '.') throw new ArchiveError('archive contains an empty path')
  if (path.includes('\\')) throw new ArchiveError(`archive path uses backslashes: ${path}`)
  if (path.includes('\0')) throw new ArchiveError('archive path contains a NUL byte')
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) {
    throw new ArchiveError(`archive path is absolute: ${path}`)
  }
  const segments = path.split('/')
  if (segments.some(segment => segment === '..')) {
    throw new ArchiveError(`archive path escapes the package root: ${path}`)
  }
  return path
}

/**
 * Read uncompressed tar bytes.
 * @param raw - Decompressed tar image.
 * @param limits - Entry and size bounds.
 * @returns Regular files and directories in archive order.
 * @throws ArchiveError for unsupported entry types or corrupt headers.
 */
function readTar(raw: Buffer, limits: ArchiveLimits): ArchiveEntry[] {
  const entries: ArchiveEntry[] = []
  let offset = 0
  while (offset + 512 <= raw.length) {
    const header = raw.subarray(offset, offset + 512)
    if (isZeroBlock(header)) return entries
    verifyChecksum(header)
    const size = readSize(header)
    const type = String.fromCharCode(header[156] ?? 0)
    const name = normalizeArchivePath(readName(header))
    const dataStart = offset + 512
    const dataEnd = dataStart + size
    if (dataEnd > raw.length) throw new ArchiveError(`archive entry ${name} is truncated`)
    if (entries.length >= limits.maxEntries) {
      throw new ArchiveError(`archive has more than ${limits.maxEntries} entries`)
    }
    if (type === '2' || type === '1') {
      throw new ArchiveError(`archive entry ${name} is a link, which skill packages may not contain`)
    }
    if (type === '5') {
      entries.push({ path: name, data: Buffer.alloc(0), directory: true })
    } else if (type === '0' || type === '\0') {
      entries.push({ path: name, data: raw.subarray(dataStart, dataEnd), directory: false })
    } else {
      throw new ArchiveError(`archive entry ${name} uses unsupported type '${type}'`)
    }
    offset = dataStart + Math.ceil(size / 512) * 512
  }
  return entries
}

/**
 * @param block - One 512-byte tar header block.
 * @returns True when the block is all zeroes, which terminates the archive.
 */
function isZeroBlock(block: Buffer): boolean {
  for (const byte of block) if (byte !== 0) return false
  return true
}

/**
 * @param header - One tar header block.
 * @returns The declared entry size in bytes.
 * @throws ArchiveError when the size field is not plain octal.
 */
function readSize(header: Buffer): number {
  const field = readCString(header, 124, 12).trim()
  if (!field) return 0
  if (!/^[0-7]+$/.test(field)) throw new ArchiveError(`archive entry has a non-octal size: ${field}`)
  return Number.parseInt(field, 8)
}

/**
 * @param header - One tar header block.
 * @returns Entry name, including the ustar `prefix` field when present.
 */
function readName(header: Buffer): string {
  const name = readCString(header, 0, 100)
  const magic = readCString(header, 257, 6)
  if (magic.startsWith('ustar')) {
    const prefix = readCString(header, 345, 155)
    if (prefix) return `${prefix}/${name}`
  }
  return name
}

/**
 * @param block - One tar header block.
 * @throws ArchiveError when the stored checksum does not match the header.
 */
function verifyChecksum(block: Buffer): void {
  const stored = readCString(block, 148, 8).trim()
  if (!/^[0-7]+$/.test(stored)) throw new ArchiveError('archive header has an invalid checksum field')
  const expected = Number.parseInt(stored, 8)
  let sum = 0
  for (let index = 0; index < block.length; index += 1) {
    sum += index >= 148 && index < 156 ? 32 : (block[index] ?? 0)
  }
  if (sum !== expected) throw new ArchiveError('archive header checksum does not match')
}

/**
 * @param block - Buffer containing a NUL-terminated field.
 * @param start - Field start offset.
 * @param length - Field length.
 * @returns Field text up to the first NUL.
 */
function readCString(block: Buffer, start: number, length: number): string {
  const field = block.subarray(start, start + length)
  const end = field.indexOf(0)
  return field.subarray(0, end === -1 ? field.length : end).toString('utf8')
}
