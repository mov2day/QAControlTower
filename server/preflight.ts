import type { Binding } from '../src/types.js'
import type { ProbeRequest, ProbeResult } from './probe.js'
// @ts-expect-error — plain JS asset deployed verbatim into governed repositories.
import { extractDemands as extract, preflightCheck as check } from './assets/control-tower/core.js'

/**
 * Reads a request before any stage starts and refuses it when it plainly asks for something the
 * published policy forbids: a write to a path no agent may edit, a fetch of a site no agent may reach,
 * or a web search nobody has. Deterministic and free: no model is called, so a refusal spends no tokens.
 *
 * The rules live in the deployed core (assets/control-tower/core.js) so the Tower's run API and the
 * hook in a manually started Claude Code session decide identically. This file only supplies the
 * Tower's policy dry-run as the decision function.
 */

export type DemandKind = 'write' | 'fetch' | 'search'

export interface Demand {
  kind: DemandKind
  /** The path, URL or query as the request wrote it. */
  target: string
  /** The sentence it came from, trimmed. */
  excerpt: string
}

export interface PreflightFinding extends Demand {
  ruleId: string
  /** Why it cannot happen, in the Tower's words. */
  reason: string
}

export interface PreflightResult {
  /** False when at least one explicit demand cannot be authorised. */
  ok: boolean
  findings: PreflightFinding[]
  /** One message for the person who started the run; empty when ok. */
  message: string
}

type Probe = (request: ProbeRequest) => ProbeResult

export const extractDemands = (task: string): Demand[] => extract(task)

/**
 * Checks each explicit demand against every agent the repository configured; a demand is allowed when
 * any of them may do it. `probe` is the same dry-run the policy probe endpoint uses, so the answer is
 * what enforcement would give mid-run.
 */
export function preflightCheck(binding: Binding, task: string, probe: Probe): PreflightResult {
  const agentIds = binding.agents.map((agent) => agent.id)
  return check(task, {
    stages: binding.pipeline.filter((gate) => gate.enabled).map((gate) => gate.stage),
    decide: (tool: string, target: string) => {
      let refusal: { ruleId: string; detail: string } | null = null
      for (const agentId of agentIds) {
        let result: ProbeResult
        try {
          result = probe({ agentId, tool, target })
        } catch {
          continue
        }
        if (result.allowed) return null
        refusal ??= { ruleId: result.ruleId, detail: result.detail }
      }
      return refusal
    },
  })
}
