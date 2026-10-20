import { useState } from 'react'
import type { Binding } from '../types'

interface Props {
  reviewPolicy: Binding['reviewPolicy']
  patch: (changes: Partial<Binding>) => unknown
}

/** Deterministic triggers that force human review even when a stage gate is off. */
export function ReviewPolicyPanel({ reviewPolicy, patch }: Props) {
  const [sensitiveDraft, setSensitiveDraft] = useState('')

  const addSensitivePath = () => {
    const value = sensitiveDraft.trim()
    if (!value || reviewPolicy.sensitivePaths.includes(value)) return
    void patch({ reviewPolicy: { ...reviewPolicy, sensitivePaths: [...reviewPolicy.sensitivePaths, value] } })
    setSensitiveDraft('')
  }

  return (
    <section className="panel">
      <h3>Review policy</h3>
      <p className="hint">
        These triggers pause the run for a human even when the stage gate is off. They are detected from the
        diff, not from what the agent says it did.
      </p>
      <label className="inline">
        <input
          type="checkbox"
          checked={reviewPolicy.assertionChanges}
          onChange={(event) =>
            patch({ reviewPolicy: { ...reviewPolicy, assertionChanges: event.target.checked } })
          }
        />
        Require review when an existing test assertion is removed or rewritten
      </label>
      <div className="field sensitive-paths">
        <label htmlFor="sensitive-path">Sensitive paths</label>
        <div className="row">
          <input
            id="sensitive-path"
            value={sensitiveDraft}
            placeholder="e.g. src/checkout/**"
            onChange={(event) => setSensitiveDraft(event.target.value)}
            onKeyDown={(event) => event.key === 'Enter' && addSensitivePath()}
          />
          <button type="button" onClick={addSensitivePath}>
            Add
          </button>
        </div>
        <ul className="tags">
          {reviewPolicy.sensitivePaths.map((pattern) => (
            <li key={pattern} className="tag deny">
              <code>{pattern}</code>
              <button
                type="button"
                aria-label={`Remove sensitive path ${pattern}`}
                onClick={() =>
                  patch({
                    reviewPolicy: {
                      ...reviewPolicy,
                      sensitivePaths: reviewPolicy.sensitivePaths.filter((item) => item !== pattern),
                    },
                  })
                }
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
