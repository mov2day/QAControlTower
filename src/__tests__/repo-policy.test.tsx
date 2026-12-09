import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api'
import { BindingPage } from '../components/BindingPage'
import type { Tower } from '../hooks/useTower'
import { currentConfig } from '../lib/policy-diff'
import type { AgentConfig, Binding, GovernanceTemplate, PublishedConfig } from '../types'

afterEach(cleanup)

const rules = () => ({ default: 'deny' as const, allow: [], deny: [] })
const agent = (id: string, name: string): AgentConfig =>
  ({
    id,
    name,
    description: '',
    model: null,
    prompt: 'Do the work.',
    skills: [],
    authority: {
      read: rules(),
      edit: rules(),
      bash: rules(),
      webfetch: rules(),
      delegation: { enabled: false, allowedAgents: [] },
      externalDirectories: [],
    },
  }) as unknown as AgentConfig

const base = (overrides: Partial<Binding> = {}): Binding =>
  ({
    id: 'b1',
    repositoryName: 'shop',
    repositoryPath: '/r/shop',
    runtime: 'opencode',
    status: 'published',
    policyVersion: 4,
    defaultModel: 'p/work',
    agents: [agent('research', 'Research'), agent('reviewer', 'Reviewer')],
    pipeline: [{ stage: 'research', agentId: 'research', enabled: true, review: 'off', autoReview: true }],
    budgets: { maxRunMinutes: 30, maxRepairAttempts: 2 },
    reviewPolicy: { assertionChanges: true, sensitivePaths: [] },
    revokedSkills: [],
    instructionVersions: [],
    revocation: null,
    currentConfigHash: 'same',
    lastDeployment: {
      policyVersion: 4,
      deployedAt: '2026-11-01T10:00:00Z',
      verification: { ok: true, problems: [], agents: [], checkedAt: '', mode: 'static' },
      configHash: 'same',
      orgPolicyHash: '',
      skills: [],
    },
    ...overrides,
  }) as unknown as Binding

const tower = (overrides: Partial<Tower> = {}) =>
  ({
    busy: null,
    guard: vi.fn(async (_label: string, action: () => Promise<unknown>) => {
      await action()
    }),
    patchBinding: vi.fn(),
    refresh: vi.fn(async () => undefined),
    ...overrides,
  }) as unknown as Tower

function Where() {
  const location = useLocation()
  return <output data-testid="where">{location.pathname}</output>
}

const renderAt = (path: string, binding: Binding, t: Tower = tower()) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path="/bindings/:bindingId/*"
          element={<BindingPage binding={binding} runs={[]} role="admin" tower={t} />}
        />
      </Routes>
      <Where />
    </MemoryRouter>,
  )

let published: PublishedConfig

beforeEach(() => {
  published = structuredClone(currentConfig(base()))
  vi.spyOn(api, 'skills').mockResolvedValue([])
  vi.spyOn(api, 'models').mockResolvedValue([])
  vi.spyOn(api, 'policyStatus').mockResolvedValue({ state: 'missing' } as never)
  vi.spyOn(api, 'runtimes').mockResolvedValue({ platform: 'darwin', executors: [], runtimes: [] })
  vi.spyOn(api, 'patternCounts').mockResolvedValue({})
  vi.spyOn(api, 'publishedConfig').mockImplementation(async () => ({
    available: true,
    policyVersion: 4,
    config: published,
  }))
})

const edited = () =>
  base({
    currentConfigHash: 'changed',
    baseline: { denyRead: ['**/customer-data/**'], denyEdit: [], denyCommands: [] },
    budgets: { maxRunMinutes: 45, maxRepairAttempts: 2 },
  })

describe('repository page', () => {
  it('opens on activity, and shows no publish bar while what is enforced is what is saved', async () => {
    renderAt('/bindings/b1', base())
    expect(screen.getByRole('heading', { name: 'shop' })).toBeInTheDocument()
    expect(screen.getByText('Enforced v4')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Run a task' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Publishing' })).not.toBeInTheDocument()
  })

  it('lists the policy sections and opens the one in the address', () => {
    renderAt('/bindings/b1/policy/access', base())
    const nav = screen.getByRole('navigation', { name: 'Policy sections' })
    expect(
      within(nav)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual([
      'Summary',
      'Access for every agent',
      'Agents',
      'Pipeline and review',
      'Skills and tools',
      'Runtime',
      'Checks',
    ])
    expect(within(nav).getByRole('link', { name: 'Access for every agent' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    expect(
      screen.getByRole('heading', { name: 'Rules for every agent in this repository' }),
    ).toBeInTheDocument()
  })

  it('sends a link from before the split to the section that replaced the tab', () => {
    renderAt('/bindings/b1?tab=gates', base())
    expect(screen.getByTestId('where')).toHaveTextContent('/bindings/b1/policy/pipeline')
  })

  it('counts unpublished changes in the bar and beside the sections they belong to', async () => {
    renderAt('/bindings/b1/policy', edited())
    const bar = await screen.findByRole('region', { name: 'Publishing' })
    expect(await within(bar).findByText('2 unpublished changes')).toBeInTheDocument()
    expect(within(bar).getByText(/agents still run under v4/)).toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: 'Policy sections' })
    expect(within(nav).getByRole('link', { name: /Access for every agent/ })).toHaveTextContent(
      '1 unpublished',
    )
    expect(within(nav).getByRole('link', { name: /Pipeline and review/ })).toHaveTextContent('1 unpublished')
    expect(screen.getByText('Enforced v4, changes pending')).toBeInTheDocument()
  })

  it('reviews the named changes before publishing', async () => {
    const publish = vi.spyOn(api, 'publish').mockResolvedValue(base())
    renderAt('/bindings/b1/policy', edited())
    const bar = await screen.findByRole('region', { name: 'Publishing' })
    await within(bar).findByText('2 unpublished changes')
    await userEvent.click(within(bar).getByRole('button', { name: 'Review and publish' }))
    const dialog = screen.getByRole('dialog', { name: 'Publish to shop' })
    expect(within(dialog).getByText('What changes from v4')).toBeInTheDocument()
    expect(within(dialog).getByText('added **/customer-data/**')).toBeInTheDocument()
    expect(within(dialog).getByText('30 to 45')).toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Publish and enforce' }))
    expect(publish).toHaveBeenCalledWith('b1')
  })

  it('discards back to the enforced version only after confirming', async () => {
    const discard = vi.spyOn(api, 'discardDraft').mockResolvedValue(base())
    renderAt('/bindings/b1/policy', edited())
    const bar = await screen.findByRole('region', { name: 'Publishing' })
    await userEvent.click(await within(bar).findByRole('button', { name: 'Discard' }))
    const dialog = screen.getByRole('dialog', { name: 'Discard unpublished changes?' })
    expect(within(dialog).getByText(/goes back to policy v4/)).toBeInTheDocument()
    expect(discard).not.toHaveBeenCalled()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Discard changes' }))
    expect(discard).toHaveBeenCalledWith('b1')
  })

  it('offers no discard when the Tower kept no copy of the published configuration', async () => {
    vi.spyOn(api, 'publishedConfig').mockResolvedValue({ available: false })
    renderAt('/bindings/b1/policy', edited())
    const bar = await screen.findByRole('region', { name: 'Publishing' })
    expect(within(bar).getByText('Unpublished changes')).toBeInTheDocument()
    expect(within(bar).queryByRole('button', { name: 'Discard' })).not.toBeInTheDocument()
  })

  it('asks for a reason of eight characters before revoking', async () => {
    const revoke = vi.spyOn(api, 'revoke').mockResolvedValue(base())
    renderAt('/bindings/b1', base())
    await userEvent.click(screen.getByText('More'))
    await userEvent.click(screen.getByRole('button', { name: 'Revoke policy' }))
    const dialog = screen.getByRole('dialog', { name: 'Revoke policy for shop?' })
    const confirm = within(dialog).getByRole('button', { name: 'Revoke policy' })
    expect(confirm).toBeDisabled()
    await userEvent.type(within(dialog).getByLabelText('Reason'), 'leaked credentials')
    await userEvent.click(confirm)
    expect(revoke).toHaveBeenCalledWith('b1', 'leaked credentials')
  })
})

describe('guided setup', () => {
  const draft = () => base({ status: 'draft', policyVersion: 0, lastDeployment: null, defaultModel: null })
  const template: GovernanceTemplate = {
    id: 'playwright',
    name: 'Playwright tests',
    description: 'Writes only generated tests.',
    stack: 'playwright',
    stages: ['research', 'plan', 'implement', 'execute', 'verify'],
    fields: ['testPath', 'command', 'stagingHost'],
    defaults: { testPath: 'tests/generated/**', command: 'npm run test:e2e', stagingHost: '' },
  }

  beforeEach(() => {
    vi.spyOn(api, 'templates').mockResolvedValue([template])
  })

  it('asks only for the values the chosen profile uses', async () => {
    const triage: GovernanceTemplate = {
      id: 'failure-triage',
      name: 'Failure triage',
      description: 'Runs one command and classifies failures.',
      stack: null,
      stages: ['research', 'execute', 'verify'],
      fields: ['command', 'stagingHost'],
      defaults: { testPath: '', command: 'npm test', stagingHost: '' },
    }
    vi.spyOn(api, 'templates').mockResolvedValue([template, triage])
    renderAt('/bindings/b1/setup', draft())

    await userEvent.click(await screen.findByRole('radio', { name: /Failure triage/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }))

    expect(screen.getByLabelText('Allowed command')).toHaveValue('npm test')
    expect(screen.getByLabelText('Staging host')).toBeInTheDocument()
    expect(screen.queryByLabelText('Test folder')).not.toBeInTheDocument()
  })

  it('points a repository without a policy at setup', () => {
    renderAt('/bindings/b1', draft())
    expect(screen.getByRole('heading', { name: 'This repository has no policy yet' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Set up policy' })).toHaveAttribute('href', '/bindings/b1/setup')
  })

  it('walks profile, values and review, then publishes', async () => {
    const applied = draft()
    const apply = vi.spyOn(api, 'applyTemplate').mockResolvedValue(applied)
    const save = vi.spyOn(api, 'saveBinding').mockResolvedValue(applied)
    const publish = vi.spyOn(api, 'publish').mockResolvedValue(base())
    renderAt('/bindings/b1/setup', draft())

    expect(await screen.findByRole('radio', { name: /Playwright tests/ })).toBeChecked()
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }))

    expect(screen.getByLabelText('Test folder')).toHaveValue('tests/generated/**')
    await userEvent.click(screen.getByRole('button', { name: 'Continue to review' }))
    expect(screen.getByRole('alert')).toHaveTextContent(/Choose the model that reviews/)
    expect(apply).not.toHaveBeenCalled()

    await userEvent.type(screen.getByLabelText('Model that reviews their work'), 'p/review')
    await userEvent.click(screen.getByRole('button', { name: 'Continue to review' }))
    expect(apply).toHaveBeenCalledWith('b1', 'playwright', template.defaults)
    expect(save).toHaveBeenCalledWith(
      'b1',
      expect.objectContaining({
        defaultModel: null,
        agents: expect.arrayContaining([expect.objectContaining({ id: 'reviewer', model: 'p/review' })]),
      }),
    )

    await userEvent.click(await screen.findByRole('button', { name: 'Publish and enforce' }))
    expect(publish).toHaveBeenCalledWith('b1')
    expect(await screen.findByTestId('where')).toHaveTextContent('/bindings/b1')
  })

  it('shows what the server refused beside the fields, and stays on the step', async () => {
    vi.spyOn(api, 'applyTemplate').mockRejectedValue(
      new Error('The command must be a single plain command with no shell operators.'),
    )
    renderAt('/bindings/b1/setup', draft())
    await screen.findByRole('radio', { name: /Playwright tests/ })
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await userEvent.type(screen.getByLabelText('Model that reviews their work'), 'p/review')
    await userEvent.click(screen.getByRole('button', { name: 'Continue to review' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/single plain command/)
    expect(screen.getByLabelText('Allowed command')).toBeInTheDocument()
  })

  it('sends a published repository away from setup', () => {
    renderAt('/bindings/b1/setup', base())
    expect(screen.getByTestId('where')).toHaveTextContent('/bindings/b1/policy')
  })
})
