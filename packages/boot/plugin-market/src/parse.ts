/** Decoding, JSON parsing, and format validation of a fetched index body; the parse Worker runs the root read. */
import { MarketIndexError, parseMarketIndexDocument, type MarketIndexDocument } from '@deepseek-ai/dsh-plugin-market-index'

/** A validated index root, or the JSON path, rule, and diagnostic of the first violation; `$` covers UTF-8 and JSON errors. */
export type IndexParseResult =
  | { readonly ok: true; readonly document: MarketIndexDocument }
  | { readonly ok: false; readonly path: string; readonly reason: string; readonly message: string }

/** The request a parse Worker receives as `workerData`. */
export interface IndexParseRequest {
  readonly body: Uint8Array
  readonly url: string
}

/** A decoded JSON value, or why the body is not strict UTF-8 JSON. */
export type JsonBodyResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly reason: string }

/**
 * Decode a body as strict UTF-8 and parse it as JSON.
 * @param body - the complete response body.
 * @returns the parsed value, or the rule the body violates.
 */
export function decodeJsonBody(body: Uint8Array): JsonBodyResult {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(body)
  } catch {
    // A fatal TextDecoder throws only for malformed UTF-8.
    return { ok: false, reason: 'must be UTF-8' }
  }
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch (error) {
    return { ok: false, reason: `must be JSON: ${(error as Error).message}` }
  }
}

/**
 * Decode a body as strict UTF-8, parse it as JSON, and validate it as a format-1 index or a format-2 header.
 * @param body - the complete response body.
 * @param url - the index URL relative references resolve against.
 * @returns the validated document, or the first violation.
 */
export function parseIndexBody(body: Uint8Array, url: string): IndexParseResult {
  const decoded = decodeJsonBody(body)
  if (!decoded.ok) return { ok: false, path: '$', reason: decoded.reason, message: decoded.reason }
  try {
    return { ok: true, document: parseMarketIndexDocument(decoded.value, url) }
  } catch (error) {
    /* v8 ignore next -- parseMarketIndexDocument throws nothing but its own validation failure */
    if (!(error instanceof MarketIndexError)) throw error
    return { ok: false, path: error.path, reason: error.reason, message: error.message }
  }
}
