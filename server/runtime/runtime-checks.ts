import {
  DEFAULT_RUNTIME,
  GUARANTEE_IDS,
  type Binding,
  type DescribedRuntime,
  type GuaranteeView,
  type LaunchContext,
  type LaunchPath,
  type RuntimeView,
  type VerificationReport,
} from '../../src/types.js'
import { CAPABILITIES, GUARANTEES, levelOf, requirementProblems } from './capabilities.js'
import { RUNTIME_LIMITS } from './readiness.js'
import { versionCheck } from './versions.js'

export interface RuntimeCheckContext {
  binding: Pick<Binding, 'runtime' | 'requiredGuarantees'>
  /** Null when the runtime could not be described; its version then counts as unknown. */
  launch: LaunchContext | null
  /** Ids of the sandboxed executors that passed their self-test here. */
  executors: string[]
  platform?: NodeJS.Platform
}

/**
 * Folds the runtime's version and the binding's required guarantees into a publish-time verification. A
 * refused version or an unmet requirement makes the report fail, and a run needs a report that passed, so the
 * same checks stop runs without a second rule.
 */
export function applyRuntimeChecks(
  report: VerificationReport,
  context: RuntimeCheckContext,
): VerificationReport {
  const runtime = context.binding.runtime ?? DEFAULT_RUNTIME
  const version = versionCheck(runtime, context.launch?.version ?? null)
  const problems = [...report.problems]
  const warnings = [...(report.warnings ?? [])]
  if (version.action === 'refuse' && version.message) problems.push(version.message)
  if (version.action === 'warn' && version.message) warnings.push(version.message)
  problems.push(
    ...requirementProblems(context.binding, {
      platform: context.platform ?? process.platform,
      version: context.launch?.version ?? null,
      executors: context.executors,
    }),
  )
  return {
    ...report,
    ok: report.ok && problems.length === report.problems.length,
    problems,
    ...(warnings.length > 0 ? { warnings } : {}),
    // A materializer may have read back a different launch path (notably Codex's manual
    // project trust). The Tower launch is used for version checks, not as a replacement
    // for the invocation that produced the effective-configuration snapshot.
    ...(report.launch ? { launch: report.launch } : context.launch ? { launch: context.launch } : {}),
  }
}

/** What `GET /api/runtimes` says about one runtime on this machine. */
export function runtimeView(
  id: DescribedRuntime,
  adapter: boolean,
  launch: LaunchContext | null,
  platform: NodeJS.Platform = process.platform,
): RuntimeView {
  const version = launch?.version ?? null
  const view = (path: LaunchPath): GuaranteeView[] =>
    GUARANTEE_IDS.map((guarantee) => {
      const resolved = levelOf(id, path, guarantee, { platform, version })
      return {
        id: guarantee,
        title: GUARANTEES[guarantee].title,
        level: resolved.level,
        note: resolved.entry?.note ?? null,
        evidence: resolved.entry?.evidence ?? null,
        capped: resolved.capped ?? null,
      }
    })
  return {
    id,
    adapter,
    launch,
    version: adapter ? versionCheck(id, version) : null,
    guarantees: { tower: view('tower'), manual: view('manual') },
    limits: RUNTIME_LIMITS[id] ?? [],
    readiness: [],
  }
}

/** Every runtime the capability table names, in a stable order. */
export const DESCRIBED_RUNTIMES: DescribedRuntime[] = [
  ...new Set(CAPABILITIES.map((entry) => entry.runtime)),
] as DescribedRuntime[]
