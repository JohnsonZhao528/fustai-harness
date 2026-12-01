/**
 * Continuous conversation capture: read one conversation, decide whether it
 * holds durable facts, and describe them as items keyed by a stable slot.
 *
 * The slot is the identity of a captured fact. A title-derived key would break
 * the moment the user renames the entry — the next pass would find no key and
 * write a second row, stranding the edit on the first.
 * @module @deepseek-ai/dsh-knowledge-base/src/capture
 */

import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { MAX_CATEGORY_NAME_LENGTH } from './categories.ts'
import {
  composeHeadTailInput,
  modelText,
  parseJsonObject,
  type CategoryInventoryItem,
  type OrganizeModel,
} from './organize.ts'

/** One event from a replayed session log. */
export type SessionLogEvent = Awaited<ReturnType<SessionQueryEngine['readSession']>>['events'][number]

/** Content blocks carried by a user or assistant message. */
type SessionContentBlock =
  Extract<SessionLogEvent, { readonly type: 'user/message' }>['data']['content'][number]

/** What kind of content an item states. The kind, not the model's preference, decides its scope. */
export type CaptureItemKind = 'preference' | 'procedure' | 'project-fact' | 'reference'

/** Scope the capture model suggested for an item; the Host makes the final call. */
export type CaptureItemScope = 'project' | 'global'

/** One durable fact a capture pass extracted from a conversation. */
export interface CaptureItem {
  /** Short stable key naming the fact; unchanged across passes for the same fact. */
  readonly slot: string
  /** Concise self-contained title. */
  readonly title: string
  /** The durable fact itself. */
  readonly content: string
  /** Model-chosen category display name, existing or new. */
  readonly category: string
  /** Short tags for local filtering. */
  readonly tags: readonly string[]
  /** Alternative names, synonyms, and keywords that mean the same fact. */
  readonly aliases: readonly string[]
  /** What kind of content this is; decides whether the item may leave the project scope. */
  readonly kind: CaptureItemKind
  /** Scope the model suggested; only a preference may be filed global. */
  readonly scope: CaptureItemScope
  /** Why the model chose that kind and scope, stored so the page can show it. */
  readonly scopeReason: string
}

/** One capture pass's judgement of a conversation. */
export interface CapturePlan {
  /** Whether the conversation holds anything durable; false leaves `items` empty. */
  readonly remember: boolean
  /** The durable facts, at most `maxItemsPerSession`. */
  readonly items: readonly CaptureItem[]
}

/** One item a previous pass already captured from the same conversation. */
export interface CapturedSlotHint {
  /** Slot the previous pass assigned; the model must reuse it for the same fact. */
  readonly slot: string
  /** Title that item had, so the model can recognize the same fact. */
  readonly title: string
}

/** One conversation read from the session log, reduced to what a capture pass needs. */
export interface ConversationView {
  /** sha256 of the complete user and assistant text; any edit changes it. */
  readonly digest: string
  /** Transcript rendered for the prompt. */
  readonly transcript: string
  /** Characters of user and assistant text before the transcript cap. */
  readonly textChars: number
  /** Whether the conversation holds at least one assistant text message. */
  readonly hasAssistantText: boolean
  /** Longest user message, used when the session has no stored title. */
  readonly firstUserText: string
}

/** JSON the capture prompt asks the model to return for one conversation. */
const CapturePlanSchema = z.object({
  remember: z.boolean(),
  items: z.array(z.object({
    slot: z.string().trim().min(1).max(64),
    title: z.string().trim().min(1).max(120),
    content: z.string().trim().min(1).max(500),
    category: z.string().trim().min(1).max(MAX_CATEGORY_NAME_LENGTH),
    tags: z.array(z.string()).max(5),
    aliases: z.array(z.string()).max(8),
    kind: z.enum(['preference', 'procedure', 'project-fact', 'reference']),
    scope: z.enum(['project', 'global']),
    scopeReason: z.string().trim().min(1).max(200),
  })).max(10),
})

/**
 * Transcript cap before the transcript reaches the prompt builder. The prompt
 * budget is the real bound; this only keeps a huge session from being copied
 * into memory twice.
 */
const MAX_TRANSCRIPT_CHARS = 200_000

/**
 * Credential-shaped runs replaced before an item is written.
 *
 * Over-redacting a note is recoverable; storing a live token in the knowledge
 * base is not, and the store outlives the session that produced it. Each entry
 * redacts the whole match, except the `key: value` form, which keeps the key
 * name so the note still reads as a note.
 */
const SECRET_PATTERNS: readonly { readonly pattern: RegExp; readonly replace: string }[] = [
  { pattern: /\b(?:sk|rk|pk)-[A-Za-z0-9_-]{16,}\b/g, replace: '[redacted]' },
  { pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, replace: '[redacted]' },
  { pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replace: '[redacted]' },
  { pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, replace: '[redacted]' },
  { pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, replace: '[redacted]' },
  { pattern: /\bBearer\s+[A-Z0-9._~+/-]{16,}=*/gi, replace: '[redacted]' },
  {
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    replace: '[redacted]',
  },
  {
    pattern: /(\b[A-Z0-9_-]*(?:api[_-]?key|token|secret|password|passwd|credential)[A-Z0-9_-]*\s*[:=]\s*)["'`]?[^\s"'`,;]{8,}/gi,
    replace: '$1[redacted]',
  },
]

/**
 * Replace credential-shaped runs with `[redacted]`.
 * @param text - Text bound for storage in the knowledge base.
 * @returns The text with every recognized credential replaced.
 */
export function redactSecrets(text: string): string {
  let redacted = text
  for (const { pattern, replace } of SECRET_PATTERNS) redacted = redacted.replace(pattern, replace)
  return redacted
}

/**
 * @param content - Message content blocks.
 * @returns Trimmed text blocks joined by newlines; reasoning and tool calls contribute nothing.
 */
function messageText(content: readonly SessionContentBlock[]): string {
  const parts: string[] = []
  for (const block of content) {
    if (block.type !== 'text') continue
    const text = block.text.trim()
    if (text !== '') parts.push(text)
  }
  return parts.join('\n')
}

/**
 * Collect user and assistant text from a replayed session log.
 *
 * Only messages the user actually typed enter the transcript: prompts and
 * injected context also arrive as user messages but carry another source, and
 * capturing them would let the harness's own text become a remembered fact.
 * @param events - Complete event log, oldest first.
 * @returns The transcript, its digest, and the pre-filter facts a pass needs.
 */
export function buildConversationView(events: readonly SessionLogEvent[]): ConversationView {
  const parts: string[] = []
  let textChars = 0
  let firstUserText = ''
  let hasAssistantText = false
  for (const event of events) {
    if (event.type === 'user/message') {
      if (event.data.source.kind !== 'user') continue
      const text = messageText(event.data.content)
      if (text === '') continue
      if (firstUserText === '' || text.length > firstUserText.length) firstUserText = text
      textChars += text.length
      parts.push(`User: ${text}`)
      continue
    }
    if (event.type !== 'assistant/message') continue
    const text = messageText(event.data.message.content)
    if (text === '') continue
    hasAssistantText = true
    textChars += text.length
    parts.push(`Assistant: ${text}`)
  }
  const full = parts.join('\n\n')
  const digest = createHash('sha256').update(full).digest('base64url')
  return {
    digest,
    transcript: full.length > MAX_TRANSCRIPT_CHARS ? full.slice(0, MAX_TRANSCRIPT_CHARS) : full,
    textChars,
    hasAssistantText,
    firstUserText,
  }
}

/**
 * @param maxItems - Most items one pass may extract.
 * @param maxAliases - Most alternative names one item may carry.
 * @returns The capture system prompt.
 */
function captureSystem(maxItems: number, maxAliases: number): string {
  return 'You maintain a long-term memory shared by later sessions. Read one conversation and decide '
    + 'whether it holds anything durable. Reply with a single JSON object and nothing else: '
    + '{"remember": boolean, "items": [{"slot": string, "title": string, "content": string, '
    + '"category": string, "tags": string[], "aliases": string[], "kind": string, "scope": string, '
    + '"scopeReason": string}]}. '
    + '"remember" is false when the conversation holds nothing durable — small talk, a question '
    + 'answered from general knowledge, or work that reached no reusable conclusion. When it is '
    + 'false, "items" must be empty. '
    + `Otherwise produce at most ${maxItems} items. One item is one separable fact: a preference, a `
    + 'procedure, and a project fact are three items, never one merged item. '
    + '"slot" is a short lowercase key naming the fact. Reuse a slot listed under "Already captured" '
    + 'verbatim when the item is the same fact even if its wording changed, and invent a new key only '
    + 'for a fact not captured yet. '
    + '"title" is a concise self-contained name of at most 120 characters. '
    + '"content" states the durable fact in at most 500 characters. '
    + `"category" is a category display name of at most ${MAX_CATEGORY_NAME_LENGTH} characters. `
    + 'Reuse an existing category name verbatim whenever one fits; propose a new short category name '
    + 'only when none does. '
    + '"tags" holds at most 5 short tags. '
    + `"aliases" holds at most ${maxAliases} alternative names, synonyms, or keywords that name `
    + 'exactly the same fact — the words a later search might use instead, such as the tool name for '
    + 'a described procedure. Never add a merely related topic. '
    + '"kind" is one of "preference" (a stated user liking or dislike that holds across projects), '
    + '"procedure" (how to do something in this repository), "project-fact" (a fact about this '
    + 'repository or workspace), or "reference" (a general fact worth recalling). '
    + '"scope" is "global" only for a preference the user stated, and "project" otherwise; never file '
    + 'a project fact or a procedure as global. '
    + '"scopeReason" is one short sentence giving the evidence for that kind and scope. '
    + 'Text between omission markers is missing from the conversation. Never state a fact that only '
    + 'the omitted text could support.'
}

/**
 * Ask the capture model what one conversation is worth remembering as.
 * @param ctx - Host context exposing the LLM service.
 * @param model - Resolved organize model: route plus bounds.
 * @param input - Conversation title, transcript, category inventory, the slots already captured, and the item bounds.
 * @returns Parsed plan; `remember` false carries no items.
 * @throws when the call fails or the output is not the required JSON.
 */
export async function planCapture(
  ctx: Context,
  model: OrganizeModel,
  input: {
    readonly storedTitle: string
    readonly transcript: string
    readonly inventory: readonly CategoryInventoryItem[]
    readonly captured: readonly CapturedSlotHint[]
    readonly maxItems: number
    readonly maxAliases: number
  },
): Promise<CapturePlan> {
  const header = input.storedTitle === '' ? '' : `Conversation title: ${input.storedTitle}\n\n`
  const captured = input.captured.length === 0
    ? 'Already captured from this conversation: none'
    : `Already captured from this conversation:\n${
      input.captured.map(hint => `- ${hint.slot} (${hint.title})`).join('\n')}`
  const body = composeHeadTailInput(
    `${header}${captured}\n\nConversation:\n${input.transcript}`,
    input.inventory,
    model.maxInputBytes,
  )
  const text = await modelText(
    ctx,
    model,
    captureSystem(input.maxItems, input.maxAliases),
    body,
    'dsh-knowledge-base-capture',
  )
  const plan = CapturePlanSchema.parse(parseJsonObject(text))
  return plan.remember ? { remember: true, items: plan.items.slice(0, input.maxItems) } : { remember: false, items: [] }
}
