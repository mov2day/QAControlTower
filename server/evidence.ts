import type { AuditEvent, Binding, Run, TowerState } from '../src/types.js'
import { verifyAuditChain } from './audit.js'
import { canonicalJson, sha256 } from './hash.js'

export interface EvidenceBundle {
  schema: 1
  generatedAt: string
  run: Pick<Run, 'id' | 'task' | 'status' | 'startedAt' | 'endedAt' | 'escalation' | 'repairs'> & {
    repositoryName: string
    repositoryPath: string
  }
  policy: {
    bindingId: string
    version: number
    compilerVersion: number | null
    deployedAt: string | null
    /** Content hash of each agent's system instruction as deployed. */
    instructions: { agentId: string; hash: string }[]
    /** Skills mounted at deploy time, with their content hashes. */
    skills: { id: string; hash: string }[]
    verificationOk: boolean | null
  }
  stages: Run['stages']
  /** Audit events for this run, oldest first. */
  audit: AuditEvent[]
  auditChainIntact: boolean
  /** SHA-256 over everything above; changes if any part of the bundle is altered. */
  integrity: { algorithm: 'sha256'; digest: string }
}

/** Assembles the exportable record of one run: what ran, under which policy, and what happened. */
export function buildEvidence(state: TowerState, runId: string, now = new Date()): EvidenceBundle | null {
  const run = state.runs.find((entry) => entry.id === runId)
  if (!run) return null
  const binding: Binding | undefined = state.bindings.find((entry) => entry.id === run.bindingId)
  const deployment = binding?.lastDeployment ?? null

  const body = {
    schema: 1 as const,
    generatedAt: now.toISOString(),
    run: {
      id: run.id,
      task: run.task,
      status: run.status,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      escalation: run.escalation,
      repairs: run.repairs,
      repositoryName: run.repositoryName,
      repositoryPath: run.repositoryPath,
    },
    policy: {
      bindingId: run.bindingId,
      version: run.policyVersion,
      compilerVersion: deployment?.compilerVersion ?? null,
      deployedAt: deployment?.deployedAt ?? null,
      instructions: deployment?.instructions ?? [],
      skills: deployment?.skills ?? [],
      verificationOk: deployment?.verification.ok ?? null,
    },
    stages: run.stages,
    audit: state.audit.filter((event) => event.runId === runId).reverse(),
    auditChainIntact: verifyAuditChain(state.audit).ok,
  }
  return { ...body, integrity: { algorithm: 'sha256', digest: sha256(canonicalJson(body)) } }
}

/** Recomputes the digest, for a reviewer checking a bundle they were handed. */
export function verifyEvidence(bundle: EvidenceBundle): boolean {
  const { integrity, ...body } = bundle
  return sha256(canonicalJson(body)) === integrity.digest
}

const fence = (text: string) => (text ? `\n\`\`\`\n${text.replace(/```/g, '`​``')}\n\`\`\`\n` : ' _none_\n')

export function evidenceMarkdown(bundle: EvidenceBundle): string {
  const { run, policy } = bundle
  const lines = [
    `# Run evidence: ${run.id}`,
    '',
    `- Repository: ${run.repositoryName}`,
    `- Task: ${run.task}`,
    `- Status: **${run.status}**${run.escalation ? ` (escalated: ${run.escalation.reason} at ${run.escalation.stage})` : ''}`,
    `- Started: ${run.startedAt}   Ended: ${run.endedAt ?? 'still running'}`,
    `- Policy: v${policy.version}, compiler ${policy.compilerVersion ?? 'unknown'}, deployed ${policy.deployedAt ?? 'unknown'}, verification ${policy.verificationOk === null ? 'unknown' : policy.verificationOk ? 'ok' : 'FAILED'}`,
    `- Skills mounted: ${policy.skills.map((skill) => `${skill.id} (${skill.hash.slice(0, 12)})`).join(', ') || 'none'}`,
    `- Instructions: ${policy.instructions.map((entry) => `${entry.agentId} ${entry.hash.slice(0, 12)}`).join(', ') || 'none recorded'}`,
    `- Audit chain intact: ${bundle.auditChainIntact ? 'yes' : '**NO**'}`,
    `- Bundle integrity: sha256 ${bundle.integrity.digest}`,
    '',
  ]
  for (const stage of bundle.stages) {
    lines.push(`## ${stage.stage} (${stage.agentId}) — ${stage.status}`, '')
    if (stage.error) lines.push(`Error: ${stage.error}`, '')
    lines.push(`Output:${fence(stage.output)}`)
    lines.push(`Changed files: ${(stage.changedFiles ?? []).join(', ') || 'none'}`, '')
    if (stage.diff) lines.push(`Diff:${fence(stage.diff)}`)
    if (stage.commands.length > 0) {
      lines.push('Commands:')
      for (const command of stage.commands)
        lines.push(`- \`${command.command}\` → exit ${command.exit ?? 'unknown'}`)
      lines.push('')
    }
    if (stage.denials.length > 0) {
      lines.push('Policy denials:')
      for (const denial of stage.denials)
        lines.push(`- ${denial.tool} on \`${denial.target}\` [${denial.ruleId}]`)
      lines.push('')
    }
    if (stage.flags.length > 0) {
      lines.push('Review flags:')
      for (const flag of stage.flags) lines.push(`- ${flag.kind}: ${flag.file} ${flag.detail}`)
      lines.push('')
    }
    for (const review of stage.autoReviews ?? []) {
      lines.push(
        `Independent review #${review.round}: **${review.verdict}** (${review.model ?? 'unknown model'})`,
      )
      for (const finding of review.findings)
        lines.push(`- [${finding.severity}] ${finding.problem} (${finding.evidence})`)
      lines.push('')
    }
    if (stage.review)
      lines.push(`Human review: **${stage.review.decision}** at ${stage.review.at}. ${stage.review.note}`, '')
  }
  if (run.repairs.length > 0) {
    lines.push('## Repair attempts', '')
    for (const repair of run.repairs) {
      lines.push(
        `- #${repair.attempt} at ${repair.at}: ${repair.failedCommands.map((c) => `${c.command} (exit ${c.exit ?? '?'})`).join(', ')}`,
      )
    }
    lines.push('')
  }
  lines.push('## Audit trail', '')
  for (const event of bundle.audit) {
    lines.push(
      `- ${event.at} [${event.kind}] ${event.title}${event.actor ? ` — ${event.actor}` : ''}${event.ruleId ? ` (${event.ruleId})` : ''}`,
    )
  }
  return `${lines.join('\n')}\n`
}
