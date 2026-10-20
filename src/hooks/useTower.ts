import { useCallback, useEffect, useRef, useState } from 'react'
import { api, AuthError } from '../api'
import type { Binding, Repository, TowerState } from '../types'

const EMPTY: TowerState = { bindings: [], runs: [], audit: [], settings: { repositoryRoots: [] } }

/** Polls the Tower, and funnels every mutation through one error/busy channel. */
export function useTower(onSignOut: (reason?: string) => void) {
  const [state, setState] = useState<TowerState>(EMPTY)
  const [repositories, setRepositories] = useState<Repository[]>([])
  const [repositoriesLoaded, setRepositoriesLoaded] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const saves = useRef<Promise<unknown>>(Promise.resolve())
  const pendingSaves = useRef(0)

  const refresh = useCallback(async () => {
    try {
      const next = await api.state()
      if (pendingSaves.current === 0) setState(next)
    } catch (caught) {
      if (caught instanceof AuthError) return onSignOut('Your token is no longer valid. Sign in again.')
      setError(caught instanceof Error ? caught.message : 'Cannot reach the Control Tower API.')
    }
  }, [onSignOut])

  useEffect(() => {
    void refresh()
    void api
      .repositories()
      .then(setRepositories)
      .catch(() => undefined)
      .finally(() => setRepositoriesLoaded(true))
    const timer = setInterval(refresh, 2000)
    return () => clearInterval(timer)
  }, [refresh])

  const guard = useCallback(
    async (label: string, action: () => Promise<unknown>) => {
      setBusy(label)
      setError(null)
      try {
        await action()
        await refresh()
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : 'Request failed.')
      } finally {
        setBusy(null)
      }
    },
    [refresh],
  )

  const patchBinding = useCallback(
    (bindingId: string, changes: Partial<Binding>) => {
      // Applied locally first so the next edit builds on this one, not on stale server state.
      setState((current) => ({
        ...current,
        bindings: current.bindings.map((entry) =>
          entry.id === bindingId ? { ...entry, ...changes } : entry,
        ),
      }))
      return guard('save', () => {
        pendingSaves.current += 1
        const save = saves.current
          .catch(() => undefined)
          .then(() => api.saveBinding(bindingId, changes))
          .finally(() => {
            pendingSaves.current -= 1
          })
        saves.current = save
        return save
      })
    },
    [guard],
  )

  return { state, repositories, repositoriesLoaded, busy, error, guard, patchBinding, refresh }
}

export type Tower = ReturnType<typeof useTower>
