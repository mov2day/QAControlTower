import { useState } from 'react'
import { api } from '../api'
import { STAGES, type McpAccess, type McpServerInfo, type Stage } from '../types'

interface Props {
  repositoryPath: string
  access: McpAccess[]
  onChange: (access: McpAccess[]) => void
}

const entryFor = (access: McpAccess[], server: string): McpAccess =>
  access.find((entry) => entry.server === server) ?? { server, tools: [], stages: ['research'] }

export function McpAccessPanel({ repositoryPath, access, onChange }: Props) {
  const [servers, setServers] = useState<McpServerInfo[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [manual, setManual] = useState<Record<string, string>>({})

  const discover = async () => {
    setLoading(true)
    setError(null)
    try {
      setServers(await api.mcp(repositoryPath))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Discovery failed.')
    } finally {
      setLoading(false)
    }
  }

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
  const listed: McpServerInfo[] = [
    ...(servers ?? []),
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
      <button type="button" onClick={discover} disabled={loading}>
        {loading ? 'Discovering…' : 'Discover MCP servers'}
      </button>
      {error && <p className="error">{error}</p>}
      {listed.map((server) => {
        const entry = entryFor(access, server.name)
        const granted = new Set(entry.tools.map((tool) => tool.name))
        const tools = [
          ...server.tools,
          ...entry.tools
            .filter((tool) => !server.tools.some((item) => item.name === tool.name))
            .map((tool) => ({
              name: tool.name,
              description: 'Added manually.',
              readOnly: tool.write ? false : true,
            })),
        ]
        return (
          <div key={server.name} className="mcp-server">
            <h4>
              {server.name} <span className="meta">{server.type}</span>
            </h4>
            {server.error && <p className="hint">{server.error}</p>}
            <ul className="skill-list">
              {tools.map((tool) => {
                const write = tool.readOnly !== true
                return (
                  <li key={tool.name}>
                    <label>
                      <input
                        type="checkbox"
                        aria-label={`Grant ${server.name} ${tool.name}`}
                        checked={granted.has(tool.name)}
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
            {server.type === 'remote' && (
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
