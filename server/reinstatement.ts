import type { Binding, ReinstatementRequest } from '../src/types.js'
import type { Actor } from './instructions.js'

/** Revocation is reversible, but only by a request one person makes and a different admin approves. */
export function requestReinstatement(
  binding: Binding,
  requester: Actor,
  reason: string,
  now = new Date(),
): ReinstatementRequest {
  if (binding.status !== 'revoked') throw new Error('Only a revoked binding can be reinstated.')
  if (binding.reinstatement) throw new Error('A reinstatement request is already waiting for approval.')
  binding.reinstatement = {
    requestedBy: requester.label,
    requestedById: requester.id,
    reason,
    at: now.toISOString(),
  }
  return binding.reinstatement
}

export interface Approval {
  approvedBy: string
  /** True when the only admin approved their own request, which the audit trail must say. */
  selfApproved: boolean
}

/**
 * Returns the binding to draft. It still has to be published (and so verified) before it enforces
 * or runs anything again, and the in-repo policy stays revoked until then.
 */
export function approveReinstatement(
  binding: Binding,
  approver: Actor,
  adminCount: number,
  now = new Date(),
): Approval {
  const request = binding.reinstatement
  if (binding.status !== 'revoked' || !request)
    throw new Error('There is no reinstatement request to approve.')
  const selfApproved = request.requestedById === approver.id
  if (selfApproved && adminCount > 1) {
    throw new Error('A different admin must approve this reinstatement: you requested it.')
  }
  binding.revocationHistory = [
    ...(binding.revocationHistory ?? []),
    {
      reason: binding.revocation?.reason ?? '',
      at: binding.revocation?.at ?? '',
      reinstatedAt: now.toISOString(),
      requestedBy: request.requestedBy,
      approvedBy: approver.label,
      reinstatementReason: request.reason,
    },
  ]
  binding.status = 'draft'
  binding.revocation = null
  binding.reinstatement = null
  binding.publishedAt = null
  binding.updatedAt = now.toISOString()
  return { approvedBy: approver.label, selfApproved }
}

export function cancelReinstatement(binding: Binding) {
  if (!binding.reinstatement) throw new Error('There is no reinstatement request to cancel.')
  binding.reinstatement = null
}
