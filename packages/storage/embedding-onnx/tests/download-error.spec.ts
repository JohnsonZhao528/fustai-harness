/** Download failures carry a categorized, actionable reason. */
import { expect, it } from 'vitest'
import { EmbeddingDownloadError, classifyDownloadFailure } from '../src/download-error.ts'

it('classifies transport errors as network', () => {
  expect(classifyDownloadFailure(Object.assign(new Error('dns'), { code: 'ENOTFOUND' }))).toBe('network')
  expect(classifyDownloadFailure(Object.assign(new Error('reset'), { code: 'ECONNRESET' }))).toBe('network')
})

it('classifies filesystem errors as storage', () => {
  expect(classifyDownloadFailure(Object.assign(new Error('ro'), { code: 'EROFS' }))).toBe('storage')
})

it('classifies unrecognized errors as unknown', () => {
  expect(classifyDownloadFailure(new Error('mystery'))).toBe('unknown')
  expect(classifyDownloadFailure(undefined)).toBe('unknown')
})

it('names reason, file, status and source in the message', () => {
  const http = new EmbeddingDownloadError({ file: 'onnx/model.onnx', source: 'https://a.example', reason: 'http', status: 503 })
  expect(http.message).toContain('http')
  expect(http.message).toContain('HTTP 503')
  expect(http.message).toContain('from https://a.example')
  expect(http.download.reason).toBe('http')
  const bare = new EmbeddingDownloadError({ file: 'x', source: '', reason: 'unsupported' }, { cause: new Error('root') })
  expect(bare.message).not.toContain('from')
  expect(bare.cause).toBeInstanceOf(Error)
})
