import { describe, expect, it } from 'vitest'
import type { Run, StageRun } from '../src/types.js'
import { runSummary } from './run-logic.js'

const stage = (overrides: Partial<StageRun>): StageRun => ({
  stage: 'implement',
  agentId: 'implementer',
  status: 'passed',
  sessionId: 'ses_1',
  startedAt: null,
  endedAt: null,
  output: '',
  diff: '',
  denials: [],
  commands: [],
  flags: [],
  review: null,
  error: null,
  ...overrides,
})

describe('runSummary', () => {
  it('leaves stage output and diff out of the polled state and keeps their sizes', () => {
    const current = stage({ output: 'done', diff: '+ a line' })
    const empty = stage({ stage: 'verify' })
    const run = {
      id: 'run_1',
      task: 'Add a test',
      stages: [current, empty],
      attempts: [{ id: 'att_1', stage: stage({ output: 'first try' }), ordinal: 1 }],
    } as unknown as Run

    const summary = runSummary(run)
    expect(summary.stages[0]).toMatchObject({ output: '', diff: '', omitted: { output: 4, diff: 8 } })
    expect(summary.stages[0].commands).toBe(current.commands)
    // Nothing was left out of a stage with no output, so there is nothing to offer to load.
    expect(summary.stages[1]).toBe(empty)
    expect(summary.attempts?.[0].stage).toMatchObject({ output: '', omitted: { output: 9, diff: 0 } })
    expect(summary.task).toBe('Add a test')

    // The stored run is untouched.
    expect(run.stages[0].output).toBe('done')
    expect(run.attempts?.[0].stage.output).toBe('first try')
  })

  it('copes with a run recorded before attempts were kept', () => {
    const run = { id: 'run_old', stages: [stage({ output: 'x' })] } as unknown as Run
    expect(runSummary(run)).not.toHaveProperty('attempts')
  })
})
