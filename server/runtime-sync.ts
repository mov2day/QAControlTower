import { GUARANTEE_IDS, LEVELS, type Binding, type GuaranteeId, type Level, type RuntimeId, DEFAULT_RUNTIME, RUNTIME_IDS } from '../src/types.js'
import { canonicalJson, sha256 } from './hash.js'
import { GUARANTEES, levelOf } from './runtime/capabilities.js'

/**
 * One repository, several runtimes. Each runtime keeps its own binding (its own grants, models and verification),
 * but the QA workflow itself is one thing: stages, who may edit what, review gates, budgets. These helpers say what
 * is shared, copy it between sibling bindings, and report what each runtime can actually back.
 */

const runtimeOf = (binding: Pick<Binding, 'runtime'>): RuntimeId => binding.runtime ?? DEFAULT_RUNTIME

/** What the runtimes share. Models, MCP servers and plugins belong to a runtime and are not part of it. */
export function sharedConfig(binding: Binding) {
  return {
    agents: binding.agents
      .filter((agent) => agent.role !== 'mcp-reader')
      .map(({ model: _model, mcpTools: _tools, pluginSkills: _skills, ...agent }) => agent),
    pipeline: binding.pipeline,
    budgets: binding.budgets,
    reviewPolicy: binding.reviewPolicy,
    baseline: binding.baseline ?? null,
    governance: binding.governance ?? null,
    requiredGuarantees: [...(binding.requiredGuarantees ?? [])].sort(),
    commandOutputFolders: binding.commandOutputFolders ?? [],
  }
}

export const sharedHash = (binding: Binding): string => sha256(canonicalJson(sharedConfig(binding))).slice(0, 16)

/**
 * Copies the shared workflow from `source` onto `target` (a new binding, or an existing sibling). Each agent
 * keeps the target's own model, and the target's grants are left alone.
 */
export function copySharedConfig(source: Binding, target: Binding): void {
  const copy = structuredClone(source)
  const models = new Map(target.agents.map((agent) => [agent.id, agent.model]))
  const readers = target.agents.filter((agent) => agent.role === 'mcp-reader')
  target.agents = [
    ...copy.agents
      .filter((agent) => agent.role !== 'mcp-reader')
      .map((agent) => {
        const { mcpTools: _tools, pluginSkills: _skills, ...rest } = agent
        return { ...rest, model: models.get(agent.id) ?? null }
      }),
    ...readers,
  ]
  target.pipeline = copy.pipeline
  target.budgets = copy.budgets
  target.reviewPolicy = copy.reviewPolicy
  target.baseline = copy.baseline
  target.governance = copy.governance
  target.requiredGuarantees = copy.requiredGuarantees
  target.commandOutputFolders = copy.commandOutputFolders
  target.updatedAt = new Date().toISOString()
}

export interface GuaranteeCoverage {
  guarantee: GuaranteeId
  title: string
  tower: Level
  manual: Level
}

export interface RuntimeCoverage {
  runtime: RuntimeId
  bindingId: string | null
  status: Binding['status'] | null
  policyVersion: number | null
  /** The shared workflow matches the one this was compared with; null when there is no binding. */
  inSync: boolean | null
  verification: { ok: boolean; mode: string; problems: string[]; checkedAt: string; version: string | null } | null
  guarantees: GuaranteeCoverage[]
  /** Required guarantees that hold on Tower-driven runs but not when the runtime is opened directly. */
  needsTowerRun: GuaranteeId[]
  /** Required guarantees this runtime cannot back on either path. */
  unavailable: GuaranteeId[]
}

/** One row per runtime for a repository, from its sibling bindings. `reference` is what "in sync" means. */
export function coverageFor(bindings: Binding[], reference: Binding): RuntimeCoverage[] {
  const required = reference.requiredGuarantees?.length ? reference.requiredGuarantees : [...GUARANTEE_IDS]
  const referenceHash = sharedHash(reference)
  return RUNTIME_IDS.map((runtime) => {
    const binding = bindings.find((entry) => runtimeOf(entry) === runtime && entry.status !== 'revoked') ?? null
    const report = binding?.lastDeployment?.verification ?? null
    const version = report?.launch?.version ?? null
    const guarantees = required.map((guarantee) => ({
      guarantee,
      title: GUARANTEES[guarantee].title,
      tower: levelOf(runtime, 'tower', guarantee, { version }).level,
      manual: levelOf(runtime, 'manual', guarantee, { version }).level,
    }))
    const verified = (level: Level) => level === 'verified'
    return {
      runtime,
      bindingId: binding?.id ?? null,
      status: binding?.status ?? null,
      policyVersion: binding ? binding.policyVersion : null,
      inSync: binding ? sharedHash(binding) === referenceHash : null,
      verification: report
        ? {
            ok: report.ok,
            mode: report.mode ?? 'readback',
            problems: report.problems,
            checkedAt: report.checkedAt,
            version,
          }
        : null,
      guarantees,
      needsTowerRun: guarantees.filter((g) => verified(g.tower) && !verified(g.manual)).map((g) => g.guarantee),
      unavailable: guarantees
        .filter((g) => LEVELS.indexOf(g.tower) < LEVELS.indexOf('configured') && LEVELS.indexOf(g.manual) < LEVELS.indexOf('configured'))
        .map((g) => g.guarantee),
    }
  })
}
