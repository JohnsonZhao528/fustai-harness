import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { apply, inject, name } from '../src/index.ts'

describe('computer-use windows plugin', () => {
  it('declares the driver identity and the tool registry it needs', () => {
    expect(name).toBe('computer-use-windows')
    expect(inject).toEqual(['tools'])
  })

  it('rejects activation when no tool registry is available', async () => {
    const ctx = new Context()
    await expect(apply(ctx)).rejects.toThrow()
  })
})
