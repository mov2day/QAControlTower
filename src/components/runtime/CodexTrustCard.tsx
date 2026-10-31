import { useCallback, useEffect, useState } from 'react'
import { api } from '../../api'
import type { Binding, LaunchContext } from '../../types'

/**
 * Codex ignores a repository's `.codex/` folder until the person trusts the project, so the Tower's files do
 * nothing in sessions a person starts until then. Trusting is the person's step: the Tower shows how and checks
 * again, and never writes the person's Codex configuration.
 */
export function CodexTrustCard({ binding }: { binding: Binding }) {
  const published = binding.lastDeployment?.verification.launch?.trust ?? 'unknown'
  const [launch, setLaunch] = useState<LaunchContext | null>(null)
  const [checking, setChecking] = useState(false)
  const [failed, setFailed] = useState(false)

  const check = useCallback(() => {
    setChecking(true)
    api
      .launch(binding.id)
      .then((result) => {
        setLaunch(result.launch)
        setFailed(result.launch === null)
      })
      .catch(() => setFailed(true))
      .finally(() => setChecking(false))
  }, [binding.id])

  useEffect(() => check(), [check])

  const trust = launch?.trust ?? published
  const entry = `[projects."${binding.repositoryPath}"]\ntrust_level = "trusted"`
  return (
    <section className={`panel trust-card ${trust}`} aria-labelledby="trust-heading">
      <h3 id="trust-heading">Codex project trust</h3>
      {trust === 'trusted' ? (
        <p>
          <span className="badge ok">Trusted</span> Codex loads this repository’s <code>.codex/</code> folder
          in sessions you start, so the Tower’s settings apply there.
        </p>
      ) : (
        <>
          <p>
            <span className={trust === 'untrusted' ? 'badge bad' : 'badge warn'}>
              {trust === 'untrusted' ? 'Not trusted' : 'Not known'}
            </span>{' '}
            {trust === 'untrusted'
              ? 'Codex ignores this repository’s .codex/ folder until you trust the project, so the Tower’s settings are not enforced in sessions you start.'
              : 'Codex did not say whether it trusts this project. Until it does, assume the Tower’s settings do not apply in sessions you start.'}{' '}
            Tower-driven runs do not depend on it.
          </p>
          <ol className="steps">
            <li>
              Open the repository in Codex (<code className="command">codex</code> in a terminal there, or the
              Codex app) and accept the prompt to trust it, or
            </li>
            <li>
              add this entry to your own <code>~/.codex/config.toml</code>:
              <pre className="command">{entry}</pre>
            </li>
          </ol>
          <p className="hint">
            The Tower does not change your Codex configuration; trusting the project is your step.
          </p>
        </>
      )}
      {failed && (
        <p className="hint">Codex could not be asked just now; the state shown is from the last publish.</p>
      )}
      <button type="button" className="quiet" onClick={check} disabled={checking} aria-busy={checking}>
        {checking ? 'Checking…' : 'Check again'}
      </button>
    </section>
  )
}
