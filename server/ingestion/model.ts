import type { EvidenceFormat, TestErrorKind, TestStatus } from '../../src/types.js'

export const PARSER_VERSION = '1'

/** How a report points at something a test attached; resolved against uploads later, never fetched. */
export interface AttachmentRef {
  name: string
  contentType: string | null
  role: string | null
  sha256?: string
  artifactId?: string
  /** A path as written by the producer's machine. It is a lookup key into the manifest, never opened. */
  path?: string
  /** Small attachments embedded in the report itself. */
  inlineBase64?: string
}

export interface NormalizedTest {
  suite: string
  name: string
  file: string | null
  project: string | null
  browser: string | null
  parameters: Record<string, string> | null
  retry: number
  status: TestStatus
  durationMs: number | null
  errorMessage: string | null
  errorStack: string | null
  errorKind: TestErrorKind
  stdout: string | null
  attachments: AttachmentRef[]
}

export interface NormalizedReport {
  framework: string
  format: EvidenceFormat
  formatVersion: string
  parserVersion: string
  startedAt: string | null
  tests: NormalizedTest[]
  /** Things accepted but worth knowing, e.g. an unrecognised report version. */
  warnings: string[]
}

export class IngestionError extends Error {
  constructor(
    message: string,
    readonly code: 'invalid' | 'unsupported' | 'too_large' | 'unsafe' = 'invalid',
  ) {
    super(message)
    this.name = 'IngestionError'
  }
}

export const MAX_TESTS = 50_000
export const MAX_MESSAGE = 8_000
export const MAX_STACK = 12_000
export const MAX_STDOUT = 10_000

/** Removes terminal colour codes some runners leave in messages. */
// eslint-disable-next-line no-control-regex
export const stripAnsi = (value: string) => value.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')

export const clip = (value: string | null | undefined, max: number): string | null => {
  if (value === null || value === undefined) return null
  const text = stripAnsi(String(value))
  return text.length > max ? `${text.slice(0, max)}…[truncated]` : text
}
