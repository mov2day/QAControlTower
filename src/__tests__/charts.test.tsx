import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Donut, outcomeSlices, RunsChart, Trend } from '../components/charts'

afterEach(cleanup)

const day = (date: string, runs: number, passed = 0, failed = 0) => ({
  date,
  runs,
  passed,
  failed,
  waiting: 0,
})

describe('RunsChart', () => {
  it('summarises the series in text and gives each day a tooltip', () => {
    const { container } = render(
      <RunsChart daily={[day('2026-03-01', 1, 1), day('2026-03-02', 4, 3, 1), day('2026-03-03', 0)]} />,
    )
    expect(
      screen.getByRole('img', { name: /3 days: 5 in total, busiest on 2 Mar with 4/ }),
    ).toBeInTheDocument()
    expect([...container.querySelectorAll('title')].map((node) => node.textContent)).toContain(
      '2 Mar: 4 runs, 3 passed, 1 failed',
    )
  })
  it('says so instead of drawing an empty chart', () => {
    render(<RunsChart daily={[day('2026-03-01', 0), day('2026-03-02', 0)]} />)
    expect(screen.getByText('No runs in this window yet.')).toBeInTheDocument()
  })
})

describe('Donut and outcomes', () => {
  it('folds statuses into outcomes and lists the counts beside the ring', () => {
    const slices = outcomeSlices({
      passed: 5,
      awaiting_review: 2,
      paused: 1,
      failed: 1,
      running: 1,
      cancelled: 2,
    })
    expect(slices.map((slice) => [slice.label, slice.value])).toEqual([
      ['Passed', 5],
      ['Needs a person', 3],
      ['Failed or denied', 1],
      ['In progress', 1],
      ['Cancelled or other', 2],
    ])
    render(<Donut slices={slices} />)
    expect(screen.getByRole('img', { name: '12 runs by outcome' })).toBeInTheDocument()
    expect(screen.getByText('Needs a person').parentElement).toHaveTextContent('3')
  })
})

describe('Trend', () => {
  it('compares with the window before and judges direction by what is better', () => {
    const { container, rerender } = render(<Trend now={120} before={100} />)
    expect(container.querySelector('.trend.good')).toHaveTextContent('20% more')
    rerender(<Trend now={5} before={10} better="down" />)
    expect(container.querySelector('.trend.good')).toHaveTextContent('50% less')
    rerender(<Trend now={80} before={90} unit=" pts" />)
    expect(container.querySelector('.trend.bad')).toHaveTextContent('10 pts less')
  })
  it('stays silent without a baseline', () => {
    const { container, rerender } = render(<Trend now={3} before={undefined} />)
    expect(container).toBeEmptyDOMElement()
    rerender(<Trend now={3} before={0} />)
    expect(container.querySelector('.trend.flat')).toBeInTheDocument()
  })
})
