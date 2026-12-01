/**
 * Model-backed ordering for knowledge base searches whose keyword score gives no
 * strong signal. One bounded auxiliary call orders the candidates it is sent;
 * every failure leaves the keyword order untouched.
 * @module @deepseek-ai/dsh-knowledge-base/src/rerank
 */

import { z } from 'zod'
import { headTail, modelText, parseJsonObject } from './organize.ts'
import type { OrganizeModel } from './organize.ts'
import type { Context } from '@deepseek-ai/cordis'

/** One candidate the model may reorder: its id, title, and excerpt. */
export interface RerankCandidate {
  /** Entry id the model echoes back. */
  readonly id: string
  /** Entry title. */
  readonly title: string
  /** Content excerpt around the match. */
  readonly snippet: string
}

/** JSON the rerank prompt asks the model to return. */
const RerankOrderSchema = z.object({
  order: z.array(z.string()).max(50),
})

const RERANK_SYSTEM =
  'You order knowledge base entries by how well each one answers one query. '
  + 'Reply with a single JSON object and nothing else: {"order": string[]}. '
  + '"order" lists every candidate id exactly once, most useful first. '
  + 'Judge by the answer each entry would give, not by how often the query words appear.'

/**
 * Order the candidates for one query.
 * @param ctx - Host context exposing the LLM service.
 * @param model - Resolved organize model: route plus bounds.
 * @param input - The query and the candidates in keyword order.
 * @returns The candidates, most useful first; ids the reply omits, repeats, or
 * invents leave the known candidates in their keyword order.
 * @throws when the call fails or the output is not the required JSON.
 */
export async function rerankHits<T extends RerankCandidate>(
  ctx: Context,
  model: OrganizeModel,
  input: { readonly query: string; readonly candidates: readonly T[] },
): Promise<T[]> {
  const { candidates } = input
  const listed = candidates
    .map(candidate => `- ${candidate.id}: ${candidate.title} — ${candidate.snippet}`)
    .join('\n')
  const body = `Query: ${input.query}\n\nCandidates:\n${listed}`
  const text = await modelText(
    ctx,
    model,
    RERANK_SYSTEM,
    headTail(body, model.maxInputBytes),
    'dsh-knowledge-base-rerank',
  )
  const byId = new Map(candidates.map(candidate => [candidate.id, candidate]))
  const ordered: T[] = []
  for (const id of RerankOrderSchema.parse(parseJsonObject(text)).order) {
    const candidate = byId.get(id)
    if (candidate !== undefined && !ordered.includes(candidate)) ordered.push(candidate)
  }
  for (const candidate of candidates) {
    if (!ordered.includes(candidate)) ordered.push(candidate)
  }
  return ordered
}
