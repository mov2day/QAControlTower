import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RepositoriesPage } from '../components/RepositoriesPage'
import type { Tower } from '../hooks/useTower'
import type { Binding, Repository } from '../types'

afterEach(cleanup)

const repo = (name: string): Repository => ({
  name,
  path: `/r/${name}`,
  hasOpenCodeDir: false,
  bindingId: null,
})
const bound = (name: string, status: Binding['status'], version: number, runtime?: Binding['runtime']) =>
  ({
    id: `bnd_${name}`,
    repositoryName: name,
    repositoryPath: `/r/${name}`,
    status,
    policyVersion: version,
    runtime,
  }) as Binding

const tower = (overrides: Partial<Tower> = {}) =>
  ({
    state: {
      bindings: [
        bound('beta', 'published', 3),
        bound('gamma', 'draft', 0, 'codex'),
        bound('old', 'revoked', 1),
      ],
      runs: [],
      audit: [],
      settings: {},
    },
    repositories: ['alpha', 'beta', 'gamma', 'old'].map(repo),
    repositoriesLoaded: true,
    opening: null,
    ...overrides,
  }) as unknown as Tower

const renderPage = (t: Tower) =>
  render(
    <MemoryRouter>
      <RepositoriesPage tower={t} />
    </MemoryRouter>,
  )

describe('RepositoriesPage', () => {
  it('lists governed repositories with their runtime, policy version and enforcement', () => {
    renderPage(tower())
    const governed = screen.getByRole('region', { name: 'Governed repositories' })
    expect(within(governed).getByRole('link', { name: /beta/ })).toHaveAttribute('href', '/bindings/bnd_beta')
    expect(within(governed).getByText(/\/r\/beta · OpenCode/)).toBeInTheDocument()
    expect(within(governed).getByText(/\/r\/gamma · Codex/)).toBeInTheDocument()
    expect(within(governed).getByText('Enforced v3')).toBeInTheDocument()
    expect(within(governed).getByText('Not enforced')).toBeInTheDocument()
    expect(within(governed).queryByText(/old/)).not.toBeInTheDocument()
  })

  it('offers only repositories without a binding and asks for a runtime before creating anything', async () => {
    const openRepository = vi.fn()
    renderPage(tower({ openRepository } as Partial<Tower>))
    const bring = screen.getByRole('region', { name: 'Bring a repository under governance' })
    expect(within(bring).getAllByRole('button')).toHaveLength(1)
    expect(within(bring).getByRole('button', { name: /alpha/ })).toBeInTheDocument()
    await userEvent.setup().click(within(bring).getByRole('button', { name: /alpha/ }))
    expect(await screen.findByRole('dialog', { name: 'Govern alpha' })).toBeInTheDocument()
    expect(openRepository).not.toHaveBeenCalled()
  })

  it('says when nothing is governed or nothing was found', () => {
    renderPage(
      tower({ state: { bindings: [], runs: [], audit: [], settings: {} } } as unknown as Partial<Tower>),
    )
    expect(screen.getByText('No repository is governed yet. Choose one to start.')).toBeInTheDocument()
  })
})
