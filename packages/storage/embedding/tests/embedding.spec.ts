/** The cosine helper scores vectors without touching a model. */
import { describe, expect, it } from 'vitest'
import { cosineSimilarity } from '../src/index.ts'

describe('cosineSimilarity', () => {
  it('scores identical directions as 1', () => {
    expect(cosineSimilarity([1, 2, 3], [2, 4, 6])).toBeCloseTo(1)
  })
  it('scores opposite directions as -1', () => {
    expect(cosineSimilarity([1, 0], [-1, 0])).toBeCloseTo(-1)
  })
  it('scores orthogonal vectors as 0', () => {
    expect(cosineSimilarity([1, 0], [0, 1])).toBe(0)
  })
  it('returns 0 when either vector has zero magnitude', () => {
    expect(cosineSimilarity([0, 0, 0], [1, 2, 3])).toBe(0)
    expect(cosineSimilarity([1, 2, 3], [0, 0, 0])).toBe(0)
  })
  it('throws when the vectors differ in length', () => {
    expect(() => cosineSimilarity([1, 2], [1])).toThrow(/differ in length/)
  })
})
