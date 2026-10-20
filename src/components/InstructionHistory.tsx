import { useEffect, useState } from 'react'
import { api } from '../api'
import { diffLines } from '../lib/diff'
import type { Binding, InstructionVersion } from '../types'

interface Props {
  binding: Binding
  agentId: string
  guard: (label: string, action: () => Promise<unknown>) => Promise<void>
}

/** Revision history of one agent's system instruction: hash, approval state and a diff per revision. */
export function InstructionHistory({ binding, agentId, guard }: Props) {
  const [versions, setVersions] = useState<InstructionVersion[]>([])
  const [open, setOpen] = useState<number | null>(null)
  const summary = (binding.instructionVersions ?? []).filter((entry) => entry.agentId === agentId)
  const latest = summary.at(-1)
  // Re-fetch when a revision is added or approved; prompt bodies are not part of the polled state.
  const signature = summary.map((entry) => `${entry.version}:${entry.hash}:${entry.status}`).join('|')

  useEffect(() => {
    let live = true
    void api
      .instructionHistory(binding.id, agentId)
      .then((next) => live && setVersions(next))
      .catch(() => live && setVersions([]))
    return () => {
      live = false
    }
  }, [binding.id, agentId, signature])

  if (!latest) return null

  return (
    <section className="instruction-history">
      <p className="hint">
        Instruction v{latest.version} · <code>{latest.hash.slice(0, 12)}</code> ·{' '}
        <span className={`badge ${latest.status}`}>{latest.status}</span>
        {latest.status === 'draft' && (
          <>
            {' '}
            by {latest.createdBy}{' '}
            <button
              type="button"
              onClick={() => guard('approve', () => api.approveInstruction(binding.id, agentId))}
            >
              Approve change
            </button>
          </>
        )}
      </p>
      {versions.length > 1 && (
        <details>
          <summary>{versions.length} revisions</summary>
          <ol className="revisions">
            {versions.map((version, index) => (
              <li key={version.version}>
                <button
                  type="button"
                  onClick={() => setOpen(open === version.version ? null : version.version)}
                >
                  v{version.version}
                </button>{' '}
                <code>{version.hash.slice(0, 12)}</code> {version.status} · {version.createdBy}
                {version.approvedBy ? ` · approved by ${version.approvedBy}` : ''}
                {version.publishedIn.length > 0
                  ? ` · published in policy ${version.publishedIn.map((v) => `v${v}`).join(', ')}`
                  : ''}
                {open === version.version && index > 0 && (
                  <pre className="diff" aria-label={`Changes in v${version.version}`}>
                    {diffLines(versions[index - 1].prompt ?? '', version.prompt ?? '').map((line, n) => (
                      <span key={n} className={`diff-${line.type}`}>
                        {line.type === 'add' ? '+ ' : line.type === 'del' ? '- ' : '  '}
                        {line.text}
                        {'\n'}
                      </span>
                    ))}
                  </pre>
                )}
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  )
}
