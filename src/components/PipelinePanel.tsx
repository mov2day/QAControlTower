import { STAGES, type Binding, type ProviderModel } from '../types'

interface Props {
  binding: Binding
  models: ProviderModel[]
  patch: (changes: Partial<Binding>) => unknown
}

/** Stage order, review gates, models and budgets. */
export function PipelinePanel({ binding, models, patch }: Props) {
  return (
    <section className="panel">
      <h3>Pipeline and review gates</h3>
      <p className="hint">
        A blocking gate pauses the pipeline between stages. Sessions themselves are never interrupted, so a
        run cannot stall waiting for an in-session prompt.
      </p>
      <table className="pipeline">
        <thead>
          <tr>
            <th>Stage</th>
            <th>Agent</th>
            <th>Enabled</th>
            <th>Auto review</th>
            <th>Human review</th>
          </tr>
        </thead>
        <tbody>
          {STAGES.map((stage) => {
            const gate = binding.pipeline.find((entry) => entry.stage === stage)
            if (!gate) return null
            const update = (changes: Partial<typeof gate>) =>
              patch({
                pipeline: binding.pipeline.map((entry) =>
                  entry.stage === stage ? { ...entry, ...changes } : entry,
                ),
              })
            return (
              <tr key={stage}>
                <td>{stage}</td>
                <td>{gate.agentId}</td>
                <td>
                  <input
                    type="checkbox"
                    aria-label={`Enable ${stage}`}
                    checked={gate.enabled}
                    onChange={(event) => update({ enabled: event.target.checked })}
                  />
                </td>
                <td>
                  <input
                    type="checkbox"
                    aria-label={`Auto review ${stage}`}
                    checked={gate.autoReview !== false}
                    onChange={(event) => update({ autoReview: event.target.checked })}
                  />
                </td>
                <td>
                  <select
                    aria-label={`Review mode for ${stage}`}
                    value={gate.review}
                    onChange={(event) => update({ review: event.target.value as 'blocking' | 'off' })}
                  >
                    <option value="blocking">blocking</option>
                    <option value="off">off</option>
                  </select>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>

      <div className="row budgets">
        <label>
          Budget (minutes)
          <input
            type="number"
            min={1}
            value={binding.budgets.maxRunMinutes}
            onChange={(event) =>
              patch({
                budgets: {
                  ...binding.budgets,
                  maxRunMinutes: Number(event.target.value),
                },
              })
            }
          />
        </label>
        <label>
          Repair attempts
          <input
            type="number"
            min={0}
            max={5}
            value={binding.budgets.maxRepairAttempts}
            onChange={(event) =>
              patch({
                budgets: {
                  ...binding.budgets,
                  maxRepairAttempts: Math.max(0, Number(event.target.value)),
                },
              })
            }
          />
        </label>
        <label>
          Review rounds
          <input
            type="number"
            min={0}
            max={5}
            value={binding.budgets.maxReviewRounds ?? 2}
            onChange={(event) =>
              patch({
                budgets: {
                  ...binding.budgets,
                  maxReviewRounds: Math.max(0, Number(event.target.value)),
                },
              })
            }
          />
        </label>
        <label>
          Default model
          <select
            value={binding.defaultModel ?? ''}
            onChange={(event) => patch({ defaultModel: event.target.value || null })}
          >
            <option value="">Select a model</option>
            {models.map((model) => (
              <option key={model.id} value={model.id}>
                {model.id}
              </option>
            ))}
          </select>
        </label>
      </div>
    </section>
  )
}
