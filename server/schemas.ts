import { z } from 'zod'
import { GUARANTEE_IDS, NOTIFY_EVENTS, RUNTIME_IDS, STAGES } from '../src/types.js'
import { ROLES } from './security.js'

const pattern = z.string().min(1).max(500)
const patterns = z.array(pattern).max(200)

const patternPolicy = z.object({ default: z.enum(['allow', 'deny']), allow: patterns, deny: patterns })

export const authority = z.object({
  read: patternPolicy,
  edit: patternPolicy,
  bash: patternPolicy,
  webfetch: patternPolicy,
  delegation: z.object({
    enabled: z.boolean(),
    allowedAgents: z.array(z.string().max(100)).max(50),
    maxDepth: z.number().int().min(0).max(5),
  }),
  externalDirectories: patterns,
})

/** Skill ids reach the filesystem on unmount, so only OpenCode's own name shape is accepted. */
export const SKILL_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/

const agent = z.object({
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/),
  name: z.string().min(1).max(200),
  description: z.string().max(2000),
  stage: z.enum(STAGES).nullable(),
  role: z.enum(['stage', 'reviewer', 'web-reader', 'mcp-reader', 'orchestrator', 'setup']).optional(),
  mode: z.enum(['primary', 'subagent', 'all']),
  model: z.string().max(200).nullable(),
  prompt: z.string().max(50_000),
  builtIn: z.boolean(),
  skills: z.array(z.string().regex(SKILL_ID).max(100)).max(100),
  authority,
})

const stageGate = z.object({
  stage: z.enum(STAGES),
  agentId: z.string().min(1).max(100),
  enabled: z.boolean(),
  review: z.enum(['blocking', 'off']),
  autoReview: z.boolean().optional(),
})

const budgets = z.object({
  maxRunMinutes: z.number().int().min(1).max(240),
  maxRepairAttempts: z.number().int().min(0).max(10),
  maxReviewRounds: z.number().int().min(0).max(10).optional(),
  reviewRoundsByStage: z.partialRecord(z.enum(STAGES), z.number().int().min(0).max(10)).optional(),
  onRoundsExhausted: z.enum(['accept', 'ask']).optional(),
  maxRunTokens: z.number().int().min(1000).max(1_000_000_000).optional(),
  maxContextChars: z.number().int().min(2000).max(400_000).optional(),
  skipReviewWhenClean: z
    .array(z.enum(['research', 'plan']))
    .max(2)
    .optional(),
  onTestFailure: z.enum(['repair', 'report']).optional(),
})

/** `provider/model` for OpenCode, a plain model id for Claude Code and Codex; each runtime checks its own ids. */
const model = z
  .string()
  .max(200)
  .regex(
    /^[^\s/]+(\/\S+)?$/,
    'Models are written provider/model, or as a model id such as claude-sonnet-5-5.',
  )
  .nullable()

/** A repository-relative folder: no absolute path, no `..`, no globs, and never a control or git folder. */
const outputFolder = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine(
    (value) =>
      !value.startsWith('/') &&
      !/^[A-Za-z]:/.test(value) &&
      !value.split(/[\\/]/).some((part) => part === '..' || part === '') &&
      !/[*?[\]{}]/.test(value) &&
      !/^\.(git|claude|codex|opencode|agents)(\/|$)/.test(value),
    'Use a plain folder inside the repository, such as test-results.',
  )

export const bindingPatch = z.object({
  runtime: z.enum(RUNTIME_IDS).optional(),
  requiredGuarantees: z.array(z.enum(GUARANTEE_IDS)).max(GUARANTEE_IDS.length).optional(),
  agents: z.array(agent).max(100).optional(),
  pipeline: z.array(stageGate).max(STAGES.length).optional(),
  budgets: budgets.optional(),
  defaultModel: model.optional(),
  governance: z.object({ requireInstructionApproval: z.boolean() }).optional(),
  commandOutputFolders: z.array(outputFolder).max(20).optional(),
  baseline: z.object({ denyRead: patterns, denyEdit: patterns, denyCommands: patterns }).optional(),
  offline: z
    .object({
      mode: z.enum(['fail-closed', 'grace']),
      ttlMinutes: z
        .number()
        .int()
        .min(5)
        .max(30 * 24 * 60),
      graceMinutes: z
        .number()
        .int()
        .min(0)
        .max(24 * 60),
    })
    .optional(),
})

export const replicateBody = z.object({
  /** Runtimes to give this workflow to; omit for every other runtime. */
  runtimes: z.array(z.enum(RUNTIME_IDS)).max(RUNTIME_IDS.length).optional(),
  /** Also overwrite the shared workflow of a sibling that already exists. */
  sync: z.boolean().optional(),
})

export const createBindingBody = z.object({
  repositoryPath: z.string().min(1).max(1000),
  repositoryName: z.string().min(1).max(200),
  runtime: z.enum(RUNTIME_IDS).optional(),
})

export const startRunBody = z.object({
  bindingId: z.string().min(1).max(100),
  task: z.string().trim().min(8, 'Describe the task in 8+ characters.').max(20_000),
  /** Overrides the automatic choice of stages; omit to let the request decide. */
  scope: z.enum(['analysis', 'plan', 'change']).optional(),
  /** When the repository is busy, wait for it instead of being refused. */
  queue: z.boolean().optional(),
})

const triggerSchedule = z.object({
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time must be HH:MM (24-hour).'),
  days: z.array(z.number().int().min(0).max(6)).max(7).default([]),
})

const triggerTask = z.string().trim().min(8, 'Describe the task in 8+ characters.').max(20_000)

export const createTriggerBody = z
  .object({
    bindingId: z.string().min(1).max(100),
    name: z.string().trim().min(1).max(100),
    kind: z.enum(['schedule', 'webhook']),
    task: triggerTask,
    scope: z.enum(['analysis', 'plan', 'change']).optional(),
    schedule: triggerSchedule.optional(),
  })
  .refine((body) => body.kind !== 'schedule' || body.schedule !== undefined, 'A schedule needs a time.')

export const updateTriggerBody = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  task: triggerTask.optional(),
  scope: z.enum(['analysis', 'plan', 'change']).nullable().optional(),
  enabled: z.boolean().optional(),
  schedule: triggerSchedule.optional(),
})

export const fireTriggerBody = z.object({
  params: z.record(z.string().max(40), z.string().max(120)).optional(),
})

const requestId = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{7,99}$/, 'Request ids are 8-100 plain characters.')

/** Fields every operator intervention may carry: its identity for retries, and the revision it was based on. */
const controlBasics = {
  requestId: requestId.optional(),
  expectedRevision: z.number().int().min(0).optional(),
}

export const reviewBody = z.object({
  stage: z.enum(STAGES),
  decision: z.enum(['approved', 'rejected']),
  /** The reason is mandatory: it becomes part of the permanent record. */
  note: z
    .string('A reason for the decision is required.')
    .trim()
    .min(3, 'A reason for the decision is required.')
    .max(5000),
  attemptId: z.string().max(100).optional(),
  ...controlBasics,
})

export const controlBody = z.object({
  reason: z
    .string('A reason of 8+ characters is required.')
    .trim()
    .min(8, 'A reason of 8+ characters is required.')
    .max(2000),
  ...controlBasics,
})

export const stopBody = z.object({
  reason: z.string().trim().min(3).max(2000).default('Stopped by an operator.'),
  ...controlBasics,
})

export const reasonBody = z.object({
  reason: z.string().trim().min(8, 'A reason of 8+ characters is required.').max(2000),
})

export const revokeBody = reasonBody.extend({
  confirmation: z.literal('REVOKE', 'Confirmation must be the word REVOKE.'),
})

export const createTokenBody = z.object({
  name: z.string().trim().min(1).max(100),
  role: z.enum(ROLES),
  /** Omitted: the token does not expire. */
  expiresInDays: z.number().int().min(1).max(3650).optional(),
})

/** Parses a request body, turning the first schema issue into a plain message. */
export function parseBody<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (result.success) return result.data
  const issue = result.error.issues[0]
  const path = issue.path.length ? `${issue.path.join('.')}: ` : ''
  throw new BadRequest(`${path}${issue.message}`)
}

export class BadRequest extends Error {}

/** The thing a request names does not exist; answered with 404. */
export class NotFound extends Error {}

export const emergencyDenyBody = reasonBody.extend({
  confirmation: z.literal('DENY ALL', 'Confirmation must be the words DENY ALL.'),
})

const orgPattern = z.string().trim().min(1).max(300)
const orgPatterns = z.array(orgPattern).max(100)

export const orgPolicyBody = z.object({
  denyRead: orgPatterns,
  denyEdit: orgPatterns,
  denyCommands: orgPatterns,
  allowedHosts: z
    .array(
      z
        .string()
        .trim()
        .toLowerCase()
        .regex(
          /^(\*\.)?[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d+)?$/,
          'Hosts look like docs.example.com or *.example.com.',
        ),
    )
    .max(100),
})

export const applyTemplateBody = z.object({
  template: z.string().min(1).max(100),
  params: z
    .object({
      testPath: z.string().max(200),
      command: z.string().max(200),
      stagingHost: z.string().max(200),
    })
    .partial()
    .default({}),
})

export const connectorToolsBody = z.object({
  repositoryPath: z.string().max(500),
  server: z.string().regex(/^claude_ai_[A-Za-z0-9_]{1,100}$/),
})

export const importSkillBody = z.object({
  id: z.string().regex(SKILL_ID).max(100),
  repositoryPath: z.string().max(500).nullable().optional(),
  as: z.string().regex(SKILL_ID).max(100).optional(),
})

export const probeBody = z.object({
  agentId: z.string().min(1).max(100),
  tool: z.string().regex(/^[A-Za-z0-9_.:-]{1,100}$/),
  target: z.string().max(2000).default(''),
})

export const webhookBody = z.object({
  url: z.string().trim().max(2000),
  format: z.enum(['json', 'slack']).default('json'),
  events: z.array(z.enum(NOTIFY_EVENTS)).max(NOTIFY_EVENTS.length).default([]),
  secret: z.string().min(8).max(200).optional(),
})

export const rolloutBody = z.object({ bindingIds: z.array(z.string().max(100)).max(500).optional() })

export const rulesCheckBody = z.object({
  agentId: z.string().min(1).max(100),
  /** Candidate rules from the editor; falls back to what is saved. */
  authority: authority.optional(),
})

export const patternCountsBody = z.object({
  patterns: z.array(z.string().max(500)).max(200),
})

const manifestEntry = z.object({
  path: z.string().min(1).max(1000),
  sha256: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/)
    .optional(),
  artifactId: z.string().max(100).optional(),
  localPath: z.string().max(1000).optional(),
})

/** A report submission: the report itself plus the manifest that ties its attachment paths to stored bytes. */
export const ingestBody = z.object({
  format: z.enum(['generic', 'junit', 'playwright']),
  attemptId: z.string().max(100).optional(),
  /** An object for the JSON formats, the XML text for JUnit. */
  report: z.union([z.string().max(25_000_000), z.record(z.string(), z.unknown())]),
  manifest: z.array(manifestEntry).max(5000).default([]),
  idempotencyKey: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{7,99}$/)
    .optional(),
})

export const credentialBody = z.object({
  label: z.string().trim().min(2).max(60),
  attemptId: z.string().max(100).optional(),
  ttlMinutes: z.number().int().min(1).max(1440).default(60),
  reason: z.string().trim().min(8).max(2000),
})

export const retentionBody = z.object({
  artifactDays: z.number().int().min(1).max(3650).nullable(),
  traceDays: z.number().int().min(1).max(3650).nullable(),
  reason: z.string('A reason is required.').trim().min(8, 'A reason of 8+ characters is required.').max(2000),
})
