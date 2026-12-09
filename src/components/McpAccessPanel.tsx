import { useEffect, useState } from 'react'
import { api } from '../api'
import { dropWrites, emptyEntry, grantAll, grantState, isWrite, revokeAll, toolsOf } from '../lib/mcp-grants'
import { STAGES, type McpAccess, type McpServerInfo, type McpToolInfo, type Stage } from '../types'

interface Props {
  repositoryPath: string
  access: McpAccess[]
  onChange: (access: McpAccess[]) => void
}

const SOURCE_LABEL: Record<NonNullable<McpServerInfo['source']>, string> = {
  user: 'your configuration',
  project: 'this repository',
  local: 'this folder',
  plugin: 'a plugin',
  managed: 'your organisation',
  tower: "the Tower's home",
  runtime: 'the runtime',
  account: 'your account',
}

/** The most recent check among the listed servers, as a local time. */
const latest = (servers: McpServerInfo[]): string | null => {
  const times = servers.map((server) => server.refreshedAt).filter((time): time is string => Boolean(time))
  return times.length ? new Date(times.sort().at(-1)!).toLocaleTimeString() : null
}

const entryFor = (access: McpAccess[], server: string): McpAccess =>
  access.find((entry) => entry.server === server) ?? emptyEntry(server)

export function McpAccessPanel({ repositoryPath, access, onChange }: Props) {
  const [servers, setServers] = useState<McpServerInfo[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Tools fetched on request for account connectors, by server; asking costs one short model call.
  const [fetched, setFetched] = useState<Record<string, McpToolInfo[]>>({})
  const [fetching, setFetching] = useState<string | null>(null)
  const [fetchError, setFetchError] = useState<Record<string, string>>({})
  const [manual, setManual] = useState<Record<string, string>>({})
  const [open, setOpen] = useState<Set<string>>(new Set())
  // What "Allow this server" grants: only read-only tools until the person turns this off for the server.
  const [writesAllowed, setWritesAllowed] = useState<Set<string>>(new Set())

  const flip = (set: Set<string>, name: string) => {
    const next = new Set(set)
    if (!next.delete(name)) next.add(name)
    return next
  }

  const discover = async (refresh = false) => {
    setLoading(true)
    setError(null)
    try {
      setServers(await api.mcp(repositoryPath, refresh))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Discovery failed.')
    } finally {
      setLoading(false)
    }
  }

  // The runtime's own servers are listed when the panel opens; a result is reused for a few minutes.
  useEffect(() => {
    void discover()
  }, [repositoryPath])

  const update = (next: McpAccess) =>
    onChange(
      [...access.filter((entry) => entry.server !== next.server), next].filter(
        (entry) => entry.tools.length > 0,
      ),
    )

  const toggleTool = (server: string, name: string, write: boolean) => {
    const entry = entryFor(access, server)
    const granted = entry.tools.some((tool) => tool.name === name)
    update({
      ...entry,
      tools: granted ? entry.tools.filter((tool) => tool.name !== name) : [...entry.tools, { name, write }],
    })
  }

  const toggleStage = (server: string, stage: Stage) => {
    const entry = entryFor(access, server)
    update({
      ...entry,
      stages: entry.stages.includes(stage)
        ? entry.stages.filter((item) => item !== stage)
        : [...entry.stages, stage],
    })
  }

  const known = new Set((servers ?? []).map((server) => server.name))
  const listTools = async (server: string) => {
    setFetching(server)
    setFetchError({ ...fetchError, [server]: '' })
    try {
      setFetched({ ...fetched, [server]: await api.connectorTools(repositoryPath, server) })
    } catch (caught) {
      setFetchError({ ...fetchError, [server]: caught instanceof Error ? caught.message : 'Listing failed.' })
    } finally {
      setFetching(null)
    }
  }

  const listed: McpServerInfo[] = [
    ...(servers ?? []).map((server) =>
      fetched[server.name] ? { ...server, tools: fetched[server.name], error: null } : server,
    ),
    ...access
      .filter((entry) => !known.has(entry.server))
      .map((entry) => ({
        name: entry.server,
        readerId: '',
        type: 'remote' as const,
        enabled: true,
        tools: [],
        error: 'Not rediscovered yet.',
      })),
  ]

  return (
    <section className="panel mcp-access">
      <h3>MCP access</h3>
      <p className="hint">
        Stage agents never call MCP tools directly. Each server gets a quarantined reader that alone holds the
        granted tools; its results are sanitized before the stage sees them. Tools without a read-only
        declaration count as writes, and any stage that used a write tool waits for human review.
      </p>
      <div className="row">
        <button type="button" onClick={() => void discover(true)} disabled={loading}>
          {loading ? 'Discovering…' : 'Refresh MCP servers'}
        </button>
        {servers && latest(servers) && <span className="hint">Last checked {latest(servers)}</span>}
      </div>
      {servers && servers.length === 0 && !loading && (
        <p className="hint">No MCP servers found in this runtime&apos;s configuration for this repository.</p>
      )}
      {error && <p className="error">{error}</p>}
      {listed.map((server) => {
        const entry = entryFor(access, server.name)
        const granted = new Set(entry.tools.map((tool) => tool.name))
        const tools = toolsOf(server, entry)
        const state = grantState(tools, entry)
        const canGrant = server.grantable !== false && server.enabled
        const readOnlyOnly = !writesAllowed.has(server.name)
        const shownReadOnly = state.granted > 0 ? state.writes === 0 : readOnlyOnly
        const expanded = open.has(server.name)
        const nothingSafe = readOnlyOnly && tools.length > 0 && tools.every(isWrite)
        return (
          <div key={server.name} className="mcp-server" data-granted={state.granted > 0}>
            <div className="row mcp-server-head">
              <label className="inline">
                <input
                  type="checkbox"
                  aria-label={`Allow ${server.name}`}
                  checked={state.granted > 0}
                  disabled={!canGrant}
                  onChange={() =>
                    update(state.granted > 0 ? revokeAll(entry) : grantAll(entry, tools, readOnlyOnly))
                  }
                />
                <strong>{server.name}</strong>
              </label>
              <span className="meta">{server.type}</span>
              {server.source && <span className="meta">from {SOURCE_LABEL[server.source]}</span>}
              <span className={`chip${state.granted > 0 ? '' : ' muted'}`}>
                {!canGrant
                  ? server.enabled
                    ? 'not available in Tower runs'
                    : 'disabled'
                  : state.granted > 0
                    ? `${state.granted} of ${state.total} tools allowed`
                    : 'available, not allowed'}
              </span>
              {state.writes > 0 && <span className="chip warn">{state.writes} write: human review</span>}
              {server.refreshedAt && (
                <span className="hint">checked {new Date(server.refreshedAt).toLocaleTimeString()}</span>
              )}
              <button
                type="button"
                aria-expanded={expanded}
                aria-label={`${expanded ? 'Hide' : 'Show'} tools of ${server.name}`}
                onClick={() => setOpen(flip(open, server.name))}
              >
                {expanded ? 'Hide tools' : 'Tools'}
              </button>
            </div>
            {canGrant && (
              <label className="inline hint">
                <input
                  type="checkbox"
                  aria-label={`Only read-only tools of ${server.name}`}
                  checked={shownReadOnly}
                  onChange={() => {
                    // Turning it on removes any write tool already granted; turning it off only lets
                    // "Allow this server" grant them.
                    const next = new Set(writesAllowed)
                    if (shownReadOnly) next.add(server.name)
                    else {
                      next.delete(server.name)
                      update(dropWrites(entry))
                    }
                    setWritesAllowed(next)
                  }}
                />
                Only read-only tools
              </label>
            )}
            {nothingSafe && state.granted === 0 && (
              <p className="hint">
                No tool of this server says it is read-only. Turn the box above off to allow all of them, or
                open the list and pick tools one by one.
              </p>
            )}
            {server.note && <p className="hint">{server.note}</p>}
            {server.error && <p className="hint">{server.error}</p>}
            {expanded && (
              <>
                <ul className="skill-list">
                  {tools.map((tool) => {
                    const write = isWrite(tool)
                    return (
                      <li key={tool.name}>
                        <label>
                          <input
                            type="checkbox"
                            aria-label={`Grant ${server.name} ${tool.name}`}
                            checked={granted.has(tool.name)}
                            disabled={!canGrant}
                            onChange={() => toggleTool(server.name, tool.name, write)}
                          />
                          <span className="skill-id">{tool.name}</span>
                          <span className={`source ${write ? 'write' : 'read'}`}>
                            {write ? 'write: human review' : 'read-only'}
                          </span>
                        </label>
                        {tool.description && <p className="hint">{tool.description}</p>}
                      </li>
                    )
                  })}
                </ul>
                {server.source === 'account' && canGrant && (
                  <div className="row">
                    <button type="button" disabled={fetching === server.name} onClick={() => void listTools(server.name)}>
                      {fetching === server.name ? 'Asking Claude Code…' : 'List tools'}
                    </button>
                    <span className="hint">One short model call on your Claude login; nothing is called on the connector.</span>
                    {fetchError[server.name] && <span className="error">{fetchError[server.name]}</span>}
                  </div>
                )}
                {server.type === 'remote' && canGrant && (
                  <div className="row">
                    <input
                      value={manual[server.name] ?? ''}
                      placeholder="tool name (treated as a write tool)"
                      onChange={(event) => setManual({ ...manual, [server.name]: event.target.value })}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const name = (manual[server.name] ?? '').trim()
                        if (name && !granted.has(name)) toggleTool(server.name, name, true)
                        setManual({ ...manual, [server.name]: '' })
                      }}
                    >
                      Add tool
                    </button>
                  </div>
                )}
              </>
            )}
            {granted.size > 0 && (
              <div className="row">
                <span className="hint">Stages that may use this reader:</span>
                {STAGES.map((stage) => (
                  <label key={stage} className="inline">
                    <input
                      type="checkbox"
                      aria-label={`${server.name} available to ${stage}`}
                      checked={entry.stages.includes(stage)}
                      onChange={() => toggleStage(server.name, stage)}
                    />
                    {stage}
                  </label>
                ))}
              </div>
            )}
          </div>
        )
      })}
    </section>
  )
}
