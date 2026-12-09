import { describe, expect, it } from 'vitest'
import type { CommandRecord } from '../src/types.js'
import { assessExecution } from './orchestrator.js'

const ran = (exit: number | null, command = 'npm test'): CommandRecord => ({ command, exit, output: '' })

describe('assessExecution', () => {
  it('passes when every command exited zero', () => {
    expect(assessExecution([ran(0), ran(0, 'npm run lint')], 0, 2, true)).toEqual({ kind: 'pass' })
  })

  it('requests a repair while budget remains, carrying only the failing commands', () => {
    const verdict = assessExecution([ran(0, 'npm run lint'), ran(1)], 1, 2, true)
    expect(verdict).toEqual({ kind: 'repair', failed: [ran(1)] })
  })

  it('escalates once the repair budget is spent', () => {
    const verdict = assessExecution([ran(1)], 2, 2, true)
    expect(verdict).toMatchObject({ kind: 'escalate', reason: 'repair_budget_exhausted' })
    if (verdict.kind === 'escalate') expect(verdict.detail).toContain('2 of 2')
  })

  it('escalates immediately when repairs are disabled', () => {
    expect(assessExecution([ran(1)], 0, 0, true)).toMatchObject({ kind: 'escalate' })
  })

  it('escalates rather than repairs when no Implement stage can fix it', () => {
    const verdict = assessExecution([ran(1)], 0, 2, false)
    expect(verdict).toMatchObject({ kind: 'escalate', reason: 'repair_budget_exhausted' })
  })

  it('lets a failing command through when the pipeline is there to report failures', () => {
    expect(assessExecution([ran(1)], 0, 2, false, 'report')).toEqual({ kind: 'pass' })
    expect(assessExecution([ran(1)], 0, 2, true, 'report')).toEqual({ kind: 'pass' })
    // No command at all is still no evidence.
    expect(assessExecution([], 0, 2, false, 'report')).toMatchObject({
      kind: 'escalate',
      reason: 'no_test_evidence',
    })
  })

  it('treats an unknown exit code as a failure', () => {
    expect(assessExecution([ran(null)], 0, 2, true)).toMatchObject({ kind: 'repair' })
  })

  it('escalates an evidence gap when no command ran', () => {
    expect(assessExecution([], 0, 2, true)).toMatchObject({
      kind: 'escalate',
      reason: 'no_test_evidence',
    })
  })
})
