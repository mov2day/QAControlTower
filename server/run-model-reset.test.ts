import { describe, expect, it } from 'vitest'
import type { StageRun } from '../src/types.js'
import { freshStage } from './run-logic.js'

describe('stage model evidence across attempts', () => {
  it('clears the previous model observation without altering the archived attempt', () => {
    const previous = {
      stage: 'research',
      agentId: 'research',
      status: 'passed',
      sessionId: 'old',
      attemptId: 'att_old',
      startedAt: '2026-01-01',
      endedAt: '2026-01-01',
      requestedModel: 'provider/requested',
      observedModel: 'provider/observed',
      output: '',
      diff: '',
      denials: [],
      commands: [],
      flags: [],
      review: null,
      error: null,
    } satisfies StageRun
    const next = freshStage(previous)
    expect(next).toMatchObject({ status: 'pending', requestedModel: null, observedModel: null })
    expect(previous).toMatchObject({
      requestedModel: 'provider/requested',
      observedModel: 'provider/observed',
    })
  })
})
