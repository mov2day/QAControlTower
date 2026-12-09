import { z } from 'zod'
import { TEST_STATUSES } from '../../src/types.js'
import { errorKindOf } from './classify.js'
import {
  IngestionError,
  MAX_MESSAGE,
  MAX_STACK,
  MAX_STDOUT,
  MAX_TESTS,
  PARSER_VERSION,
  clip,
  type NormalizedReport,
} from './model.js'

const attachment = z.object({
  name: z.string().min(1).max(200),
  contentType: z.string().max(100).optional(),
  role: z.string().max(50).optional(),
  sha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  artifactId: z.string().max(100).optional(),
  path: z.string().max(500).optional(),
})

const test = z.object({
  suite: z.string().max(500).default(''),
  name: z.string().min(1).max(1000),
  file: z.string().max(500).optional(),
  project: z.string().max(100).optional(),
  browser: z.string().max(50).optional(),
  parameters: z.record(z.string().max(100), z.string().max(500)).optional(),
  retry: z.number().int().min(0).max(100).default(0),
  status: z.enum(TEST_STATUSES),
  durationMs: z.number().min(0).max(86_400_000).optional(),
  error: z
    .object({
      message: z.string().max(100_000),
      stack: z.string().max(200_000).optional(),
      kind: z.enum(['assertion', 'error']).optional(),
    })
    .optional(),
  stdout: z.string().max(200_000).optional(),
  attachments: z.array(attachment).max(100).default([]),
})

/** The versioned format an agent or any runner can produce without a framework-specific adapter. */
export const genericReport = z.object({
  schema: z.literal(1),
  framework: z.string().min(1).max(100),
  startedAt: z.string().datetime({ offset: true }).optional(),
  tests: z.array(test).max(MAX_TESTS),
})

export function parseGeneric(input: unknown): NormalizedReport {
  const parsed = genericReport.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new IngestionError(`Invalid generic report: ${issue.path.join('.') || 'body'} ${issue.message}`)
  }
  const report = parsed.data
  return {
    framework: report.framework,
    format: 'generic',
    formatVersion: '1',
    parserVersion: PARSER_VERSION,
    startedAt: report.startedAt ?? null,
    warnings: [],
    tests: report.tests.map((entry) => {
      const message = clip(entry.error?.message, MAX_MESSAGE)
      return {
        suite: entry.suite,
        name: entry.name,
        file: entry.file ?? null,
        project: entry.project ?? null,
        browser: entry.browser ?? null,
        parameters: entry.parameters ?? null,
        retry: entry.retry,
        status: entry.status,
        durationMs: entry.durationMs ?? null,
        errorMessage: message,
        errorStack: clip(entry.error?.stack, MAX_STACK),
        errorKind: errorKindOf(entry.status, message, entry.error?.kind),
        stdout: clip(entry.stdout, MAX_STDOUT),
        attachments: entry.attachments.map((item) => ({
          name: item.name,
          contentType: item.contentType ?? null,
          role: item.role ?? null,
          sha256: item.sha256,
          artifactId: item.artifactId,
          path: item.path,
        })),
      }
    }),
  }
}
