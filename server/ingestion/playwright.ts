import { z } from 'zod'
import type { TestStatus } from '../../src/types.js'
import { errorKindOf } from './classify.js'
import {
  IngestionError,
  MAX_MESSAGE,
  MAX_STACK,
  MAX_STDOUT,
  MAX_TESTS,
  PARSER_VERSION,
  clip,
  stripAnsi,
  type AttachmentRef,
  type NormalizedReport,
  type NormalizedTest,
} from './model.js'

/** Oldest Playwright whose JSON reporter shape this adapter has been checked against (see fixtures). */
export const PLAYWRIGHT_MIN_VERSION = [1, 40]

const attachment = z.object({
  name: z.string().max(300),
  contentType: z.string().max(100).optional(),
  path: z.string().max(1000).optional(),
  body: z.string().max(4_000_000).optional(),
})

const error = z.object({ message: z.string().optional(), stack: z.string().optional() }).passthrough()

const result = z
  .object({
    status: z.string(),
    duration: z.number().optional(),
    retry: z.number().int().min(0).default(0),
    error: error.optional(),
    errors: z.array(error).optional(),
    stdout: z.array(z.object({ text: z.string().optional() }).passthrough()).optional(),
    attachments: z.array(attachment).default([]),
  })
  .passthrough()

const testEntry = z
  .object({
    projectName: z.string().optional(),
    status: z.string().optional(),
    results: z.array(result),
  })
  .passthrough()

interface SuiteShape {
  title?: string
  file?: string
  specs?: { title: string; file?: string; tests: unknown[] }[]
  suites?: SuiteShape[]
}

const suite: z.ZodType<SuiteShape> = z.lazy(() =>
  z
    .object({
      title: z.string().optional(),
      file: z.string().optional(),
      specs: z
        .array(
          z
            .object({ title: z.string(), file: z.string().optional(), tests: z.array(z.unknown()) })
            .passthrough(),
        )
        .optional(),
      suites: z.array(suite).optional(),
    })
    .passthrough(),
)

const report = z
  .object({
    config: z.object({ version: z.string().optional() }).passthrough(),
    suites: z.array(suite),
    stats: z.object({ startTime: z.string().optional() }).passthrough().optional(),
  })
  .passthrough()

const STATUS: Record<string, TestStatus> = {
  passed: 'passed',
  failed: 'failed',
  timedOut: 'timedOut',
  skipped: 'skipped',
  interrupted: 'interrupted',
}

const versionAtLeast = (version: string | undefined) => {
  const match = /^(\d+)\.(\d+)/.exec(version ?? '')
  if (!match) return null
  const [major, minor] = [Number(match[1]), Number(match[2])]
  return (
    major > PLAYWRIGHT_MIN_VERSION[0] ||
    (major === PLAYWRIGHT_MIN_VERSION[0] && minor >= PLAYWRIGHT_MIN_VERSION[1])
  )
}

export function parsePlaywright(input: unknown): NormalizedReport {
  const parsed = report.safeParse(input)
  if (!parsed.success) {
    throw new IngestionError(
      `Unsupported Playwright report: expected the JSON reporter output with "config" and "suites" (${parsed.error.issues[0].path.join('.') || 'body'} ${parsed.error.issues[0].message}).`,
      'unsupported',
    )
  }
  const version = parsed.data.config.version
  const warnings: string[] = []
  const compatible = versionAtLeast(version)
  if (compatible === null)
    warnings.push('The report does not state its Playwright version; it was read with the current adapter.')
  else if (!compatible)
    warnings.push(
      `Playwright ${version} is older than the versions this adapter was checked against (${PLAYWRIGHT_MIN_VERSION.join('.')}+); fields may be missing.`,
    )

  const tests: NormalizedTest[] = []
  const walk = (node: SuiteShape, titles: string[]) => {
    // The first level is the file; deeper levels are describe blocks.
    const here = node.title ? [...titles, node.title] : titles
    for (const spec of node.specs ?? []) {
      const file = spec.file ?? node.file ?? null
      const path = here.filter((title) => title !== file)
      for (const raw of spec.tests) {
        const entry = testEntry.safeParse(raw)
        if (!entry.success)
          throw new IngestionError('A Playwright test entry has no "results" array.', 'unsupported')
        const project = entry.data.projectName ?? null
        for (const attempt of entry.data.results) {
          if (tests.length >= MAX_TESTS)
            throw new IngestionError(`The report has more than ${MAX_TESTS} test results.`, 'too_large')
          const status = STATUS[attempt.status] ?? 'errored'
          if (!(attempt.status in STATUS))
            warnings.push(`Unknown result status "${attempt.status}" was recorded as errored.`)
          const failure = attempt.error ?? attempt.errors?.[0]
          const message = clip(failure?.message, MAX_MESSAGE)
          const refs: AttachmentRef[] = attempt.attachments.map((item) => ({
            name: item.name,
            contentType: item.contentType ?? null,
            role: null,
            path: item.path,
            inlineBase64: item.body,
          }))
          tests.push({
            suite: path.join(' › '),
            name: spec.title,
            file,
            project,
            browser: project,
            parameters: null,
            retry: attempt.retry,
            status,
            durationMs: attempt.duration === undefined ? null : Math.round(attempt.duration),
            errorMessage: message,
            errorStack: clip(failure?.stack, MAX_STACK),
            errorKind: errorKindOf(status, message ? stripAnsi(message) : null),
            stdout: clip((attempt.stdout ?? []).map((line) => line.text ?? '').join(''), MAX_STDOUT),
            attachments: refs,
          })
        }
      }
    }
    for (const child of node.suites ?? []) walk(child, here)
  }
  for (const top of parsed.data.suites) walk(top, [])

  return {
    framework: 'playwright',
    format: 'playwright',
    formatVersion: version ?? 'unknown',
    parserVersion: PARSER_VERSION,
    startedAt:
      parsed.data.stats?.startTime && !Number.isNaN(Date.parse(parsed.data.stats.startTime))
        ? new Date(parsed.data.stats.startTime).toISOString()
        : null,
    warnings: [...new Set(warnings)],
    tests,
  }
}
