/**
 * Model-backed organize helpers: bounded auxiliary model calls that classify
 * legacy entries and the shared transport the capture and rerank prompts use.
 * Every failure throws; callers keep their keyword or raw-transcript order and
 * never fail the pass that asked.
 * @module @deepseek-ai/dsh-knowledge-base/src/organize
 */

import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { FinishReason, GenerateOptions } from '@deepseek-ai/dsh-llm'
import { deadline } from '@deepseek-ai/dsh-timeout'
import { assertNever, deepFreeze } from '@deepseek-ai/dsh-util-values'
import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { MAX_CATEGORY_NAME_LENGTH } from './categories.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** Producer tag for knowledge-base organize model calls. */
    'dsh-knowledge-base-organize': { kind: 'dsh-knowledge-base-organize' }
    /** Producer tag for knowledge-base conversation-capture model calls. */
    'dsh-knowledge-base-capture': { kind: 'dsh-knowledge-base-capture' }
    /** Producer tag for knowledge-base search-reranking model calls. */
    'dsh-knowledge-base-rerank': { kind: 'dsh-knowledge-base-rerank' }
  }
}

/** Timeout reason code surfaced when an organize model call exceeds `timeoutMs`. */
export const KNOWLEDGE_ORGANIZE_TIMEOUT_CODE = 'KNOWLEDGE_ORGANIZE_TIMEOUT'

/** Provider and model of the auxiliary organize model. */
export interface OrganizeModelRoute {
  /** Configured provider name. */
  readonly provider: string
  /** Configured model id. */
  readonly model: string
}

/** Execution bounds for one organize model call. */
export interface OrganizeCallBounds {
  /** Maximum UTF-8 bytes in one model input. */
  readonly maxInputBytes: number
  /** Output-token cap for one model call. */
  readonly maxOutputTokens: number
  /** End-to-end deadline in milliseconds per model call, capped by `MAX_TIMER_DELAY_MS`. */
  readonly timeoutMs: number
  /** Most legacy entries one organize pass may reclassify. */
  readonly maxReclassifyPerPass: number
}

/** The resolved organize model: route plus per-call bounds, configured as a pair or absent. */
export interface OrganizeModel extends OrganizeModelRoute, OrganizeCallBounds {}

/** One category the model may reuse, with the number of entries filed under it. */
export interface CategoryInventoryItem {
  /** Display name to reuse verbatim. */
  readonly name: string
  /** Entries currently filed under this category. */
  readonly entryCount: number
}

/** JSON the classify prompt asks the model to return for one legacy entry. */
const EntryCategorySchema = z.object({
  category: z.string().trim().min(1).max(MAX_CATEGORY_NAME_LENGTH),
})

/**
 * Render the category reuse hint the organize, capture, and rerank prompts
 * share. Names are stored data: they
 * are listed, never interpreted, so a name cannot change the instructions
 * above it.
 * @param inventory - Existing categories, most-used first.
 * @returns The inventory block appended to a prompt.
 */
export function renderInventory(inventory: readonly CategoryInventoryItem[]): string {
  if (inventory.length === 0) return 'No categories exist yet; propose a short new category name.'
  const lines = inventory.map(item => `- ${item.name} (${item.entryCount} entries)`)
  return `Existing categories, most-used first:\n${lines.join('\n')}`
}

const CATEGORY_RULE =
  `"category" is a category display name of at most ${MAX_CATEGORY_NAME_LENGTH} characters. `
  + 'Reuse an existing category name verbatim whenever one fits; '
  + 'propose a new short category name only when none does.'

const CLASSIFY_SYSTEM =
  'You classify one knowledge entry into exactly one category. '
  + 'Reply with a single JSON object and nothing else: {"category": string}. '
  + CATEGORY_RULE

/** Marker appended by `fitInput` when the byte budget cuts the text. */
const TRUNCATION_MARKER = '\n\n…'

/** UTF-8 byte cost of the truncation marker. */
const TRUNCATION_MARKER_BYTES = Buffer.byteLength(TRUNCATION_MARKER, 'utf8')

/** Separator between the conversation or entry text and the category inventory. */
const INVENTORY_SEPARATOR = '\n\n'

/** UTF-8 byte cost of the inventory separator. */
const INVENTORY_SEPARATOR_BYTES = Buffer.byteLength(INVENTORY_SEPARATOR, 'utf8')

/**
 * Compose one model input: the text, truncated to what the inventory leaves
 * of the byte budget, then the reuse inventory. The inventory is part of the
 * input, so it spends the same budget as the text.
 * @param text - Conversation or entry text, including any header.
 * @param inventory - Existing categories, most-used first.
 * @param maxInputBytes - UTF-8 byte budget for the whole input.
 * @returns The model input.
 */
export function composeInput(
  text: string,
  inventory: readonly CategoryInventoryItem[],
  maxInputBytes: number,
): string {
  const block = renderInventory(inventory)
  const textBudget = Math.max(
    0,
    maxInputBytes - INVENTORY_SEPARATOR_BYTES - Buffer.byteLength(block, 'utf8'),
  )
  return `${fitInput(text, textBudget)}${INVENTORY_SEPARATOR}${block}`
}

/**
 * Terminal finish classification for one-shot organize calls: operational
 * failures throw, successful terminal kinds pass through.
 * @param finish - The terminal finish reason.
 * @throws with the failure code when the stream ended in error or abort.
 */
function terminalFinish(finish: FinishReason): void {
  switch (finish.kind) {
    case 'stop':
    case 'tool-calls':
    case 'max-tokens':
      return
    case 'error':
    case 'aborted': {
      const failure = new Error(finish.failure.message) as Error & { code?: string }
      failure.code = finish.failure.code
      throw failure
    }
    /* v8 ignore next -- closed FinishReason union exhaustiveness guard */
    default: return assertNever(finish, 'FinishReason')
  }
}

/**
 * Run one bounded auxiliary model call.
 * @param ctx - Host context exposing the LLM service.
 * @param model - Resolved organize model: route plus bounds.
 * @param system - System prompt.
 * @param input - Conversation or entry text sent as the user message.
 * @param kind - Producer tag stamped on the user message, so the call is attributable in a log.
 * @returns The model's text.
 * @throws when the call fails, times out, streams no text, or ends in error.
 */
export async function modelText(
  ctx: Context,
  model: OrganizeModel,
  system: string,
  input: string,
  kind: 'dsh-knowledge-base-organize' | 'dsh-knowledge-base-capture' | 'dsh-knowledge-base-rerank',
): Promise<string> {
  using callDeadline = deadline(undefined, model.timeoutMs, KNOWLEDGE_ORGANIZE_TIMEOUT_CODE)
  const call = await ctx.llm.prepareCall({
    provider: model.provider,
    model: model.model,
    maxTokens: model.maxOutputTokens,
  }, callDeadline.signal, controls => controls)
  const options: GenerateOptions = deepFreeze({
    ...call.config,
    messages: [createUserMessage({
      content: [{ type: 'text', text: input }],
      source: { kind },
    })],
    system,
    signal: callDeadline.signal,
  })
  const assembler = new BlockAssembler()
  for await (const chunk of call.stream(options)) assembler.push(chunk)
  terminalFinish(assembler.finish)
  const parts: string[] = []
  for (const block of assembler.blocks()) {
    if (block.type === 'text' && block.text.trim() !== '') parts.push(block.text.trim())
  }
  const text = parts.join('\n')
  if (text === '') throw new Error('organize model returned no text')
  return text
}

/**
 * Marker inserted where a head-and-tail truncation dropped the middle.
 * @internal
 */
export const OMISSION_MARKER = '\n\n…[middle omitted]…\n\n'

/** UTF-8 byte cost of the omission marker. */
const OMISSION_MARKER_BYTES = Buffer.byteLength(OMISSION_MARKER, 'utf8')

/**
 * Compose one model input from a transcript that may be far larger than the
 * budget: the head keeps the opening statement, the tail keeps the conclusion,
 * and the marker between them tells the model the middle is missing.
 * @param text - Conversation text, including any header.
 * @param inventory - Existing categories, most-used first.
 * @param maxInputBytes - UTF-8 byte budget for the whole input.
 * @returns The model input.
 */
export function composeHeadTailInput(
  text: string,
  inventory: readonly CategoryInventoryItem[],
  maxInputBytes: number,
): string {
  const block = renderInventory(inventory)
  const textBudget = Math.max(
    0,
    maxInputBytes - INVENTORY_SEPARATOR_BYTES - Buffer.byteLength(block, 'utf8'),
  )
  return `${headTail(text, textBudget)}${INVENTORY_SEPARATOR}${block}`
}

/**
 * Keep the head and the tail of one text within a byte budget.
 * @param input - Text to fit.
 * @param maxInputBytes - UTF-8 byte budget.
 * @returns The input itself when it fits, otherwise head, omission marker, and tail.
 */
export function headTail(input: string, maxInputBytes: number): string {
  if (Buffer.byteLength(input, 'utf8') <= maxInputBytes) return input
  const budget = maxInputBytes - OMISSION_MARKER_BYTES
  if (budget <= 0) return OMISSION_MARKER
  const headBudget = Math.ceil(budget / 2)
  const tailBudget = budget - headBudget
  return `${bytePrefix(input, headBudget)}${OMISSION_MARKER}${byteSuffix(input, tailBudget)}`
}

/**
 * @param length - Character count available to cut.
 * @param bytes - Byte count of the first `count` characters of the region under test.
 * @param maxBytes - UTF-8 byte budget.
 * @returns The largest character count whose region fits the budget.
 */
function largestFit(length: number, bytes: (count: number) => number, maxBytes: number): number {
  let low = 0
  let high = length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (bytes(mid) <= maxBytes) low = mid
    else high = mid - 1
  }
  return low
}

/**
 * @param input - Text to cut.
 * @param maxBytes - UTF-8 byte budget.
 * @returns The longest prefix within the budget.
 */
function bytePrefix(input: string, maxBytes: number): string {
  const count = largestFit(input.length, size => Buffer.byteLength(input.slice(0, size), 'utf8'), maxBytes)
  return input.slice(0, count)
}

/**
 * @param input - Text to cut.
 * @param maxBytes - UTF-8 byte budget.
 * @returns The longest suffix within the budget.
 */
function byteSuffix(input: string, maxBytes: number): string {
  const count = largestFit(input.length, size => Buffer.byteLength(input.slice(input.length - size), 'utf8'), maxBytes)
  return input.slice(input.length - count)
}

/**
 * Truncate one model input to the byte budget, appending an ellipsis marker when cut.
 * @param input - Conversation or entry text.
 * @param maxInputBytes - UTF-8 byte budget for the model input.
 * @returns Input within the budget.
 */
function fitInput(input: string, maxInputBytes: number): string {
  if (Buffer.byteLength(input, 'utf8') <= maxInputBytes) return input
  return `${bytePrefix(input, maxInputBytes - TRUNCATION_MARKER_BYTES)}${TRUNCATION_MARKER}`
}

/**
 * Parse the model's JSON reply.
 * @param text - Model text; the prompt demands a bare JSON object.
 * @returns The parsed object.
 * @throws when the reply is not valid JSON or not an object.
 */
export function parseJsonObject(text: string): unknown {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error: unknown) {
    throw new Error(`organize model reply is not JSON: ${String(error)}`)
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('organize model reply is not a JSON object')
  }
  return parsed
}

/**
 * Classify one legacy entry via the auxiliary model.
 * @param ctx - Host context exposing the LLM service.
 * @param model - Resolved organize model: route plus bounds.
 * @param input - Entry title and body, plus the categories to reuse before proposing one.
 * @returns The model-chosen category display name.
 * @throws when the call fails or the output is not the required JSON.
 */
export async function classifyEntry(
  ctx: Context,
  model: OrganizeModel,
  input: {
    readonly title: string
    readonly content: string
    readonly inventory: readonly CategoryInventoryItem[]
  },
): Promise<string> {
  const body = composeInput(`Title: ${input.title}\n\n${input.content}`, input.inventory, model.maxInputBytes)
  const text = await modelText(ctx, model, CLASSIFY_SYSTEM, body, 'dsh-knowledge-base-organize')
  return EntryCategorySchema.parse(parseJsonObject(text)).category
}
