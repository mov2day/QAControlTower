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
            <th>Rework rounds</th>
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
                <td data-label="Agent">{gate.agentId}</td>
                <td data-label="Enabled">
                  <input
                    type="checkbox"
                    aria-label={`Enable ${stage}`}
                    checked={gate.enabled}
                    onChange={(event) => update({ enabled: event.target.checked })}
                  />
                </td>
                <td data-label="Auto review">
                  <input
                    type="checkbox"
                    aria-label={`Auto review ${stage}`}
                    checked={gate.autoReview !== false}
                    onChange={(event) => update({ autoReview: event.target.checked })}
                  />
                </td>
                <td data-label="Human review">
                  <select
                    aria-label={`Review mode for ${stage}`}
                    value={gate.review}
                    onChange={(event) => update({ review: event.target.value as 'blocking' | 'off' })}
                  >
                    <option value="blocking">blocking</option>
                    <option value="off">off</option>
                  </select>
                </td>
                <td data-label="Rework rounds">
                  <input
                    type="number"
                    min={0}
                    max={5}
                    aria-label={`Rework rounds for ${stage}`}
                    placeholder={String(binding.budgets.maxReviewRounds ?? 2)}
                    value={binding.budgets.reviewRoundsByStage?.[stage] ?? ''}
                    onChange={(event) => {
                      const rest = { ...binding.budgets.reviewRoundsByStage }
                      if (event.target.value === '') delete rest[stage]
                      else rest[stage] = Math.max(0, Number(event.target.value))
                      patch({
                        budgets: {
                          ...binding.budgets,
                          reviewRoundsByStage: Object.keys(rest).length > 0 ? rest : undefined,
                        },
                      })
                    }}
                  />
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
          When rounds run out
          <select
            value={binding.budgets.onRoundsExhausted ?? ''}
            onChange={(event) =>
              patch({
                budgets: {
                  ...binding.budgets,
                  onRoundsExhausted: (event.target.value || undefined) as 'accept' | 'ask' | undefined,
                },
              })
            }
          >
            <option value="">Ask only at human gates</option>
            <option value="accept">Continue with findings recorded</option>
            <option value="ask">Stop and ask a person</option>
          </select>
        </label>
        <fieldset>
          <legend>Skip model review when every check passes</legend>
          {(['research', 'plan'] as const).map((stage) => (
            <label key={stage} className="inline">
              <input
                type="checkbox"
                aria-label={`Skip review of ${stage} when clean`}
                checked={binding.budgets.skipReviewWhenClean?.includes(stage) ?? false}
                onChange={(event) => {
                  const rest = (binding.budgets.skipReviewWhenClean ?? []).filter((entry) => entry !== stage)
                  const next = event.target.checked ? [...rest, stage] : rest
                  patch({
                    budgets: {
                      ...binding.budgets,
                      skipReviewWhenClean: next.length > 0 ? next : undefined,
                    },
                  })
                }}
              />
              {stage}
            </label>
          ))}
        </fieldset>
        <label>
          Token budget per run
          <input
            type="number"
            min={1000}
            step={1000}
            placeholder="none"
            value={binding.budgets.maxRunTokens ?? ''}
            onChange={(event) =>
              patch({
                budgets: {
                  ...binding.budgets,
                  maxRunTokens: event.target.value === '' ? undefined : Number(event.target.value),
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
