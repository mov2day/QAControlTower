import { errorKindOf } from './classify.js'
import {
  IngestionError,
  MAX_MESSAGE,
  MAX_STACK,
  MAX_STDOUT,
  MAX_TESTS,
  PARSER_VERSION,
  clip,
  type AttachmentRef,
  type NormalizedReport,
  type NormalizedTest,
} from './model.js'
import { XmlError, childrenNamed, parseXml, type XmlNode } from './xml.js'
import type { TestErrorKind, TestStatus } from '../../src/types.js'

const RERUN_FAILURE = ['flakyFailure', 'flakyError', 'rerunFailure', 'rerunError']

const seconds = (value: string | undefined) => {
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 1000) : null
}

/** Jenkins-style `[[ATTACHMENT|path]]` lines in system-out name files the producer holds. */
function attachmentsIn(output: string): AttachmentRef[] {
  const found: AttachmentRef[] = []
  for (const match of output.matchAll(/\[\[ATTACHMENT\|([^\]\n]{1,500})\]\]/g)) {
    const path = match[1].trim()
    found.push({ name: path.split(/[\\/]/).pop() || path, contentType: null, role: null, path })
  }
  return found.slice(0, 50)
}

function failureOf(node: XmlNode): {
  message: string | null
  stack: string | null
  kind: TestErrorKind
  status: TestStatus
} {
  const message = clip(node.attrs.message ?? node.text.split('\n')[0] ?? null, MAX_MESSAGE)
  const type = node.attrs.type ?? ''
  const isAssertionType = /assert|comparison|expect/i.test(type)
  // JUnit's own vocabulary: <failure> is a failed assertion, <error> an unexpected exception.
  const kind: TestErrorKind =
    node.name.endsWith('Failure') || node.name === 'failure'
      ? 'assertion'
      : isAssertionType
        ? 'assertion'
        : 'error'
  return {
    message,
    stack: clip(node.text, MAX_STACK),
    kind,
    status: node.name.endsWith('Error') || node.name === 'error' ? 'errored' : 'failed',
  }
}

export function parseJUnit(xml: string): NormalizedReport {
  let root: XmlNode
  try {
    root = parseXml(xml)
  } catch (error) {
    if (error instanceof XmlError) throw new IngestionError(`Invalid JUnit XML: ${error.message}`, 'unsafe')
    throw error
  }
  if (root.name !== 'testsuites' && root.name !== 'testsuite') {
    throw new IngestionError(
      `Unsupported XML root <${root.name}>; expected <testsuites> or <testsuite>.`,
      'unsupported',
    )
  }

  const tests: NormalizedTest[] = []
  let startedAt: string | null = null

  const visit = (suite: XmlNode, inherited: string) => {
    const suiteName = suite.attrs.name ?? inherited
    // A timestamp without a zone is the build machine’s local time, which cannot be placed on a timeline.
    if (
      !startedAt &&
      suite.attrs.timestamp &&
      /(Z|[+-]\d\d:?\d\d)$/.test(suite.attrs.timestamp) &&
      !Number.isNaN(Date.parse(suite.attrs.timestamp))
    )
      startedAt = new Date(suite.attrs.timestamp).toISOString()
    for (const child of suite.children) {
      if (child.name === 'testsuite') visit(child, suiteName)
      if (child.name !== 'testcase') continue
      if (tests.length >= MAX_TESTS)
        throw new IngestionError(`The report has more than ${MAX_TESTS} test cases.`, 'too_large')

      const name = child.attrs.name
      if (!name) throw new IngestionError('A <testcase> has no name.')
      const out = child.children
        .filter((c) => c.name === 'system-out')
        .map((c) => c.text)
        .join('\n')
      const base = {
        suite: child.attrs.classname || suiteName || '',
        name,
        file: child.attrs.file ?? null,
        project: null,
        browser: null,
        parameters: null,
        durationMs: seconds(child.attrs.time),
        stdout: clip(out, MAX_STDOUT),
        attachments: attachmentsIn(out),
      }

      // Earlier tries recorded by the build tool come first, so retry numbers follow real order.
      let retry = 0
      for (const rerun of child.children.filter((c) => RERUN_FAILURE.includes(c.name))) {
        const failure = failureOf(rerun)
        tests.push({
          ...base,
          retry: retry++,
          status: failure.status,
          errorMessage: failure.message,
          errorStack: failure.stack,
          errorKind: errorKindOf(failure.status, failure.message, failure.kind),
          attachments: [],
        })
      }

      const skipped = child.children.find((c) => c.name === 'skipped')
      const failed = child.children.find((c) => c.name === 'failure' || c.name === 'error')
      if (failed) {
        const failure = failureOf(failed)
        tests.push({
          ...base,
          retry,
          status: failure.status,
          errorMessage: failure.message,
          errorStack: failure.stack,
          errorKind: errorKindOf(failure.status, failure.message, failure.kind),
        })
      } else if (skipped) {
        tests.push({
          ...base,
          retry,
          status: 'skipped',
          errorMessage: clip(skipped.attrs.message, MAX_MESSAGE),
          errorStack: null,
          errorKind: 'unknown',
        })
      } else {
        tests.push({
          ...base,
          retry,
          status: 'passed',
          errorMessage: null,
          errorStack: null,
          errorKind: 'unknown',
        })
      }
    }
  }

  if (root.name === 'testsuite') visit(root, '')
  else for (const suite of childrenNamed(root, 'testsuite')) visit(suite, '')
  // A <testsuites> may hold test cases only through nested suites; none at all is an empty report, not an error.
  return {
    framework: 'junit',
    format: 'junit',
    formatVersion: 'xunit',
    parserVersion: PARSER_VERSION,
    startedAt,
    tests,
    warnings: tests.length === 0 ? ['The report contains no test cases.'] : [],
  }
}
