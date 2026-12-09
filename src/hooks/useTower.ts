import { useCallback, useEffect, useRef, useState } from 'react'
import { api, AuthError } from '../api'
import type { Binding, Repository, RuntimeId, TowerState } from '../types'

const EMPTY: TowerState = { bindings: [], runs: [], audit: [], settings: { repositoryRoots: [] } }

/** Polls the Tower, and funnels every mutation through one error/busy channel. */
export function useTower(onSignOut: (reason?: string) => void) {
  const [state, setState] = useState<TowerState>(EMPTY)
  const [repositories, setRepositories] = useState<Repository[]>([])
  const [repositoriesLoaded, setRepositoriesLoaded] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  // The repository whose binding is being created, so the click shows at once instead of after the request.
  const [opening, setOpening] = useState<Repository | null>(null)
  const [error, setError] = useState<string | null>(null)
  const saves = useRef<Promise<unknown>>(Promise.resolve())
  const pendingSaves = useRef(0)
  // Bumped when a binding is added locally, so a poll that started before it cannot drop it again.
  const generation = useRef(0)

  const refresh = useCallback(async () => {
    try {
      const started = generation.current
      const next = await api.state()
      if (pendingSaves.current === 0 && started === generation.current) setState(next)
      setLoaded(true)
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

  /** Creates the binding and adds it to local state, so the caller can navigate straight to a full page. */
  const openRepository = useCallback(
    async (repository: Repository, runtime: RuntimeId = 'opencode'): Promise<Binding | null> => {
      setOpening(repository)
      setBusy('open')
      setError(null)
      try {
        const created = await api.createBinding(repository, runtime)
        generation.current += 1
        setState((current) =>
          current.bindings.some((entry) => entry.id === created.id)
            ? current
            : { ...current, bindings: [...current.bindings, created] },
        )
        return created
      } catch (caught) {
        if (caught instanceof AuthError) onSignOut('Your token is no longer valid. Sign in again.')
        else setError(caught instanceof Error ? caught.message : 'Request failed.')
        return null
      } finally {
        setOpening(null)
        setBusy(null)
      }
    },
    [onSignOut],
  )

  return {
    state,
    loaded,
    repositories,
    repositoriesLoaded,
    busy,
    error,
    opening,
    guard,
    openRepository,
    patchBinding,
    refresh,
  }
}

export type Tower = ReturnType<typeof useTower>
