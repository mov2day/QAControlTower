import { createHash } from 'node:crypto'
import type { FailureCategory, TestErrorKind, TestStatus } from '../../src/types.js'
import { stripAnsi } from './model.js'

export const FINGERPRINT_VERSION = 1

const ASSERTION =
  /\bexpect\(|AssertionError|AssertionFailedError|ComparisonFailure|\bto(Be|Equal|Have|Contain|Match|StrictEqual|Throw|Pass)\w*\(|\bExpected\b[\s\S]{0,200}\bReceived\b/
const ENVIRONMENT =
  /ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|net::ERR_|browserType\.launch|Executable doesn't exist|browser has (been closed|disconnected)|Target (page, context or browser )?has been closed/i

/** Decides what kind of error text this is, from the text alone. Anything unclear stays `unknown`. */
export function errorKindOf(
  status: TestStatus,
  message: string | null,
  declared?: TestErrorKind,
): TestErrorKind {
  if (declared && declared !== 'unknown') return declared
  if (status === 'passed' || status === 'skipped') return 'unknown'
  if (status === 'timedOut') return message && ASSERTION.test(stripAnsi(message)) ? 'assertion' : 'unknown'
  if (!message) return 'unknown'
  const text = stripAnsi(message)
  if (ASSERTION.test(text)) return 'assertion'
  return 'error'
}

export interface Classifiable {
  status: TestStatus
  errorKind: TestErrorKind
  errorMessage: string | null
  errorStack?: string | null
}

export const isFailing = (status: TestStatus) =>
  status === 'failed' || status === 'errored' || status === 'timedOut' || status === 'interrupted'

/** Category of a failing test result. It never claims a root cause: unclear failures stay `unknown`. */
export function categoryOf(result: Classifiable): FailureCategory {
  if (result.errorKind === 'assertion') return 'test_assertion'
  const text = `${result.errorMessage ?? ''}\n${(result.errorStack ?? '').slice(0, 2000)}`
  if (ENVIRONMENT.test(stripAnsi(text))) return 'test_environment'
  return 'unknown'
}

const normalise = (message: string | null) =>
  stripAnsi(message ?? '')
    .split('\n')[0]
    .toLowerCase()
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<id>')
    .replace(/(?:[a-z]:)?[\w./\\-]+\.(?:ts|tsx|js|jsx|java|py|rb)(?::\d+)*/g, '<file>')
    .replace(/0x[0-9a-f]+/g, '<hex>')
    .replace(/\d+/g, '#')
    .replace(/\s+/g, ' ')
    .slice(0, 200)
    .trim()

/** Same scope (repository), same kind of failure, same test, same normalised first line. */
export function fingerprintOf(
  scope: string,
  category: FailureCategory,
  parts: { project?: string | null; suite?: string | null; name?: string | null; message?: string | null },
): string {
  return createHash('sha256')
    .update(
      [
        FINGERPRINT_VERSION,
        scope,
        category,
        parts.project ?? '',
        parts.suite ?? '',
        parts.name ?? '',
        normalise(parts.message ?? null),
      ].join('\u0000'),
    )
    .digest('hex')
    .slice(0, 16)
}

/** Identity of a test across retries and attempts. */
export const identityOf = (parts: {
  project: string | null
  suite: string
  name: string
  parameters: Record<string, string> | null
}) =>
  createHash('sha256')
    .update(
      JSON.stringify([
        parts.project ?? '',
        parts.suite,
        parts.name,
        parts.parameters ? Object.entries(parts.parameters).sort() : null,
      ]),
    )
    .digest('hex')
    .slice(0, 20)
