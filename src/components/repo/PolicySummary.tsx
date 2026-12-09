import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { repoPath, type PolicySection } from '../../lib/readiness'
import { RUNTIME_NAMES } from '../../lib/runtimes'
import { DEFAULT_OFFLINE, STAGES, type AgentConfig, type Binding, type PatternPolicy } from '../../types'

/** "tests/** and 2 more", or the fallback when the list is empty. */
function some(items: string[], empty: string, limit = 2): ReactNode {
  if (items.length === 0) return empty
  const head = items.slice(0, limit)
  return (
    <>
      {head.map((item, index) => (
        <span key={item}>
          {index > 0 && ', '}
          <code>{item}</code>
        </span>
      ))}
      {items.length > limit && ` and ${items.length - limit} more`}
    </>
  )
}

/** What one kind of access comes to, e.g. "only tests/**" or "anything except 3 patterns". */
function reach(policy: PatternPolicy, nothing: string): ReactNode {
  if (policy.default === 'deny')
    return policy.allow.length === 0 ? nothing : <>only {some(policy.allow, '')}</>
  return policy.deny.length === 0 ? (
    'anything'
  ) : (
    <>
      anything except {policy.deny.length} {policy.deny.length === 1 ? 'pattern' : 'patterns'}
    </>
  )
}

const staged = (binding: Binding): AgentConfig[] => {
  const ids = binding.pipeline.filter((gate) => gate.enabled).map((gate) => gate.agentId)
  return binding.agents.filter((agent) => ids.includes(agent.id))
}

function Row({
  title,
  edit,
  children,
}: {
  title: string
  edit?: { to: string; label: string }
  children: ReactNode
}) {
  return (
    <div className="summary-row">
      <dt>{title}</dt>
      <dd>{children}</dd>
      {edit && (
        <Link className="summary-edit" to={edit.to} aria-label={edit.label}>
          Edit
        </Link>
      )}
    </div>
  )
}

/**
 * The policy in plain words, short enough to read before publishing. With `editable` each block links to
 * the section that changes it.
 */
export function PolicySummary({ binding, editable = false }: { binding: Binding; editable?: boolean }) {
  const edit = (section: PolicySection, label: string) =>
    editable ? { to: repoPath.policy(binding.id, section), label: `Edit ${label}` } : undefined
  const baseline = binding.baseline ?? { denyRead: [], denyEdit: [], denyCommands: [] }
  const offline = { ...DEFAULT_OFFLINE, ...binding.offline }
  const budgets = binding.budgets
  const mounted = new Set(binding.agents.flatMap((agent) => agent.skills))
  const revoked = binding.revokedSkills ?? []
  const servers = binding.mcpAccess ?? []
  const reviewed = binding.pipeline.some((gate) => gate.enabled && gate.autoReview !== false)
  const reviewer = binding.agents.find((agent) => agent.id === 'reviewer')
  return (
    <dl className="policy-summary">
      <Row title="Pipeline" edit={edit('pipeline', 'pipeline and review')}>
        <ol className="stage-flow">
          {STAGES.map((stage) => {
            const gate = binding.pipeline.find((entry) => entry.stage === stage)
            if (!gate) return null
            return (
              <li key={stage} className={gate.enabled ? '' : 'off'}>
                <b>{stage}</b>
                <small>
                  {!gate.enabled
                    ? 'skipped'
                    : gate.review === 'blocking'
                      ? gate.autoReview !== false
                        ? 'model, then a person'
                        : 'a person approves'
                      : gate.autoReview !== false
                        ? 'model review'
                        : 'no review'}
                </small>
              </li>
            )
          })}
        </ol>
        <p>
          Up to {budgets.maxRunMinutes} min per run, {budgets.maxRepairAttempts} repair{' '}
          {budgets.maxRepairAttempts === 1 ? 'attempt' : 'attempts'}, {budgets.maxReviewRounds ?? 2} review
          rounds{budgets.maxRunTokens ? `, ${budgets.maxRunTokens.toLocaleString()} tokens` : ''}.
          {binding.reviewPolicy.assertionChanges && ' A changed test assertion always goes to a person.'}
          {binding.reviewPolicy.sensitivePaths.length > 0 &&
            ` So does a change under ${binding.reviewPolicy.sensitivePaths.length} sensitive ${
              binding.reviewPolicy.sensitivePaths.length === 1 ? 'path' : 'paths'
            }.`}
        </p>
        {reviewed &&
          (reviewer?.model ? (
            <p>
              Model reviews are done by <code>{reviewer.model}</code>.
            </p>
          ) : (
            <p className="summary-problem">
              No model is chosen for the Reviewer agent, so publishing will be refused. Choose one under
              Agents.
            </p>
          ))}
      </Row>
      <Row title="No agent may" edit={edit('access', 'access for every agent')}>
        {baseline.denyRead.length + baseline.denyEdit.length + baseline.denyCommands.length === 0 ? (
          <p>Nothing is blocked for every agent beyond the Tower's built-in protections.</p>
        ) : (
          <ul className="plain">
            {baseline.denyRead.length > 0 && <li>read {some(baseline.denyRead, '')}</li>}
            {baseline.denyEdit.length > 0 && <li>change {some(baseline.denyEdit, '')}</li>}
            {baseline.denyCommands.length > 0 && <li>run {some(baseline.denyCommands, '')}</li>}
          </ul>
        )}
      </Row>
      <Row title="Agents" edit={edit('agents', 'agents')}>
        <ul className="agent-digest">
          {staged(binding).map((agent) => (
            <li key={agent.id}>
              <b>{agent.name}</b>
              <span>
                edits {reach(agent.authority.edit, 'nothing')}; runs{' '}
                {reach(agent.authority.bash, 'no commands')}
                {agent.skills.length > 0 &&
                  `; ${agent.skills.length} ${agent.skills.length === 1 ? 'skill' : 'skills'}`}
              </span>
              <small>{(agent.model ?? binding.defaultModel)?.split('/').pop() ?? 'runtime default'}</small>
            </li>
          ))}
        </ul>
      </Row>
      <Row title="Skills and tools" edit={edit('skills', 'skills and tools')}>
        <p>
          {mounted.size} {mounted.size === 1 ? 'skill' : 'skills'} mounted
          {revoked.length > 0 && `, ${revoked.length} revoked`}
          {servers.length > 0
            ? `, ${servers.length} MCP ${servers.length === 1 ? 'server' : 'servers'} reachable`
            : ', no MCP server reachable'}
          .
        </p>
      </Row>
      <Row title="Runtime" edit={edit('runtime', 'runtime')}>
        <p>
          {RUNTIME_NAMES[binding.runtime ?? 'opencode']}.{' '}
          {offline.mode === 'grace'
            ? `If the Tower goes offline the same policy holds for ${offline.graceMinutes} more minutes, then every tool is denied.`
            : 'If the Tower goes offline every tool is denied when the signed policy expires.'}
        </p>
      </Row>
    </dl>
  )
}
