/**
 * Model-backed organize helpers: bounded auxiliary model calls that classify
 * legacy entries and the shared transport the capture and rerank prompts use.
 * Every failure throws; callers keep their keyword or raw-transcript order and
 * never fail the pass that asked.
 * @module @deepseek-ai/dsh-knowledge-base/src/organize
 */

import { BlockAssembler, createUserMessage, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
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

/**
 * Effort that spends none of the output budget on thinking. These prompts only
 * format a small JSON reply, and reasoning tokens count against `maxTokens`.
 */
const NO_REASONING = ReasoningEffortId('off')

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
  if (inventory.length === 0) return 'No categories exist yet.'
  const lines = inventory.map(item => `- ${item.name} (${item.entryCount} entries)`)
  return `Existing categories, most-used first:\n${lines.join('\n')}`
}

/** Reference dimensions: the breadth a category should keep, not an allowed set. */
export const CATEGORY_DIMENSIONS: ReadonlyArray<readonly [id: string, meaning: string]> = [
  ['user', 'who the user is: identity, background, accounts, and environment'],
  ['operation', 'a repeatable procedure or command sequence'],
  ['project', 'facts, decisions, or status about one specific project or workspace'],
  ['preference', 'standards, conventions, and how the user wants work done'],
  ['reference', 'external material: documentation, links, specifications, general knowledge'],
  ['other', 'only when none of the dimensions above fits'],
]

const DIMENSION_LIST = CATEGORY_DIMENSIONS
  .map(([id, meaning]) => `- ${id}: ${meaning}`)
  .join('\n')

/**
 * Prompt text fixing how a category is named. Models reuse an existing name and
 * may propose a new one, but only at the breadth of the reference dimensions, so
 * one pass cannot fragment a store into per-entry names.
 */
export const CATEGORY_RULE =
  `"category" is a category display name of at most ${MAX_CATEGORY_NAME_LENGTH} characters naming one `
  + 'broad subject area that can hold many later entries. Reuse an existing name verbatim whenever one '
  + 'covers the entry; propose a new short name only when none does. A new name stays as broad as these '
  + 'reference dimensions:\n'
  + `${DIMENSION_LIST}\n`
  + 'Never name a category after one file, command, session, or single fact.'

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
  }, callDeadline.signal, (controls, info) => {
    // A route that lists no `off` still reasons at its minimum level; leave it
    // alone rather than turn a capture pass into a rejected call.
    if (info.reasoning?.efforts.some(effort => effort.id === NO_REASONING) !== true) return controls
    return { ...controls, reasoningEffort: NO_REASONING }
  })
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

/** JSON the consolidation prompt asks the model to return. */
const CategoryMergeSchema = z.object({
  categories: z.array(z.object({
    from: z.string().trim().min(1).max(MAX_CATEGORY_NAME_LENGTH),
    to: z.string().trim().min(1).max(MAX_CATEGORY_NAME_LENGTH),
  })),
})

const CONSOLIDATE_SYSTEM =
  'You keep the categories of a knowledge base few and broad. '
  + 'Reply with a single JSON object and nothing else: {"categories":[{"from": string, "to": string}]}. '
  + '"from" is one of the listed category names, verbatim. "to" is the broader category that should hold '
  + 'everything filed under "from": reuse a listed name that already covers them, or take one of these '
  + 'reference dimensions when it fits:\n'
  + `${DIMENSION_LIST}\n`
  + 'Merge the narrowest and least-used categories first, give each listed name at most one target, and '
  + 'name a target that is not in the list only when it covers several of them. '
  + 'Omit a category that already sits at the right breadth.'

/**
 * Ask the organize model to fold a fragmented category set into at most `limit`
 * names. The caller enforces the limit: a reply that leaves too many names
 * still contributes its merges, and the caller folds the rest.
 * @param ctx - Host context exposing the LLM service.
 * @param model - Resolved organize model: route plus bounds.
 * @param inventory - Categories in use, most-used first.
 * @param limit - Most categories the reply may leave behind.
 * @returns Category name to target name; a name the reply omits keeps itself.
 * @throws when the call fails, the reply is not the required JSON, or it maps a name the
 * inventory does not list.
 */
export async function consolidateCategoryNames(
  ctx: Context,
  model: OrganizeModel,
  inventory: readonly CategoryInventoryItem[],
  limit: number,
): Promise<ReadonlyMap<string, string>> {
  const block = `${renderInventory(inventory)}\n\nKeep at most ${limit} categories.`
  const text = await modelText(
    ctx,
    model,
    CONSOLIDATE_SYSTEM,
    fitInput(block, model.maxInputBytes),
    'dsh-knowledge-base-organize',
  )
  const known = new Set(inventory.map(item => item.name))
  const mapping = new Map<string, string>()
  for (const pair of CategoryMergeSchema.parse(parseJsonObject(text)).categories) {
    if (!known.has(pair.from)) throw new Error(`organize model mapped unknown category ${pair.from}`)
    mapping.set(pair.from, pair.to)
  }
  return mapping
}
