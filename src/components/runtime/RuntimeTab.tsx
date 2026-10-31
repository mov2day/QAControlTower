import { useRuntimes } from '../../hooks/useRuntimes'
import { RUNTIME_NAMES, viewOf } from '../../lib/runtimes'
import type { Binding } from '../../types'
import { CodexTrustCard } from './CodexTrustCard'
import { GuaranteesPanel } from './GuaranteesPanel'
import { ReadinessChecks } from './ReadinessChecks'

/** The repository's runtime: whether it is ready here, what it guarantees, and Codex trust when it applies. */
export function RuntimeTab({ binding }: { binding: Binding }) {
  const { data, error, checking, refresh } = useRuntimes()
  const runtime = binding.runtime ?? 'opencode'
  const view = viewOf(data?.runtimes, runtime)
  return (
    <>
      <section className="panel" aria-labelledby="runtime-ready-heading">
        <h3 id="runtime-ready-heading">{RUNTIME_NAMES[runtime]} on this machine</h3>
        {error && <p className="banner error">{error}</p>}
        {!data && !error && <p className="hint">Asking {RUNTIME_NAMES[runtime]}…</p>}
        {view && <ReadinessChecks checks={view.readiness} checking={checking} onCheckAgain={refresh} />}
      </section>
      {runtime === 'codex' && <CodexTrustCard binding={binding} />}
      {view && <GuaranteesPanel view={view} required={binding.requiredGuarantees ?? []} />}
    </>
  )
}
