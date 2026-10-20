import { useEffect, useState } from 'react'
import { api } from '../api'
import type { AuditVerification } from '../types'

/** Says whether the stored audit log still matches its hash chain. */
export function AuditIntegrity({ refreshKey }: { refreshKey: number }) {
  const [integrity, setIntegrity] = useState<AuditVerification | null>(null)

  useEffect(() => {
    void api
      .auditVerify()
      .then(setIntegrity)
      .catch(() => setIntegrity(null))
  }, [refreshKey])

  if (!integrity) return null
  return (
    <p className={integrity.ok ? 'integrity ok' : 'integrity bad'} role="status">
      {integrity.ok
        ? `Log verified (${integrity.checked} events)`
        : `Log was altered: ${integrity.problems[0]}`}
    </p>
  )
}
