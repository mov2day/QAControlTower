import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api'
import { CodexTrustCard } from '../components/runtime/CodexTrustCard'
import { EffectiveConfiguration } from '../components/runtime/EffectiveConfiguration'
import { GuaranteesPanel } from '../components/runtime/GuaranteesPanel'
import { PublishDialog } from '../components/runtime/PublishDialog'
import type { Binding, GuaranteeView, RuntimeView, TraceEvent, VerificationReport } from '../types'

afterEach(cleanup)

const guarantee = (id: string, level: GuaranteeView['level'], note: string | null = null): GuaranteeView =>
  ({ id, title: `Guarantee ${id}`, level, note, evidence: null, capped: null }) as GuaranteeView

const view: RuntimeView = {
  id: 'claude-code',
  adapter: true,
  launch: null,
  version: { status: 'tested', action: 'none', message: null },
  guarantees: {
    tower: [guarantee('G3', 'verified', 'Refused and recorded live.'), guarantee('G6', 'configured')],
    manual: [guarantee('G3', 'configured'), guarantee('G6', 'not-available')],
  },
  limits: ['Claude Code checks its own deny rules before the Tower hook.'],
  readiness: [],
}

vi.spyOn(api, 'runtimes').mockResolvedValue({ platform: 'darwin', executors: [], runtimes: [view] })

describe('GuaranteesPanel', () => {
  it('calls only a verified guarantee enforced, keeps the evidence with the row, and states limits as sentences', () => {
    render(<GuaranteesPanel view={view} required={['G6']} />)
    const rows = screen.getAllByRole('row').slice(1)
    expect(within(rows[0]).getAllByText('Enforced')).toHaveLength(1)
    expect(within(rows[0]).getByText('Configured')).toBeInTheDocument()
    expect(within(rows[0]).getByText(/Refused and recorded live/)).toBeInTheDocument()
    expect(within(rows[1]).queryByText('Enforced')).not.toBeInTheDocument()
    expect(within(rows[1]).getByText('required')).toBeInTheDocument()
    expect(screen.getByText(/checks its own deny rules/)).toBeInTheDocument()
  })
})

describe('PublishDialog', () => {
  const binding = {
    id: 'b1',
    repositoryName: 'demo',
    repositoryPath: '/r/demo',
    runtime: 'claude-code',
    status: 'draft',
    policyVersion: 0,
    requiredGuarantees: ['G6'],
  } as unknown as Binding

  it('lists the files it writes or merges and says the Tower will refuse a guarantee it does not enforce', async () => {
    render(<PublishDialog binding={binding} onClose={() => undefined} onConfirm={() => undefined} />)
    const dialog = screen.getByRole('dialog', { name: 'Publish to demo' })
    expect(within(dialog).getByText('.claude/settings.json')).toBeInTheDocument()
    expect(within(dialog).getAllByText('merged').length).toBeGreaterThan(0)
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      /refuse this publish.*G6 Guarantee G6: configured/s,
    )
  })
})

describe('EffectiveConfiguration', () => {
  const report: VerificationReport = {
    ok: true,
    checkedAt: '2026-10-31T10:00:00Z',
    agents: [],
    problems: [],
    mode: 'static',
  }
  const event = (payload: Record<string, unknown> | null, id: string) =>
    ({
      eventId: id,
      category: 'session',
      status: 'started',
      sourceTime: '2026-10-31T10:00:00Z',
      parentSessionId: null,
      payload,
    }) as TraceEvent

  it('says a static check is not the runtime’s answer, and marks each session observed or not inspectable', async () => {
    vi.spyOn(api, 'unresolvedEvents').mockResolvedValue({
      events: [
        event(
          {
            kind: 'observation',
            agent: 'orchestrator',
            flags: [
              { id: 'REVIEWER-INDEPENDENCE-NOT-GUARANTEED', detail: 'Every subagent runs on one model.' },
            ],
          },
          'e1',
        ),
        event(null, 'e2'),
      ],
    })
    const binding = { id: 'b1', runtime: 'claude-code' } as unknown as Binding
    render(<EffectiveConfiguration binding={binding} report={report} />)
    expect(screen.getByText(/not Claude Code's answer/)).toBeInTheDocument()
    expect(await screen.findByText('observed')).toBeInTheDocument()
    expect(screen.getByText('reviewer independence not guaranteed')).toBeInTheDocument()
    expect(screen.getByText('not inspectable')).toBeInTheDocument()
  })
})

describe('CodexTrustCard', () => {
  const binding = {
    id: 'b1',
    repositoryPath: '/r/demo',
    runtime: 'codex',
    lastDeployment: null,
  } as unknown as Binding
  const context = (trust: 'trusted' | 'untrusted') => ({ launch: { trust } as never })

  it('says the Tower’s files are not enforced until the person trusts the project, shows how, and checks again', async () => {
    const launch = vi.spyOn(api, 'launch').mockResolvedValue(context('untrusted'))
    render(<CodexTrustCard binding={binding} />)
    expect(await screen.findByText('Not trusted')).toBeInTheDocument()
    expect(screen.getByText(/project is not trusted in the Tower’s Codex home/)).toBeInTheDocument()
    expect(screen.getByText(/check trust there separately/)).toBeInTheDocument()
    expect(screen.getByText(/\[projects\."\/r\/demo"\]/)).toBeInTheDocument()
    expect(screen.getByText(/does not change your Codex configuration/)).toBeInTheDocument()

    launch.mockResolvedValue(context('trusted'))
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }))
    expect(await screen.findByText('Trusted in Tower home')).toBeInTheDocument()
    expect(
      screen.getByText(/does not establish the trust or settings of your personal sessions/),
    ).toBeInTheDocument()
    expect(launch).toHaveBeenCalledTimes(2)
  })
})
