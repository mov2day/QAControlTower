import { useEffect, useState } from 'react'
import { api } from '../api'
import { allowPlugin, blockPlugin, pluginAllowance } from '../lib/plugin-grants'
import {
  STAGES,
  type ConnectorInfo,
  type DiscoveryResult,
  type McpAccess,
  type McpServerInfo,
  type PluginAccess,
  type PluginInfo,
  type Stage,
} from '../types'

interface Props {
  repositoryPath: string
  runtime: string
  access: McpAccess[]
  pluginAccess: PluginAccess[]
  /** Warnings from the last publish; the ones about a plugin are shown on it. */
  warnings?: string[]
  onChange: (grants: { mcpAccess: McpAccess[]; pluginAccess: PluginAccess[] }) => void
}

const SOURCE: Record<PluginInfo['source'], string> = {
  user: 'your settings',
  project: 'this repository',
  local: 'this folder',
  managed: 'your organisation',
}

const count = (label: string, items: string[]) => (items.length > 0 ? `${items.length} ${label}` : null)

type Found<T> = { result: DiscoveryResult<T>; lastGood: { items: T[]; checkedAt: string } | null }

const asFound = <T,>(previous: Found<T> | null, result: DiscoveryResult<T>): Found<T> => ({
  result,
  lastGood:
    result.status === 'found' || result.status === 'none'
      ? { items: result.items, checkedAt: result.checkedAt }
      : (previous?.lastGood ?? null),
})

const failed = <T,>(previous: Found<T> | null, caught: unknown): Found<T> =>
  asFound(previous, {
    status: 'failed',
    items: [],
    error: caught instanceof Error ? caught.message : 'Lookup failed.',
    checkedAt: new Date().toISOString(),
  })

export function PluginsPanel({ repositoryPath, runtime, access, pluginAccess, warnings = [], onChange }: Props) {
  const [pluginState, setPluginState] = useState<Found<PluginInfo> | null>(null)
  const [servers, setServers] = useState<McpServerInfo[]>([])
  const [connectorState, setConnectorState] = useState<Found<ConnectorInfo> | null>(null)
  const [attempt, setAttempt] = useState(0)
  const runtimeName = runtime === 'codex' ? 'Codex' : runtime === 'claude-code' ? 'Claude Code' : 'this runtime'
  const plugins = pluginState?.result.status === 'failed' ? (pluginState.lastGood?.items ?? null) : (pluginState?.result.items ?? null)
  const connectors =
    connectorState?.result.status === 'failed' ? (connectorState.lastGood?.items ?? null) : (connectorState?.result.items ?? null)

  useEffect(() => {
    let live = true
    api
      .plugins(repositoryPath, runtime)
      .then((found) => live && setPluginState((previous) => asFound(previous, found)))
      .catch((caught) => live && setPluginState((previous) => failed(previous, caught)))
    api
      .mcp(repositoryPath)
      .then((mcp) => live && setServers(mcp))
      .catch(() => undefined)
    // Account connectors can be slow to ask (each server is checked), so they fill in when ready.
    api
      .connectors(repositoryPath, runtime)
      .then((found) => live && setConnectorState((previous) => asFound(previous, found)))
      .catch((caught) => live && setConnectorState((previous) => failed(previous, caught)))
    return () => {
      live = false
    }
  }, [repositoryPath, runtime, attempt])

  const lookupNote = <T,>(state: Found<T> | null, what: string) => {
    if (!state) return null
    const { result, lastGood } = state
    if (result.status === 'unsupported')
      return <p className="hint">{runtimeName} has no {what} the Tower can list or load.</p>
    if (result.status === 'failed')
      return (
        <p className="error" role="alert">
          Could not look up {what}: {result.error}{' '}
          {lastGood
            ? `Showing what was found at ${new Date(lastGood.checkedAt).toLocaleTimeString()}.`
            : 'Nothing has been found yet, so this is not an empty list.'}{' '}
          <button type="button" onClick={() => setAttempt((n) => n + 1)}>Retry</button>
        </p>
      )
    if (result.status === 'none') return <p className="hint">None connected for {runtimeName}.</p>
    return null
  }

  return (
    <section className="panel plugins-access">
      <h3>Plugins</h3>
      <p className="hint">
        Plugins installed for {runtimeName} on this machine.{' '}
        {runtime === 'codex'
          ? 'Allowing a plugin installs it into the Tower’s own Codex home and loads it whole into Tower runs of this repository: its skills, apps and MCP servers. Your own ~/.codex is only read to find it. Codex does not yet run the Tower’s hook, so what a plugin fetches is not screened on this runtime.'
          : runtime !== 'claude-code'
            ? `${runtimeName} plugins are not managed by the Tower.`
            : 'Allowing a plugin loads it whole into Tower runs: its skills, commands, agents and hooks, and its MCP servers (read-only tools first). Its own agents run under the read-only floor, and every tool call still passes the Tower’s hook, which screens what comes back.'}{' '}
        Allowing is part of the published policy: republish for it to take effect.
      </p>
      {lookupNote(pluginState, 'plugins')}
      {(plugins ?? []).map((plugin) => {
        const grants = { mcpAccess: access, pluginAccess }
        const allowance = pluginAllowance(plugin, servers, grants)
        const allowed = allowance.allowed
        const bundled = [
          count('skills', plugin.contents.skills),
          count('MCP servers', plugin.contents.mcpServers),
          count('hooks', plugin.contents.hooks),
          count('agents', plugin.contents.agents),
          count('commands', plugin.contents.commands),
          count('apps', plugin.contents.apps),
        ].filter(Boolean)
        return (
          <div key={plugin.id} className="mcp-server" data-granted={allowed}>
            <div className="row mcp-server-head">
              <label className="inline">
                <input
                  type="checkbox"
                  aria-label={`Allow ${plugin.name}`}
                  checked={allowed}
                  disabled={allowance.canAllow !== true && !allowed}
                  onChange={() =>
                    onChange(
                      allowed
                        ? blockPlugin(plugin, allowance, grants)
                        : allowPlugin(plugin, allowance, grants),
                    )
                  }
                />
                <strong>{plugin.displayName ?? plugin.name}</strong>
              </label>
              {plugin.version && <span className="meta">{plugin.version}</span>}
              <span className="meta">{plugin.marketplace}</span>
              <span className={`chip${plugin.enabled ? '' : ' muted'}`}>
                {plugin.enabled ? 'on' : 'off'} in {runtime === 'codex' ? 'Codex' : 'Claude Code'} (
                {SOURCE[plugin.source]})
              </span>
              {allowed && allowance.loadsWhole && <span className="chip">loaded whole</span>}
              {!plugin.installed && <span className="chip muted">not installed</span>}
            </div>
            {plugin.description && <p className="hint">{plugin.description}</p>}
            {bundled.length > 0 && <p className="hint">Bundles {bundled.join(', ')}.</p>}
            {allowed &&
              warnings
                .filter((warning) => warning.startsWith(`Plugin "${plugin.id}"`))
                .map((warning) => (
                  <p key={warning} className="error" role="alert">
                    {warning} It was left out of Tower runs.
                  </p>
                ))}
            {allowed && (
              <fieldset className="plugin-stages">
                <legend className="hint">Usable in these stages</legend>
                {STAGES.map((stage) => {
                  const entry = pluginAccess.find((item) => item.id === plugin.id)
                  const checked = !entry?.stages || entry.stages.includes(stage)
                  return (
                    <label key={stage} className="inline">
                      <input
                        type="checkbox"
                        aria-label={`${plugin.name} in ${stage}`}
                        checked={checked}
                        onChange={() => {
                          if (!entry) return
                          const current = new Set<Stage>(entry.stages ?? STAGES)
                          if (current.has(stage)) current.delete(stage)
                          else current.add(stage)
                          if (current.size === 0) return // off is the plugin's own checkbox
                          const next = STAGES.filter((item) => current.has(item))
                          const { stages: _old, ...rest } = entry
                          onChange({
                            mcpAccess: access,
                            pluginAccess: pluginAccess.map((item) =>
                              item.id === plugin.id ? (next.length === STAGES.length ? rest : { ...rest, stages: next }) : item,
                            ),
                          })
                        }}
                      />{' '}
                      {stage}
                    </label>
                  )
                })}
                <p className="hint">
                  {runtime === 'claude-code'
                    ? 'Claude Code loads the plugin only for the stages ticked.'
                    : 'Codex installs the plugin once for the repository; the stages limit which agents may call its skills.'}
                </p>
              </fieldset>
            )}
            {allowance.canAllow !== true && <p className="hint">{allowance.canAllow}</p>}
            {allowance.needsManual.length > 0 && (
              <p className="hint">
                Tools of {allowance.needsManual.join(', ')} cannot be listed; add their names in the MCP list
                below.
              </p>
            )}
          </div>
        )
      })}
      <h4>Connectors and apps</h4>
      <p className="hint">
        Connected on your account with {runtime === 'codex' ? 'Codex' : 'Claude Code'}, listed so nothing is hidden.
        Whether a Tower run can use each is shown on it.
      </p>
      {connectorState === null && <p className="hint">Asking {runtimeName}…</p>}
      {lookupNote(connectorState, 'connectors')}
      {(connectors ?? []).map((connector) => (
        <div key={connector.id} className="mcp-server">
          <div className="row mcp-server-head">
            <strong>{connector.name}</strong>
            <span className="meta">{connector.source}</span>
            <span className="chip muted">{connector.status}</span>
            {!connector.reachesRuns && <span className="chip muted">not in Tower runs</span>}
          </div>
          {connector.description && <p className="hint">{connector.description}</p>}
          <p className="hint">{connector.note}</p>
        </div>
      ))}
    </section>
  )
}
