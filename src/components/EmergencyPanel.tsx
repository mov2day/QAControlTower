import { useState } from 'react'
import { api } from '../api'
import type { Tower } from '../hooks/useTower'

/** Admin-only organisation-wide stop: every governed agent is denied every tool until it is lifted. */
export function EmergencyPanel({ tower }: { tower: Tower }) {
  const active = tower.state.settings.emergencyDeny ?? null
  const [reason, setReason] = useState('')
  const [phrase, setPhrase] = useState('')
  const ready = reason.trim().length >= 8

  return (
    <div className="emergency">
      <h3>Emergency deny</h3>
      {active ? (
        <>
          <p className="banner error">
            In force since {new Date(active.at).toLocaleString()} by {active.by}: {active.reason}
          </p>
          <input
            aria-label="Reason to lift the emergency deny"
            placeholder="Why is it safe to resume? (8+ characters)"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
          <button
            type="button"
            disabled={!ready}
            onClick={() =>
              tower.guard('lift', () => api.emergencyLift(reason.trim()).then(() => setReason('')))
            }
          >
            Lift emergency deny
          </button>
        </>
      ) : (
        <>
          <p className="hint">
            Stops every active run and makes every governed repository refuse all tools at its next call.
            Reversible.
          </p>
          <input
            aria-label="Reason for the emergency deny"
            placeholder="What happened? (8+ characters)"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
          <input
            aria-label="Type DENY ALL to confirm"
            placeholder="Type DENY ALL"
            value={phrase}
            onChange={(event) => setPhrase(event.target.value)}
          />
          <button
            type="button"
            className="danger"
            disabled={!ready || phrase !== 'DENY ALL'}
            onClick={() =>
              tower.guard('deny', () =>
                api.emergencyDeny(reason.trim()).then(() => {
                  setReason('')
                  setPhrase('')
                }),
              )
            }
          >
            Deny all agents
          </button>
        </>
      )}
    </div>
  )
}
