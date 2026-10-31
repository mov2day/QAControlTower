import type { Run, Stage, StageAttempt, TraceCoverage, TraceEvent } from '../types'

export const STAGE_LABEL: Record<Stage, string> = {
  research: 'Research',
  plan: 'Plan',
  implement: 'Implement',
  execute: 'Execute',
  verify: 'Verify',
}

export const CATEGORY_LABEL: Record<string, string> = {
  run: 'Run',
  stage: 'Stage',
  session: 'Session',
  delegation: 'Delegation',
  tool: 'Tool',
  policy: 'Policy',
  command: 'Command',
  review: 'Review',
  control: 'Control',
  evidence: 'Evidence',
  capture: 'Capture',
  usage: 'Usage',
}

export const STATUS_LABEL: Record<string, string> = {
  info: 'Info',
  started: 'Requested',
  completed: 'Completed',
  failed: 'Failed',
  denied: 'Denied',
  allowed: 'Allowed',
  interrupted: 'Interrupted',
  unknown: 'Unknown',
}

export type Tone = 'ok' | 'bad' | 'warn' | 'neutral'

/** A non-zero exit is an execution failure, a missing one is unknown: neither is called a pass. */
export function toneOf(event: Pick<TraceEvent, 'status' | 'exitCode' | 'category'>): Tone {
  if (event.status === 'failed' || event.status === 'denied') return 'bad'
  if (event.exitCode !== null && event.exitCode !== 0) return 'bad'
  if (event.status === 'interrupted' || event.status === 'unknown' || event.category === 'capture')
    return 'warn'
  if (event.status === 'completed' && event.exitCode === 0) return 'ok'
  return 'neutral'
}

export const needsAttention = (event: TraceEvent, incomplete: Set<string>) =>
  toneOf(event) === 'bad' ||
  toneOf(event) === 'warn' ||
  (event.callId !== null && incomplete.has(event.callId))

export const incompleteCallIds = (coverage: TraceCoverage | null): Set<string> =>
  new Set((coverage?.incompleteCalls ?? []).map((call) => call.callId))

export function exitText(event: Pick<TraceEvent, 'exitCode' | 'category'>): string | null {
  if (event.category !== 'command') return null
  return event.exitCode === null ? 'exit unknown' : `exit ${event.exitCode}`
}

export interface AttemptInfo {
  id: string
  stage: Stage
  ordinal: number
  cause: string
  current: boolean
  label: string
}

/** Every attempt of a run, oldest first, including the one still in `run.stages`. */
export function attemptsOf(run: Run, archived: StageAttempt[]): AttemptInfo[] {
  const infos: AttemptInfo[] = archived.map((attempt) => ({
    id: attempt.id,
    stage: attempt.stage.stage,
    ordinal: attempt.ordinal,
    cause: attempt.cause,
    current: false,
    label: `${STAGE_LABEL[attempt.stage.stage]} #${attempt.ordinal}`,
  }))
  for (const stage of run.stages) {
    if (!stage.attemptId) continue
    const previous = archived.filter((attempt) => attempt.stage.stage === stage.stage)
    const last = previous[previous.length - 1]
    const ordinal = (last?.ordinal ?? 0) + 1
    infos.push({
      id: stage.attemptId,
      stage: stage.stage,
      ordinal,
      cause: last?.supersededBy ?? 'initial',
      current: true,
      label: `${STAGE_LABEL[stage.stage]} #${ordinal}`,
    })
  }
  return infos
}

export interface EventGroup {
  key: string
  label: string
  subtitle: string | null
  events: TraceEvent[]
}

/** Groups the loaded events by attempt in the order each group first appeared; arrival order inside. */
export function groupByAttempt(events: TraceEvent[], attempts: AttemptInfo[]): EventGroup[] {
  const byId = new Map(attempts.map((attempt) => [attempt.id, attempt]))
  const groups = new Map<string, EventGroup>()
  for (const event of events) {
    const key = event.attemptId ?? '_run'
    let group = groups.get(key)
    if (!group) {
      const info = event.attemptId ? byId.get(event.attemptId) : undefined
      group = {
        key,
        label: info
          ? `${info.label}${info.current ? '' : ' (superseded)'}`
          : event.attemptId
            ? 'Unknown attempt'
            : 'Run level',
        subtitle: info ? (info.cause === 'initial' ? 'first attempt' : info.cause.replace(/_/g, ' ')) : null,
        events: [],
      }
      groups.set(key, group)
    }
    group.events.push(event)
  }
  return [...groups.values()]
}

/** Seconds between when a producer says something happened and when the Tower received it. */
export const receiptDelaySeconds = (event: TraceEvent) =>
  Math.round((Date.parse(event.receivedAt) - Date.parse(event.sourceTime)) / 1000)

/** Compact elapsed time for run durations and receipt delays. */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return 'not recorded'
  if (seconds < 120) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} h ${minutes % 60} min`
  return `${Math.floor(hours / 24)} d ${hours % 24} h`
}

export const shortHash = (hash: string | null) => (hash ? hash.slice(0, 12) : null)

export const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
