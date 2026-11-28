import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PluginsPanel } from '../components/PluginsPanel'
import { api } from '../api'
import type { PluginInfo } from '../types'

const plugin: PluginInfo = {
  id: 'gh@mk', name: 'gh', marketplace: 'mk', runtime: 'codex', version: '1', description: null,
  source: 'user', enabled: true, installed: true,
  contents: { skills: ['pr'], agents: [], commands: [], hooks: [], mcpServers: [], apps: [] },
}

describe('PluginsPanel', () => {
  afterEach(() => (cleanup(), vi.restoreAllMocks()))
  it('shows why an allowed plugin was left out of Tower runs', async () => {
    vi.spyOn(api, 'plugins').mockResolvedValue({ status: 'found', items: [plugin], checkedAt: '2026-01-01T00:00:00Z' })
    vi.spyOn(api, 'connectors').mockResolvedValue({ status: 'none', items: [], checkedAt: '2026-01-01T00:00:00Z' })
    vi.spyOn(api, 'mcp').mockResolvedValue([])
    render(
      <PluginsPanel
        repositoryPath="/r"
        runtime="codex"
        access={[]}
        pluginAccess={[{ id: 'gh@mk', skills: ['gh:pr'], agents: [] }]}
        warnings={['Plugin "gh@mk" is not loaded: it is not a local plugin.', 'Plugin "other@x" is not loaded.']}
        onChange={() => undefined}
      />,
    )
    expect(await screen.findByRole('alert')).toHaveTextContent('not a local plugin')
    expect(screen.getAllByRole('alert')).toHaveLength(1)
  })

  const panel = (runtime: string) => (
    <PluginsPanel repositoryPath="/r" runtime={runtime} access={[]} pluginAccess={[]} onChange={() => undefined} />
  )

  it('says a failed lookup failed, and retrying recovers', async () => {
    const at = '2026-01-01T00:00:00Z'
    vi.spyOn(api, 'mcp').mockResolvedValue([])
    vi.spyOn(api, 'connectors').mockResolvedValue({ status: 'none', items: [], checkedAt: at })
    vi.spyOn(api, 'plugins')
      .mockResolvedValueOnce({ status: 'failed', items: [], error: 'codex not responding', checkedAt: at })
      .mockResolvedValue({ status: 'found', items: [plugin], checkedAt: at })
    render(panel('codex'))
    expect(await screen.findByRole('alert')).toHaveTextContent('codex not responding')
    expect(screen.getByRole('alert')).toHaveTextContent('not an empty list')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('gh')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says a runtime without plugins is unsupported, not empty', async () => {
    vi.spyOn(api, 'mcp').mockResolvedValue([])
    vi.spyOn(api, 'plugins').mockResolvedValue({ status: 'unsupported', items: [], checkedAt: '2026-01-01T00:00:00Z' })
    vi.spyOn(api, 'connectors').mockResolvedValue({ status: 'unsupported', items: [], checkedAt: '2026-01-01T00:00:00Z' })
    render(panel('opencode'))
    expect((await screen.findAllByText(/has no (plugins|connectors)/))[0]).toBeTruthy()
    expect(screen.queryByText(/None found/)).toBeNull()
  })
})
