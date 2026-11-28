import { describe, expect, it } from 'vitest'
import { STAGES } from '../src/types.js'
import { classifyTask, selectStages } from './stage-scope.js'

describe('classifyTask', () => {
  it.each([
    ['review the implementation and plan for next feature', 'plan'],
    ['Explain how the cart total is calculated', 'analysis'],
    ['Investigate why checkout fails on staging', 'analysis'],
    ['Audit the retry logic', 'analysis'],
    ['Propose a roadmap for reporting', 'plan'],
    ['Fix the discount total', 'change'],
    ['Add a Playwright test for removing a cart item', 'change'],
    ['make the cart test pass', 'change'],
    ['Review the code and fix the failing assertions', 'change'],
    ['Plan the migration but do not implement it', 'plan'],
    ['Look at the checkout flow, no code changes', 'analysis'],
    ['analysis only: summarise the test suite', 'analysis'],
    ['plan only', 'plan'],
    ["Fix the discount total, don't change the public API", 'change'],
  ])('%s -> %s', (task, intent) => {
    expect(classifyTask(task).intent).toBe(intent)
  })

  it('does not treat "implementation" as an instruction to implement', () => {
    expect(classifyTask('review the implementation').intent).toBe('analysis')
  })

  it('returns no intent when nothing decides it', () => {
    expect(classifyTask('the cart total thing').intent).toBeNull()
  })

  it('reports the words that decided it', () => {
    expect(classifyTask('Fix the discount total').matched).toEqual(['fix'])
  })
})

describe('selectStages', () => {
  it('gives an analysis request only Research', () => {
    const scope = selectStages('Explain the retry logic', STAGES)
    expect(scope.stages).toEqual(['research'])
    expect(scope.skipped).toEqual(['plan', 'implement', 'execute', 'verify'])
    expect(scope.source).toBe('auto')
  })

  it('gives a planning request Research and Plan', () => {
    expect(selectStages('plan the next feature', STAGES).stages).toEqual(['research', 'plan'])
  })

  it('gives a change every enabled stage', () => {
    expect(selectStages('Fix the discount total', STAGES).stages).toEqual(STAGES)
  })

  it('falls back to the whole pipeline when the request is ambiguous, and says so', () => {
    const scope = selectStages('the cart total thing', STAGES)
    expect(scope.stages).toEqual(STAGES)
    expect(scope.source).toBe('default')
  })

  it('lets the person who started the run override the classifier', () => {
    const scope = selectStages('Fix the discount total', STAGES, 'analysis')
    expect(scope.stages).toEqual(['research'])
    expect(scope.source).toBe('override')
  })

  it('never adds a stage the repository disabled', () => {
    expect(selectStages('Fix the discount total', ['research', 'implement']).stages).toEqual([
      'research',
      'implement',
    ])
  })

  it('blocks an analysis-only request when no read stage is enabled, rather than running write stages', () => {
    const scope = selectStages('Review only: explain the retry logic', ['implement', 'execute'])
    expect(scope.stages).toEqual([])
    expect(scope.blocked).toMatch(/analysis only.*research/)
    const forced = selectStages('Fix the discount total', ['implement', 'execute'], 'analysis')
    expect(forced.stages).toEqual([])
    expect(forced.blocked).toBeTruthy()
  })

  it('still runs every enabled stage when nothing in the request set a ceiling', () => {
    const scope = selectStages('the cart total thing', ['implement'])
    expect(scope.stages).toEqual(['implement'])
    expect(scope.blocked).toBeUndefined()
  })
})
