import { z } from 'zod'
import { TRACE_CATEGORIES, TRACE_STATUSES } from '../src/types.js'
import { canonicalJson, sha256 } from './hash.js'

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/, 'Identifiers are plain tokens.')
const text = (max: number) => z.string().max(max)

/** One event as a producer (the plugin, or an owner-authorised import) submits it. */
export const traceEventInput = z.object({
  schema: z.literal(1),
  eventId: id,
  producerSeq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  sourceTime: z.string().datetime({ offset: true }),
  sessionId: id.optional(),
  parentSessionId: id.optional(),
  callId: id.optional(),
  parentEventId: id.optional(),
  category: z.enum(TRACE_CATEGORIES),
  status: z.enum(TRACE_STATUSES),
  tool: text(100).optional(),
  target: text(2000).optional(),
  agentId: id.optional(),
  ruleId: text(100).optional(),
  policyHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  exitCode: z.number().int().nullable().optional(),
  summary: text(500),
  payload: z.record(z.string(), z.unknown()).optional(),
})
export type TraceEventInput = z.infer<typeof traceEventInput>

export const MAX_BATCH_EVENTS = 200
export const MAX_PAYLOAD_BYTES = 16_384

export const traceBatch = z.object({
  schema: z.literal(1),
  producerId: id,
  /** Sequence of the first event not yet acknowledged, so the Tower can spot gaps. */
  lostRanges: z
    .array(z.object({ from: z.number().int().min(0), to: z.number().int().min(0), reason: text(200) }))
    .max(50)
    .optional(),
  events: z.array(traceEventInput).min(1).max(MAX_BATCH_EVENTS),
})
export type TraceBatch = z.infer<typeof traceBatch>

/** Content hash used for idempotency: same ID + same hash is a retry, same ID + different hash is a conflict. */
export const traceContentHash = (event: TraceEventInput): string => sha256(canonicalJson(event))
