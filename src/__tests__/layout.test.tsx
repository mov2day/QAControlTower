import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api'
import { RepositoryList } from '../components/RepositoryList'
import { StatusStrip } from '../components/StatusStrip'
import type { Tower } from '../hooks/useTower'
import type { Binding, GuaranteeView, Repository, RuntimeView } from '../types'

afterEach(cleanup)

describe('StatusStrip', () => {
  const lamps = [
    { id: 'enforcement', state: 'ok', label: 'Published as v2' },
    { id: 'skills', state: 'attention', label: 'Skill changed: checkout-domain' },
  ] as const

  it('lists each lamp with its state spelled out for screen readers, not colour alone', () => {
    render(
      <StatusStrip
        lamps={[...lamps]}
        next={{ text: 'Review it.', tab: null }}
        current="overview"
        onGo={() => undefined}
      />,
    )
    const list = screen.getByRole('list')
    expect(within(list).getByText('Good:')).toBeInTheDocument()
    expect(within(list).getByText('Needs attention:')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Review it.')
  })

  it('offers to open the tab where the next step happens, unless already there', async () => {
    const onGo = vi.fn()
    const next = { text: 'A skill changed.', tab: 'skills' as const }
    const { rerender } = render(<StatusStrip lamps={[...lamps]} next={next} current="overview" onGo={onGo} />)
    await userEvent.click(screen.getByRole('button', { name: 'Open Skills & tools' }))
    expect(onGo).toHaveBeenCalledWith('skills')

    rerender(<StatusStrip lamps={[...lamps]} next={next} current="skills" onGo={onGo} />)
    expect(screen.queryByRole('button', { name: /Open/ })).not.toBeInTheDocument()
  })
})

const guarantee = (level: GuaranteeView['level']): GuaranteeView => ({
  id: 'G3',
  title: 'Tool-call interception',
  level,
  note: null,
  evidence: null,
  capped: null,
})
const runtimeView = (id: RuntimeView['id'], blocked = false): RuntimeView => ({
  id,
  adapter: true,
  launch: null,
  version: { status: 'tested', action: 'none', message: null },
  guarantees: { tower: [guarantee('verified')], manual: [guarantee('configured')] },
  limits: [],
  readiness: blocked
    ? [
        {
          id: 'login',
          label: 'Claude login',
          state: 'blocked',
          detail: 'Not signed in.',
          command: 'claude auth login',
        },
      ]
    : [],
})
vi.spyOn(api, 'runtimes').mockResolvedValue({
  platform: 'darwin',
  executors: ['seatbelt'],
  runtimes: [runtimeView('opencode'), runtimeView('claude-code', true), runtimeView('codex')],
})

describe('RepositoryList', () => {
  const repo = (name: string): Repository => ({
    name,
    path: `/r/${name}`,
    hasOpenCodeDir: false,
    bindingId: null,
  })
  const bound = (name: string, status: Binding['status'], version = 0) =>
    ({ id: `bnd_${name}`, repositoryPath: `/r/${name}`, status, policyVersion: version }) as Binding

  const tower = (overrides: Partial<Tower> = {}) =>
    ({
      state: {
        bindings: [bound('beta', 'published', 3), bound('gamma', 'draft')],
        runs: [],
        audit: [],
        settings: { repositoryRoots: [] },
      },
      repositories: ['alpha', 'beta', 'gamma', 'delta'].map(repo),
      repositoriesLoaded: true,
      guard: vi.fn(),
      ...overrides,
    }) as unknown as Tower

  const renderList = (t: Tower) =>
    render(
      <MemoryRouter>
        <RepositoryList tower={t} />
      </MemoryRouter>,
    )

  it('puts governed repositories first, published before draft, then the rest', () => {
    renderList(tower())
    const names = screen.getAllByRole('button').map((el) => el.querySelector('.name')?.textContent)
    expect(names).toEqual(['beta', 'gamma', 'alpha', 'delta'])
    expect(screen.getByText('Governed')).toBeInTheDocument()
    expect(screen.getByText('Not governed yet')).toBeInTheDocument()
    expect(screen.getByText('v3')).toBeInTheDocument()
  })

  it('filters by name and says plainly when nothing matches', async () => {
    renderList(tower())
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Find a repository'), 'ga')
    expect(screen.getAllByRole('button')).toHaveLength(1)
    await user.clear(screen.getByLabelText('Find a repository'))
    await user.type(screen.getByLabelText('Find a repository'), 'zzz')
    expect(screen.getByText('Nothing matches "zzz".')).toBeInTheDocument()
  })

  it('does not claim there are no repositories while they are still loading', () => {
    renderList(tower({ repositories: [], repositoriesLoaded: false }))
    expect(screen.getByText('Looking for repositories…')).toBeInTheDocument()
    expect(screen.queryByText(/No git repositories found/)).not.toBeInTheDocument()
  })

  it('tells someone with no repositories how to point the Tower at theirs', () => {
    renderList(tower({ repositories: [], repositoriesLoaded: true }))
    expect(screen.getByText(/CT_REPOSITORY_ROOTS/)).toBeInTheDocument()
  })

  it('shows the repository being set up at once and navigates only when its binding exists', async () => {
    let finish: (binding: Binding) => void = () => undefined
    const openRepository = vi.fn(
      () =>
        new Promise<Binding>((resolve) => {
          finish = resolve
        }),
    )
    const t = tower({ openRepository })
    const { rerender } = renderList(t)
    await userEvent.click(screen.getByRole('button', { name: /alpha/ }))
    // Nothing is created until a runtime is chosen and confirmed.
    expect(openRepository).not.toHaveBeenCalled()
    const dialog = await screen.findByRole('dialog', { name: 'Govern alpha' })
    await userEvent.click(within(dialog).getByRole('radio', { name: /Claude Code/ }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Govern with Claude Code' }))
    expect(openRepository).toHaveBeenCalledWith(expect.objectContaining({ name: 'alpha' }), 'claude-code')

    // The hook reports the pending repository; the row says so and the others wait.
    rerender(
      <MemoryRouter>
        <RepositoryList tower={{ ...t, opening: repo('alpha') } as Tower} />
      </MemoryRouter>,
    )
    expect(screen.getByRole('button', { name: /alpha/ })).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByText('Setting up…')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /delta/ })).toBeDisabled()
    finish(bound('alpha', 'draft'))
  })
})
