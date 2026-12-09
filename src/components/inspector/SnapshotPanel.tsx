import { useEffect, useState } from 'react'
import { api } from '../../api'
import type { RunSnapshotResponse } from '../../types'

/** The configuration this run was governed by when it started: never recomputed from current settings. */
export function SnapshotPanel({ runId }: { runId: string }) {
  const [data, setData] = useState<RunSnapshotResponse | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setData(null)
    setError(null)
    api
      .runSnapshot(runId)
      .then(setData)
      .catch((caught) => setError(caught instanceof Error ? caught.message : 'Could not load the snapshot.'))
  }, [runId])

  if (error) return <p className="banner error">{error}</p>
  if (!data) return <p className="hint">Loading snapshot…</p>
  if (!data.available || !data.snapshot) {
    return (
      <p className="banner warn" role="status">
        Snapshot unavailable. {data.reason}
      </p>
    )
  }
  const snapshot = data.snapshot
  return (
    <div className="snapshot">
      <dl>
        <dt>Snapshot hash</dt>
        <dd>
          <code>{snapshot.hash}</code>
        </dd>
        <dt>Captured</dt>
        <dd>{new Date(snapshot.capturedAt).toLocaleString()}</dd>
        <dt>Policy</dt>
        <dd>
          v{snapshot.policyVersion}, compiler {snapshot.compilerVersion ?? 'unknown'}, deployed{' '}
          {snapshot.deployedAt ?? 'unknown'}, verification{' '}
          {snapshot.verificationOk === null ? 'unknown' : snapshot.verificationOk ? 'ok' : 'failed'}
        </dd>
        <dt>Default model</dt>
        <dd>{snapshot.defaultModel ?? 'not set'}</dd>
        <dt>Budgets</dt>
        <dd>
          {snapshot.budgets.maxRunMinutes} min per stage, {snapshot.budgets.maxRepairAttempts} repair(s)
        </dd>
        <dt>Pipeline</dt>
        <dd>
          {snapshot.pipeline
            .filter((gate) => gate.enabled)
            .map((gate) => gate.stage)
            .join(' → ') || 'none'}
        </dd>
        <dt>Repo memory</dt>
        <dd>
          {data.memory
            ? `${data.memory.total} approved entr${data.memory.total === 1 ? 'y' : 'ies'} shown (${data.memory.hash.slice(0, 12)})${
                data.memory.entries.length < data.memory.total ? ', some since deleted' : ''
              }`
            : 'none applied'}
        </dd>
        <dt>Agents</dt>
        <dd>
          {snapshot.agents.map((agent) => `${agent.id} (${agent.model ?? 'default'})`).join(', ') || 'none'}
        </dd>
        <dt>Instructions</dt>
        <dd>
          {snapshot.instructions.map((entry) => (
            <span key={entry.agentId} className="chip">
              {entry.agentId} <code>{entry.hash.slice(0, 12)}</code>
            </span>
          ))}
          {snapshot.instructions.length === 0 && 'none recorded'}
        </dd>
        <dt>Skills</dt>
        <dd>
          {snapshot.skills.map((entry) => (
            <span key={entry.id} className="chip">
              {entry.id} <code>{entry.hash.slice(0, 12)}</code>
            </span>
          ))}
          {snapshot.skills.length === 0 && 'none mounted'}
        </dd>
        <dt>Organisation policy</dt>
        <dd>
          {snapshot.orgPolicyHash ? <code>{snapshot.orgPolicyHash.slice(0, 12)}</code> : 'none in force'}
        </dd>
      </dl>
    </div>
  )
}
