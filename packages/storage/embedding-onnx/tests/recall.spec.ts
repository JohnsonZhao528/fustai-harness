/**
 * Recall-quality fixture against a FAKE deterministic provider. The "embeddings"
 * are hand-assigned topic one-hot vectors from a curated alias table; they are a
 * stand-in that lets the ranking contract run keyless and offline. This asserts only
 * that cosine ranking promotes a zero-literal-overlap paraphrase, not human-level semantics.
 */
import { describe, expect, it } from 'vitest'
import { cosineSimilarity, type EmbeddingAvailability, type EmbeddingModel, type EmbeddingRequest, type EmbeddingResult, type EmbeddingService } from '@deepseek-ai/dsh-embedding'

const TOPICS = ['weather', 'cooking', 'finance'] as const
const LEXICON: Record<(typeof TOPICS)[number], string[]> = {
  weather: ['weather', 'rain', 'sunny', 'forecast', 'temperature', 'precipitation', 'climate', 'outlook', 'degrees'],
  cooking: ['cooking', 'recipe', 'oven', 'simmer', 'bake', 'culinary', 'instructions', 'stove', 'boil', 'roast'],
  finance: ['finance', 'budget', 'invest', 'market', 'stocks', 'money', 'plan', 'portfolio', 'exchange', 'shares'],
}

const model: EmbeddingModel = { name: 'fake/one-hot', revision: 'test', dimensions: TOPICS.length, license: 'MIT', quantized: true }

/** Deterministic fake provider: a text maps to a normalized one-hot over its recognized topic. */
const fakeProvider: EmbeddingService = {
  model,
  maxInputChars: 2000,
  status: (): EmbeddingAvailability => ({ state: 'ready', model }),
  embed: async (request: EmbeddingRequest): Promise<EmbeddingResult> => ({
    model: model.name, dimensions: model.dimensions,
    vectors: request.texts.map((text) => {
      const words = text.toLowerCase().split(/[^a-z]+/).filter(Boolean)
      const oneHot = TOPICS.map(topic => (words.some(word => LEXICON[topic].includes(word)) ? 1 : 0))
      const magnitude = Math.hypot(...oneHot)
      return magnitude === 0 ? oneHot : oneHot.map(value => value / magnitude)
    }),
  }),
}

const entries = [
  { id: 'weather', text: 'rain and sunny weather forecast with rising temperature' },
  { id: 'cooking', text: 'a cooking recipe to simmer in the oven and bake' },
  { id: 'finance', text: 'invest a budget in the market and buy stocks' },
]

async function rank(query: string): Promise<string[]> {
  const { vectors: [queryVector] } = await fakeProvider.embed({ texts: [query] })
  const { vectors } = await fakeProvider.embed({ texts: entries.map(entry => entry.text) })
  return entries
    .map((entry, index) => ({ id: entry.id, score: cosineSimilarity(queryVector as number[], vectors[index] as number[]) }))
    .sort((a, b) => b.score - a.score)
    .map(scored => scored.id)
}

describe('recall quality with a fake deterministic provider', () => {
  it('ranks a zero-literal-overlap paraphrase above unrelated entries', async () => {
    const paraphrase = 'precipitation, climate outlook, degrees'
    for (const word of paraphrase.toLowerCase().split(/[^a-z]+/).filter(Boolean)) {
      expect(entries[0]?.text.toLowerCase()).not.toContain(word)
    }
    expect(await rank(paraphrase)).toEqual(['weather', 'cooking', 'finance'])
  })

  it('lifts the matching topic for each curated query', async () => {
    expect((await rank('culinary instructions to boil on the stove'))[0]).toBe('cooking')
    expect((await rank('grow your portfolio and exchange shares'))[0]).toBe('finance')
  })

  it('scores an unknown query as unrelated to every entry', async () => {
    const { vectors: [queryVector] } = await fakeProvider.embed({ texts: ['completely blank string'] })
    const { vectors } = await fakeProvider.embed({ texts: entries.map(entry => entry.text) })
    expect(entries.every((_entry, index) => cosineSimilarity(queryVector as number[], vectors[index] as number[]) === 0)).toBe(true)
  })
})
