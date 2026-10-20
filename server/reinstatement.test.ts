import { describe, expect, it } from 'vitest'
import type { Binding } from '../src/types.js'
import { approveReinstatement, cancelReinstatement, requestReinstatement } from './reinstatement.js'

const alice = { id: 'a', label: 'alice (owner)' }
const root = { id: 'r', label: 'root (admin)' }
const other = { id: 'o', label: 'olive (admin)' }

const revoked = (): Binding =>
  ({
    status: 'revoked',
    revocation: { reason: 'bad skill', at: 't0' },
    publishedAt: 't0',
  }) as unknown as Binding

describe('reinstatement', () => {
  it('only a revoked binding can be reinstated, and only one request at a time', () => {
    expect(() => requestReinstatement({ status: 'published' } as Binding, alice, 'because')).toThrow(
      /revoked/,
    )
    const binding = revoked()
    requestReinstatement(binding, alice, 'fixed the skill')
    expect(() => requestReinstatement(binding, alice, 'again')).toThrow(/already/)
  })

  it('needs a request before it can be approved', () => {
    expect(() => approveReinstatement(revoked(), root, 2)).toThrow(/no reinstatement request/)
  })

  it('returns the binding to draft, keeps the history and requires a fresh publish', () => {
    const binding = revoked()
    requestReinstatement(binding, alice, 'fixed the skill')
    const approval = approveReinstatement(binding, root, 2, new Date('2026-03-01T00:00:00Z'))
    expect(approval).toEqual({ approvedBy: 'root (admin)', selfApproved: false })
    expect(binding).toMatchObject({
      status: 'draft',
      revocation: null,
      reinstatement: null,
      publishedAt: null,
    })
    expect(binding.revocationHistory).toEqual([
      {
        reason: 'bad skill',
        at: 't0',
        reinstatedAt: '2026-03-01T00:00:00.000Z',
        requestedBy: 'alice (owner)',
        approvedBy: 'root (admin)',
        reinstatementReason: 'fixed the skill',
      },
    ])
  })

  it('refuses self-approval when another admin exists, allows it for the only admin', () => {
    const binding = revoked()
    requestReinstatement(binding, root, 'urgent')
    expect(() => approveReinstatement(binding, root, 2)).toThrow(/different admin/)
    expect(approveReinstatement(binding, other, 2).selfApproved).toBe(false)

    const solo = revoked()
    requestReinstatement(solo, root, 'urgent')
    expect(approveReinstatement(solo, root, 1).selfApproved).toBe(true)
  })

  it('can withdraw a request', () => {
    const binding = revoked()
    expect(() => cancelReinstatement(binding)).toThrow()
    requestReinstatement(binding, alice, 'x'.repeat(10))
    cancelReinstatement(binding)
    expect(binding.reinstatement).toBeNull()
  })
})
