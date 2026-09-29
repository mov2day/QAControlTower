import type { VerificationReport } from '../types'

/**
 * Shows what OpenCode actually resolved after deployment, read back with
 * `opencode debug agent`, rather than what the Tower intended to write.
 */
export function EffectivePermissions({ report }: { report: VerificationReport }) {
  return (
    <section className="verification">
      <header>
        <h3>Effective permissions</h3>
        <span className={report.ok ? 'badge ok' : 'badge bad'}>
          {report.ok ? 'verified' : 'problems found'}
        </span>
      </header>
      <p className="hint">
        Read back from the OpenCode runtime after deployment. A rule resolving to
        <code> ask </code> would stall a headless run and fails verification.
      </p>

      {report.problems.length > 0 && (
        <ul className="problems">
          {report.problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      )}

      {report.agents.map((agent) => (
        <details key={agent.agentId} className="agent-report">
          <summary>
            <strong>{agent.agentId}</strong>
            <span className="tools">
              {Object.entries(agent.tools)
                .filter(([, enabled]) => enabled)
                .map(([tool]) => tool)
                .join(' · ') || 'no tools'}
            </span>
          </summary>
          <table>
            <thead>
              <tr>
                <th>Permission</th>
                <th>Pattern</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {agent.rules.map((rule, index) => (
                <tr key={`${rule.permission}-${rule.pattern}-${index}`} className={rule.action}>
                  <td>{rule.permission}</td>
                  <td>
                    <code>{rule.pattern}</code>
                  </td>
                  <td>{rule.action}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="hint">
            Rules resolve last-match-wins, so the final matching row is the one that applies.
          </p>
        </details>
      ))}
    </section>
  )
}
