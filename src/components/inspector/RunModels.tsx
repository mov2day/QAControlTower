import type { StageRun } from '../../types'
import { STAGE_LABEL } from '../../lib/trace'

/** Only runtime-reported models are presented as observations; older runs may have none. */
export function RunModels({ stages }: { stages: StageRun[] }) {
  const recorded = stages.filter(
    (stage) => stage.startedAt || (stage.autoReviews ?? []).some((r) => !r.skipped),
  )
  if (recorded.length === 0) return null
  const mismatches = recorded.reduce((count, stage) => {
    const stageMismatch =
      stage.observedModel && stage.requestedModel && stage.observedModel !== stage.requestedModel
    const reviewMismatches = (stage.autoReviews ?? []).filter(
      (review) =>
        !review.skipped && review.model && review.observedModels?.some((model) => model !== review.model),
    ).length
    return count + Number(Boolean(stageMismatch)) + reviewMismatches
  }, 0)
  return (
    <details className="run-models">
      <summary>
        Stage and review models {mismatches > 0 && <strong>· {mismatches} differ from request</strong>}
      </summary>
      <ul>
        {recorded
          .flatMap((stage) => [
            ...(stage.startedAt
              ? [
                  {
                    key: `${stage.stage}-stage`,
                    label: STAGE_LABEL[stage.stage],
                    observed: stage.observedModel ? [stage.observedModel] : [],
                    requested: stage.requestedModel,
                  },
                ]
              : []),
            ...(stage.autoReviews ?? [])
              .filter((review) => !review.skipped)
              .map((review) => ({
                key: `${stage.stage}-review-${review.round}`,
                label: `${STAGE_LABEL[stage.stage]} review ${review.round}`,
                observed: review.observedModels ?? [],
                requested: review.model,
              })),
          ])
          .map((row) => (
            <li key={row.key}>
              <span>{row.label}</span>
              <span>
                <code>{row.observed.join(', ') || 'not reported'}</code>
                {row.requested && (
                  <>
                    {' '}
                    · requested <code>{row.requested}</code>
                  </>
                )}
                {row.requested && row.observed.some((model) => model !== row.requested) && (
                  <strong> · differs from request</strong>
                )}
              </span>
            </li>
          ))}
      </ul>
      <p>Reported models are from the runtime response. Earlier attempts are in Run records.</p>
    </details>
  )
}
