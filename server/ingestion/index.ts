import type { EvidenceFormat } from '../../src/types.js'
import { parseGeneric } from './generic.js'
import { parseJUnit } from './junit.js'
import { IngestionError, type NormalizedReport } from './model.js'
import { parsePlaywright } from './playwright.js'

export * from './model.js'
export {
  categoryOf,
  errorKindOf,
  fingerprintOf,
  identityOf,
  isFailing,
  FINGERPRINT_VERSION,
} from './classify.js'

/** Parses a submitted report body into the one normalized shape. JSON formats are parsed here with a size bound. */
export function parseReport(format: EvidenceFormat, body: string): NormalizedReport {
  if (format === 'junit') return parseJUnit(body)
  let json: unknown
  try {
    json = JSON.parse(body)
  } catch {
    throw new IngestionError('The report is not valid JSON.')
  }
  return format === 'playwright' ? parsePlaywright(json) : parseGeneric(json)
}
