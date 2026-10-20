import { useState } from 'react'
import { api } from '../api'
import type { Tower } from '../hooks/useTower'
import type { Binding, Role } from '../types'

/** A revoked binding comes back only through a request and a second person's approval. */
export function ReinstatementPanel({ binding, role, tower }: { binding: Binding; role: Role; tower: Tower }) {
  const [reason, setReason] = useState('')
  const pending = binding.reinstatement ?? null
  const ready = reason.trim().length >= 8
  const canRequest = role === 'owner' || role === 'admin'

  return (
    <section className="panel reinstatement">
      <h3>Reinstatement</h3>
      {(binding.revocationHistory ?? []).length > 0 && (
        <p className="hint">Previously revoked and reinstated {binding.revocationHistory!.length} time(s).</p>
      )}
      {pending ? (
        <>
          <p>
            <strong>{pending.requestedBy}</strong> asked to reinstate this binding: {pending.reason}
          </p>
          <input
            aria-label="Approval note"
            placeholder="Approval note (8+ characters)"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
          {role === 'admin' && (
            <button
              type="button"
              className="primary"
              disabled={!ready}
              onClick={() =>
                tower.guard('approve', () => api.approveReinstatement(binding.id, reason.trim()))
              }
            >
              Approve reinstatement
            </button>
          )}
          {canRequest && (
            <button
              type="button"
              onClick={() => tower.guard('cancel', () => api.cancelReinstatement(binding.id))}
            >
              Withdraw request
            </button>
          )}
          <p className="hint">
            Approval returns it to draft. It enforces nothing until it is published and verified again.
          </p>
        </>
      ) : canRequest ? (
        <>
          <input
            aria-label="Reason to reinstate"
            placeholder="Why is it safe to bring this back? (8+ characters)"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
          <button
            type="button"
            disabled={!ready}
            onClick={() =>
              tower.guard('request', () =>
                api.requestReinstatement(binding.id, reason.trim()).then(() => setReason('')),
              )
            }
          >
            Request reinstatement
          </button>
        </>
      ) : (
        <p className="hint">Only an owner or admin can request reinstatement.</p>
      )}
    </section>
  )
}
