import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'
import type { RuntimesResponse } from '../types'

// Asking each runtime for its version and sign-in starts processes, so one answer is shared by every screen.
let shared: Promise<RuntimesResponse> | null = null

/** What each runtime can back on this machine, with `refresh` to ask again after the person fixed something. */
export function useRuntimes() {
  const [data, setData] = useState<RuntimesResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)

  const load = useCallback((force: boolean) => {
    if (force || !shared) shared = api.runtimes()
    const pending = shared
    setChecking(true)
    pending
      .then((next) => {
        setData(next)
        setError(null)
      })
      .catch((caught: unknown) => {
        if (shared === pending) shared = null
        setError(caught instanceof Error ? caught.message : 'The runtimes could not be checked.')
      })
      .finally(() => setChecking(false))
  }, [])

  useEffect(() => load(false), [load])
  return { data, error, checking, refresh: () => load(true) }
}
