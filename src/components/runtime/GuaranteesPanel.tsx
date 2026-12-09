import { evidenceLine, LEVEL_LABEL, LEVEL_MEANING, RUNTIME_NAMES } from '../../lib/runtimes'
import type { GuaranteeView, RuntimeView } from '../../types'

function Level({ guarantee }: { guarantee: GuaranteeView }) {
  return (
    <span
      className={`level ${guarantee.level}`}
      title={evidenceLine(guarantee) || LEVEL_MEANING[guarantee.level]}
    >
      {LEVEL_LABEL[guarantee.level]}
    </span>
  )
}

/**
 * What this runtime backs, per guarantee and launch path, read from the Tower's capability table. Only a
 * guarantee a behavioural test passed for here is called enforced; the evidence opens under each row.
 */
export function GuaranteesPanel({ view, required = [] }: { view: RuntimeView; required?: string[] }) {
  const name = RUNTIME_NAMES[view.id]
  return (
    <section className="panel guarantees" aria-labelledby="guarantees-heading">
      <h3 id="guarantees-heading">What {name} guarantees here</h3>
      <p className="hint">
        <strong>Enforced</strong>: {LEVEL_MEANING.verified} <strong>Configured</strong>:{' '}
        {LEVEL_MEANING.configured}
        {view.launch?.version
          ? ` Levels are for ${name} ${view.launch.version} on ${view.launch.platform}.`
          : ''}
      </p>
      <table className="guarantee-table">
        <thead>
          <tr>
            <th scope="col">Guarantee</th>
            <th scope="col">Tower-driven runs</th>
            <th scope="col">Sessions you start</th>
          </tr>
        </thead>
        <tbody>
          {view.guarantees.tower.map((tower, index) => {
            const manual = view.guarantees.manual[index]
            return (
              <tr key={tower.id} className={required.includes(tower.id) ? 'required' : undefined}>
                <th scope="row">
                  <details>
                    <summary>
                      <span className="guarantee-id">{tower.id}</span> {tower.title}
                      {required.includes(tower.id) && <span className="badge warn">required</span>}
                    </summary>
                    <dl className="evidence">
                      <dt>Tower-driven</dt>
                      <dd>{evidenceLine(tower) || 'No evidence recorded.'}</dd>
                      <dt>Sessions you start</dt>
                      <dd>{evidenceLine(manual) || 'No evidence recorded.'}</dd>
                    </dl>
                  </details>
                </th>
                <td>
                  <Level guarantee={tower} />
                </td>
                <td>
                  <Level guarantee={manual} />
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {view.limits.length > 0 && (
        <>
          <h4>What can still happen</h4>
          <ul className="limits">
            {view.limits.map((limit) => (
              <li key={limit}>{limit}</li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}
