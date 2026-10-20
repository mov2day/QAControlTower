import { useState } from 'react'
import { api } from '../api'
import type { Binding, ProbeResult } from '../types'

const TOOLS: { tool: string; label: string; placeholder: string }[] = [
  { tool: 'write', label: 'Write a file', placeholder: 'src/cart/pricing.ts' },
  { tool: 'read', label: 'Read a file', placeholder: '.env' },
  { tool: 'bash', label: 'Run a command', placeholder: 'git push origin main' },
  { tool: 'webfetch', label: 'Fetch a URL', placeholder: 'https://production.example.com/' },
  { tool: 'skill', label: 'Load a skill', placeholder: 'release-management' },
  { tool: 'task', label: 'Delegate to an agent', placeholder: 'implementer' },
]

/** Asks "what would this agent be allowed to do?" against the configured policy, without running anything. */
export function ProbePanel({ binding }: { binding: Binding }) {
  const [agentId, setAgentId] = useState('implementer')
  const [tool, setTool] = useState('write')
  const [target, setTarget] = useState('')
  const [result, setResult] = useState<ProbeResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const current = TOOLS.find((entry) => entry.tool === tool) ?? TOOLS[0]

  const ask = async () => {
    setError(null)
    try {
      setResult(await api.probe(binding.id, { agentId, tool, target }))
    } catch (caught) {
      setResult(null)
      setError(caught instanceof Error ? caught.message : 'Request failed.')
    }
  }

  return (
    <details className="panel probe-panel">
      <summary>Policy dry run</summary>
      <p className="hint">
        Checks an action against the policy as currently configured, using the same decision code the plugin
        runs. Nothing is executed. Unpublished edits are included, so publish before relying on it.
      </p>
      <div className="row">
        <label>
          Agent
          <select
            aria-label="Probe agent"
            value={agentId}
            onChange={(event) => setAgentId(event.target.value)}
          >
            {binding.agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Action
          <select aria-label="Probe action" value={tool} onChange={(event) => setTool(event.target.value)}>
            {TOOLS.map((entry) => (
              <option key={entry.tool} value={entry.tool}>
                {entry.label}
              </option>
            ))}
          </select>
        </label>
        <label className="grow">
          Target
          <input
            aria-label="Probe target"
            value={target}
            placeholder={current.placeholder}
            onChange={(event) => setTarget(event.target.value)}
            onKeyDown={(event) => event.key === 'Enter' && void ask()}
          />
        </label>
        <button type="button" onClick={() => void ask()}>
          Check
        </button>
      </div>
      {error && (
        <div className="banner error" role="alert">
          {error}
        </div>
      )}
      {result && (
        <p className={`probe-result ${result.allowed ? 'allowed' : 'denied'}`} role="status">
          <strong>{result.allowed ? 'Allowed' : 'Denied'}</strong>
          {!result.allowed && ` by ${result.layer}`} · <code>{result.ruleId}</code> · {result.detail}
          {result.note ? ` ${result.note}` : ''}
        </p>
      )}
    </details>
  )
}
