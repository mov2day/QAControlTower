import { useState } from 'react'
import type { AttemptInfo } from '../../lib/trace'
import type { Role } from '../../types'
import { ArtifactsView } from './ArtifactsView'
import { FailuresView } from './FailuresView'
import { ImportsView } from './ImportsView'
import { TestsView } from './TestsView'

type Section = 'failures' | 'tests' | 'artifacts' | 'imports'

const SECTIONS: [Section, string][] = [
  ['failures', 'Failures'],
  ['tests', 'Test results'],
  ['artifacts', 'Artifacts'],
  ['imports', 'Imports'],
]

/** Test evidence, kept apart from the run’s outcome: it supports a review, it never decides one. */
export function EvidencePanel({
  runId,
  role,
  attempts,
  refreshKey,
}: {
  runId: string
  role: Role
  attempts: AttemptInfo[]
  refreshKey: string
}) {
  const [section, setSection] = useState<Section>('failures')
  const [focus, setFocus] = useState<string | null>(null)
  const [bump, setBump] = useState(0)
  const key = `${refreshKey}:${bump}`

  return (
    <div className="evidence-panel">
      <div className="subtabs" role="tablist" aria-label="Evidence sections">
        {SECTIONS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={section === id}
            onClick={() => setSection(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {section === 'failures' && <FailuresView runId={runId} refreshKey={key} />}
      {section === 'tests' && (
        <TestsView
          runId={runId}
          refreshKey={key}
          onOpenArtifact={(id) => {
            setFocus(id)
            setSection('artifacts')
          }}
        />
      )}
      {section === 'artifacts' && <ArtifactsView runId={runId} refreshKey={key} focus={focus} />}
      {section === 'imports' && (
        <ImportsView
          runId={runId}
          role={role}
          attempts={attempts}
          refreshKey={key}
          onImported={() => setBump((n) => n + 1)}
        />
      )}
    </div>
  )
}
