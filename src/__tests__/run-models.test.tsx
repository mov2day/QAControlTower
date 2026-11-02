import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { RunModels } from '../components/inspector/RunModels'
import type { StageRun } from '../types'

afterEach(cleanup)

const stage = (changes: Partial<StageRun> = {}): StageRun => ({
  stage: 'research',
  agentId: 'research',
  status: 'passed',
  sessionId: 's',
  startedAt: '2026-01-01',
  endedAt: null,
  output: '',
  diff: '',
  denials: [],
  commands: [],
  flags: [],
  review: null,
  error: null,
  ...changes,
})

describe('run model summary', () => {
  it('separates requested and reported stage and review models and flags differences', async () => {
    render(
      <RunModels
        stages={[
          stage({
            requestedModel: 'a/requested',
            observedModel: 'a/actual',
            autoReviews: [
              {
                round: 1,
                at: '',
                model: 'b/requested',
                observedModels: ['b/requested'],
                verdict: 'pass',
                findings: [],
                feedback: '',
                checks: [],
                sessionId: 'r',
              },
            ],
          }),
        ]}
      />,
    )
    await userEvent.click(screen.getByText(/Stage and review models/))
    const list = screen.getByRole('list')
    expect(within(list).getByText('a/actual')).toBeInTheDocument()
    expect(within(list).getByText('a/requested')).toBeInTheDocument()
    expect(within(list).getAllByText('b/requested')).toHaveLength(2)
    expect(screen.getByText(/1 differ from request/)).toBeInTheDocument()
  })

  it('shows unreported models as unknown and omits skipped reviews', async () => {
    render(
      <RunModels
        stages={[
          stage({
            autoReviews: [
              {
                round: 1,
                at: '',
                model: null,
                skipped: true,
                verdict: 'pass',
                findings: [],
                feedback: '',
                checks: [],
                sessionId: null,
              },
            ],
          }),
        ]}
      />,
    )
    await userEvent.click(screen.getByText(/Stage and review models/))
    expect(screen.getByText('not reported')).toBeInTheDocument()
    expect(screen.queryByText('Research review 1')).not.toBeInTheDocument()
  })
})
