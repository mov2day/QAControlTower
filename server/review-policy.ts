import { isAbsolute, relative } from 'node:path'
import type { ReviewFlag, ReviewPolicy } from '../src/types.js'

export const DEFAULT_REVIEW_POLICY: ReviewPolicy = { assertionChanges: true, sensitivePaths: [] }

export interface ChangedFile {
  file: string
  status?: string
  patch: string
}

const TEST_FILE = /(^|\/)(tests?|__tests__|e2e|specs?)\/|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)test_[^/]+\.py$|_test\.(py|go)$/
const ASSERTION = /\b(expect|assert\w*|should)\b|\.(to\w+|not\.to\w+)\(|\bt\.(is|deepEqual|truthy|falsy|throws)\(/

/** Same glob semantics as the in-repo plugin: ** crosses separators, * does not. */
export function matchGlob(pattern: string, value: string): boolean {
  const source = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '\u0000SLASH\u0000')
    .replace(/\*\*/g, '\u0000ANY\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/\u0000SLASH\u0000/g, '(?:.*/)?')
    .replace(/\u0000ANY\u0000/g, '.*')
  return new RegExp(`^${source}$`).test(value)
}

export function toRepoPath(repositoryPath: string, file: string): string {
  const rel = isAbsolute(file) ? relative(repositoryPath, file) : file
  return rel.replace(/\\/g, '/')
}

/**
 * Flags changes a human must see. Adding new assertions is routine; removing or
 * rewriting an existing one changes what "passing" means, so only `-` lines count.
 */
export function classifyChanges(files: ChangedFile[], policy: ReviewPolicy): ReviewFlag[] {
  const flags: ReviewFlag[] = []
  for (const { file, patch } of files) {
    if (policy.assertionChanges && TEST_FILE.test(file)) {
      const removed = patch
        .split(/\r?\n/)
        .filter((line) => line.startsWith('-') && !line.startsWith('---'))
        .filter((line) => ASSERTION.test(line))
      if (removed.length > 0) {
        flags.push({
          kind: 'assertion_changed',
          file,
          detail: `${removed.length} existing assertion line(s) removed or rewritten, e.g. ${removed[0].slice(1).trim().slice(0, 120)}`,
        })
      }
    }
    const sensitive = policy.sensitivePaths.find((pattern) => matchGlob(pattern, file))
    if (sensitive) {
      flags.push({ kind: 'sensitive_path_changed', file, detail: `Matches sensitive path ${sensitive}.` })
    }
  }
  return flags
}
