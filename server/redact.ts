// @ts-expect-error — plain JS asset deployed verbatim into governed repositories.
import { REDACTION_POLICY, redactLine, redactValue } from './assets/control-tower/core.js'

export const REDACTION_POLICY_VERSION = REDACTION_POLICY as number

export interface Redacted<T> {
  value: T
  markers: number
}

export const redactString = (text: string): Redacted<string> => {
  const out = redactLine(text) as { text: string; markers: number }
  return { value: out.text, markers: out.markers }
}

export const redactPayload = (payload: unknown): Redacted<Record<string, unknown>> => {
  const out = redactValue(payload) as { value: Record<string, unknown>; markers: number }
  return out
}
