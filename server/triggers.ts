import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import type { QueuedRun, RunTrigger, TriggerSchedule } from '../src/types.js'
import { BadRequest } from './schemas.js'

/** How many runs may wait for one repository; beyond this a trigger is refused rather than piling up. */
export const QUEUE_LIMIT_PER_BINDING = 20

/** A schedule missed by more than this (the Tower was off) is skipped, not run late. */
export const MISSED_SCHEDULE_GRACE_MS = 60 * 60_000

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

/** A fresh webhook token and the hash that is stored; the token itself is shown once. */
export function newTriggerToken(): { token: string; tokenHash: string } {
  const token = `ctt_${randomBytes(32).toString('base64url')}`
  return { token, tokenHash: sha256(token) }
}

export function tokenMatches(trigger: RunTrigger, token: string): boolean {
  if (!trigger.tokenHash) return false
  const given = Buffer.from(sha256(token))
  const stored = Buffer.from(trigger.tokenHash)
  return given.length === stored.length && timingSafeEqual(given, stored)
}

export const newTriggerId = () => `trg_${randomUUID().slice(0, 10)}`
export const newQueueId = () => `que_${randomUUID().slice(0, 10)}`

/** A trigger as the UI may see it: the token hash stays on the server. */
export const publicTrigger = ({ tokenHash, ...rest }: RunTrigger): RunTrigger & { hasToken: boolean } => ({
  ...rest,
  hasToken: Boolean(tokenHash),
})

/**
 * The next time a schedule is due strictly after `after`, in the Tower's local time zone.
 * `days` are weekdays (0 = Sunday); an empty list means every day.
 */
export function nextOccurrence(schedule: TriggerSchedule, after: Date): Date {
  const [hours, minutes] = schedule.time.split(':').map(Number)
  for (let offset = 0; offset <= 7; offset++) {
    const candidate = new Date(after)
    candidate.setDate(candidate.getDate() + offset)
    candidate.setHours(hours, minutes, 0, 0)
    if (candidate.getTime() <= after.getTime()) continue
    if (schedule.days.length === 0 || schedule.days.includes(candidate.getDay())) return candidate
  }
  // Unreachable for a valid schedule: some weekday always falls within eight days.
  throw new Error('Schedule has no next occurrence.')
}

const PLACEHOLDER = /\{\{\s*([A-Za-z][A-Za-z0-9_]{0,39})\s*\}\}/g

/**
 * Values a caller may put into a task. No spaces or line breaks: a value can name a branch, a pull
 * request or a path, but it cannot carry instructions of its own.
 */
export const PARAM_VALUE = /^[A-Za-z0-9._/#@:+-]{1,120}$/

export const placeholdersOf = (task: string): string[] => [
  ...new Set([...task.matchAll(PLACEHOLDER)].map((match) => match[1])),
]

/** Fills `{{name}}` placeholders in a trigger's task from the caller's parameters. */
export function renderTask(task: string, params: Record<string, string> = {}): string {
  const wanted = placeholdersOf(task)
  const extra = Object.keys(params).filter((name) => !wanted.includes(name))
  if (extra.length > 0) throw new BadRequest(`This trigger takes no parameter named ${extra.join(', ')}.`)
  const missing = wanted.filter((name) => params[name] === undefined)
  if (missing.length > 0) throw new BadRequest(`Missing parameter: ${missing.join(', ')}.`)
  for (const name of wanted) {
    if (!PARAM_VALUE.test(params[name])) {
      throw new BadRequest(
        `Parameter ${name} may only use letters, digits and . _ / # @ : + - (up to 120 characters).`,
      )
    }
  }
  return task.replace(PLACEHOLDER, (_, name: string) => params[name])
}

/** Whether a schedule is due, overdue beyond the grace period, or not yet. */
export function scheduleState(trigger: RunTrigger, now: Date): 'due' | 'missed' | 'waiting' {
  if (!trigger.enabled || trigger.kind !== 'schedule' || !trigger.nextRunAt) return 'waiting'
  const due = Date.parse(trigger.nextRunAt)
  if (due > now.getTime()) return 'waiting'
  return now.getTime() - due > MISSED_SCHEDULE_GRACE_MS ? 'missed' : 'due'
}

/** The first waiting run of each repository, oldest first: the ones worth trying to start. */
export function headsOfQueue(queue: QueuedRun[]): QueuedRun[] {
  const seen = new Set<string>()
  return queue.filter((entry) => !seen.has(entry.bindingId) && Boolean(seen.add(entry.bindingId)))
}
