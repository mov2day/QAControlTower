import { useCallback, useEffect, useState } from 'react'
import { api } from '../../api'
import type { Binding, LaunchContext } from '../../types'

/**
 * Readback uses the Tower's Codex home; it cannot determine trust in the person's separate Codex home.
 * Trusting a project for a personal session remains the person's step.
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
      <p className="hint">
        This check uses the Tower’s Codex home. Your Codex app or terminal may use a different home, so check
        trust there separately.
      </p>
      {trust === 'trusted' ? (
        <p>
          <span className="badge ok">Trusted in Tower home</span> This readback loads the repository’s{' '}
          <code>.codex/</code> folder. It does not establish the trust or settings of your personal sessions.
        </p>
      ) : (
        <>
          <p>
            <span className={trust === 'untrusted' ? 'badge bad' : 'badge warn'}>
              {trust === 'untrusted' ? 'Not trusted' : 'Not known'}
            </span>{' '}
            {trust === 'untrusted'
              ? 'This readback did not load the repository’s .codex/ folder because the project is not trusted in the Tower’s Codex home.'
              : 'Codex did not report the project’s trust state for this readback.'}{' '}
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
