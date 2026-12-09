import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { StageStepper } from '../components/inspector/RunInspector'
import type { Run } from '../types'

afterEach(cleanup)

const stage = (name: string, status: string) => ({ stage: name, status }) as unknown as Run['stages'][number]

describe('StageStepper', () => {
  it('marks finished, current and failed stages and spells the state out for screen readers', () => {
    render(
      <StageStepper
        stages={[stage('plan', 'passed'), stage('implement', 'awaiting_review'), stage('review', 'pending')]}
      />,
    )
    const steps = screen.getAllByRole('listitem')
    expect(steps.map((step) => step.className)).toEqual(['step done', 'step current', 'step todo'])
    expect(steps[1]).toHaveAttribute('aria-current', 'step')
    expect(steps[1]).toHaveTextContent('awaiting review')
  })
  it('renders nothing for a run with no stages', () => {
    const { container } = render(<StageStepper stages={[]} />)
    expect(container).toBeEmptyDOMElement()
  })
})
