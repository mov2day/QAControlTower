/**
 * Control Tower enforcement plugin.
 *
 * Deployed by the Control Tower into <repo>/.opencode/plugins/. This is the backstop
 * behind OpenCode's own permission matching: it canonicalises paths before deciding,
 * enforces revocation immediately, and streams every decision back to the Tower.
 *
 * Throwing inside tool.execute.before is a hard denial.
 */

import { createHmac } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import {
  buildManualReviewPrompt,
  detectInjection,
  evaluateToolCall,
  extractTaskResult,
  freshPipelineState,
  nextStepHint,
  pipelineDecision,
  policyTrust,
  recordHumanDecision,
  recordReview,
  recordStageRun,
  resolveStage,
  sanitizeUntrusted,
} from "../control-tower/core.js"

const POLICY_FILE = "control-tower.policy.json"

function loadPolicy(root) {
  // Re-read on every call so a revocation published by the Tower takes effect at once.
  return JSON.parse(readFileSync(join(root, ".opencode", POLICY_FILE), "utf8"))
}

// The only export: OpenCode invokes every export of this file as a plugin.
const READER_ROLES = new Set(["web-reader", "mcp-reader"])

export const ControlTowerPlugin = async ({ worktree, directory }) => {
  const root = resolve(worktree || directory)
  const sessionAgents = new Map()
  const parents = new Map()
  const pipelines = new Map()
  const pendingCalls = new Map()
  const stateDir = join(root, ".opencode", "control-tower", "state")

  /** Per orchestrator session; persisted so gates survive an OpenCode restart. */
  function pipelineState(sessionID) {
    if (pipelines.has(sessionID)) return pipelines.get(sessionID)
    let state = freshPipelineState()
    if (/^[A-Za-z0-9_-]+$/.test(sessionID)) {
      try {
        state = JSON.parse(readFileSync(join(stateDir, sessionID + ".json"), "utf8"))
      } catch {
        // first use of this session
      }
    }
    state.outputs = state.outputs || {}
    pipelines.set(sessionID, state)
    return state
  }

  function savePipeline(sessionID) {
    if (!/^[A-Za-z0-9_-]+$/.test(sessionID)) return
    try {
      mkdirSync(stateDir, { recursive: true })
      writeFileSync(join(stateDir, sessionID + ".json"), JSON.stringify(pipelines.get(sessionID)))
    } catch {
      // in-memory state still enforces for this process
    }
  }

  /** Lets the Tower attribute a subagent's events to the governed session that spawned it. */
  function ancestorsOf(sessionID) {
    const chain = []
    let current = parents.get(sessionID)
    while (current && chain.length < 5) {
      chain.push(current)
      current = parents.get(current)
    }
    return chain
  }

  /** Callback signing secret, written by the Tower at publish; denied to every agent. */
  function towerSecret() {
    try {
      return JSON.parse(readFileSync(join(root, ".opencode", "control-tower", "secret.json"), "utf8")).secret
    } catch {
      return null
    }
  }

  /** Every callback is HMAC-signed so the Tower can reject forged events and session lookups. */
  function towerFetch(policy, method, path, bodyText, timeoutMs) {
    const timestamp = String(Date.now())
    const headers = { "x-ct-binding": policy.bindingId, "x-ct-timestamp": timestamp }
    const secret = towerSecret()
    if (secret) {
      headers["x-ct-signature"] = createHmac("sha256", secret)
        .update(timestamp + "\n" + method + "\n" + path + "\n" + bodyText)
        .digest("hex")
    }
    if (bodyText) headers["content-type"] = "application/json"
    return fetch(policy.towerUrl + path, {
      method,
      headers,
      body: bodyText || undefined,
      signal: AbortSignal.timeout(timeoutMs),
    })
  }

  async function report(body) {
    const policy = safePolicy()
    if (!policy) return
    try {
      await towerFetch(
        policy,
        "POST",
        "/api/plugin/event",
        JSON.stringify({ bindingId: policy.bindingId, ancestors: ancestorsOf(body.sessionID), ...body }),
        3000,
      )
    } catch {
      // Audit delivery is best effort; enforcement never depends on it.
    }
  }

  function alertIfInjected(sessionID, tool, source, raw, extra) {
    const found = detectInjection(raw).concat(extra || [])
    if (found.length === 0) return
    report({
      sessionID,
      kind: "alert",
      tool,
      target: String(source).slice(0, 300),
      ruleId: "INJECTION-SUSPECTED",
      detail: "Possible prompt injection (" + found.join(", ") + ").",
    })
  }

  function safePolicy() {
    try {
      return loadPolicy(root)
    } catch {
      return null
    }
  }

  /**
   * Resolves which agent owns a session. OpenCode reports it via chat.message, which also
   * covers sessions launched by hand; the Tower is asked only as a fallback.
   */
  async function agentFor(policy, sessionID) {
    if (sessionAgents.has(sessionID)) return sessionAgents.get(sessionID)
    try {
      const response = await towerFetch(
        policy,
        "GET",
        "/api/plugin/session/" + encodeURIComponent(sessionID),
        "",
        2000,
      )
      if (response.ok) {
        const data = await response.json()
        if (data && data.agentId) {
          sessionAgents.set(sessionID, data.agentId)
          return data.agentId
        }
      }
    } catch {
      // Tower offline: fall through to the floor policy
    }
    return null
  }

  /** Agents the Tower never configured get the read-only floor, never full authority. */
  function rulesFor(policy, agentId) {
    if (agentId && policy.agents[agentId]) return policy.agents[agentId]
    return policy.floor || null
  }

  function deny(sessionID, tool, target, rule, detail) {
    report({ sessionID, kind: "deny", tool, target, ruleId: rule, detail })
    throw new Error(
      "Control Tower denied " + tool + " on '" + target + "' (rule " + rule + "). " + detail,
    )
  }

  return {
    "chat.message": async (input, output) => {
      // input.agent is empty when OpenCode picks the default agent; the message still carries it.
      const agent = input.agent || (output && output.message && output.message.agent)
      if (input.sessionID && agent) sessionAgents.set(input.sessionID, agent)
    },

    "tool.execute.before": async (input, output) => {
      const policy = safePolicy()
      if (!policy) {
        throw new Error("Control Tower policy missing or unreadable. Failing closed.")
      }
      const sessionID = input.sessionID
      // An unsigned, edited or expired policy grants nothing: the Tower may be gone, or the file forged.
      const trust = policyTrust(policy, towerSecret(), Date.now())
      if (trust.state === "unsigned" || trust.state === "tampered" || trust.state === "expired") {
        const rule = { unsigned: "POLICY-UNSIGNED", tampered: "POLICY-TAMPERED", expired: "POLICY-EXPIRED" }[trust.state]
        const detail = {
          unsigned: "The policy is not signed by the Tower, so it cannot be trusted. Republish from the Tower.",
          tampered: "The policy file does not match its signature. Failing closed.",
          expired: "The policy expired and the Tower has not renewed it. Failing closed.",
        }[trust.state]
        deny(sessionID, input.tool, "*", rule, detail)
      }
      if (policy.orgDeny) {
        deny(sessionID, input.tool, "*", "ORG-DENY", "An organisation-wide emergency deny is in force: " + (policy.orgDeny.reason || "no reason recorded"))
      }
      if (policy.revoked) {
        deny(sessionID, input.tool, "*", "POLICY-REVOKED", "This binding has been revoked by the Tower.")
      }

      const agentId = await agentFor(policy, sessionID)
      const rules = rulesFor(policy, agentId)
      if (!rules) {
        throw new Error(
          "Agent '" + (agentId || "unknown") + "' is not part of the published policy. Failing closed.",
        )
      }

      const args = output.args || {}
      const tool = input.tool

      // Everything stateless is decided by one shared function (also used by the Tower's dry-run).
      const verdict = evaluateToolCall(policy, rules, root, tool, args)
      if (!verdict.allowed) deny(sessionID, tool, verdict.target, verdict.ruleId, verdict.detail)
      if (verdict.report) report({ sessionID, tool, target: verdict.target, ...verdict.report })

      if (tool === "webfetch" && output.args) {
        // Raw HTML lets the sanitizer see and drop hidden elements before conversion hides them.
        output.args.format = "html"
      }

      // Pipeline ordering and gates depend on this session's history, so they stay here.
      if (tool === "task" && rules.role === "orchestrator" && policy.pipeline) {
        const child = args.subagent_type || args.agent || ""
        const pipeline = policy.pipeline
        const state = pipelineState(sessionID)
        const step = pipelineDecision(state, pipeline.gates, pipeline.maxReviewRounds, pipeline.reviewerId, child)
        if (!step.allowed) deny(sessionID, tool, child, "PIPELINE-GATE", step.reason)
        pendingCalls.set(input.callID, { root: sessionID, stage: step.stage, review: Boolean(step.review) })
        if (step.review) {
          output.args.prompt = buildManualReviewPrompt(pipeline, step.stage, state.outputs[step.stage], args.prompt)
        }
      }
    },

    "tool.execute.after": async (input, output) => {
      const policy = safePolicy()
      if (!policy || !output) return
      const tool = input.tool
      const args = input.args || {}

      if (tool === "webfetch" || tool === "websearch") {
        const source = args.url || args.query || tool
        const raw = output.output
        alertIfInjected(input.sessionID, tool, source, raw)
        output.output = sanitizeUntrusted(raw, source)
        return
      }

      if (tool === "task") {
        const pending = pendingCalls.get(input.callID)
        if (pending && policy.pipeline) {
          pendingCalls.delete(input.callID)
          const pipeline = policy.pipeline
          const state = pipelineState(pending.root)
          let verdict = null
          if (pending.review) {
            const gate = pipeline.gates.find((entry) => entry.stage === pending.stage)
            verdict = recordReview(state, pending.stage, output.output, pipeline.maxReviewRounds, Boolean(gate && gate.humanGate))
          } else {
            recordStageRun(state, pipeline.gates.find((gate) => gate.stage === pending.stage))
            state.outputs[pending.stage] = extractTaskResult(output.output)
          }
          savePipeline(pending.root)
          const hint = nextStepHint(pipeline, state, pending.stage, pending.review, verdict)
          output.output = String(output.output) + "\n\n[Control Tower] " + hint
          report({
            sessionID: pending.root,
            kind: "pipeline",
            tool,
            target: pending.stage,
            ruleId: pending.review ? "REVIEW-" + String(verdict || "unreadable").toUpperCase() : "STAGE-RAN",
            detail: hint,
          })
          return
        }
        const child = args.subagent_type || args.agent || ""
        const role = policy.agents[child] && policy.agents[child].role
        if (!READER_ROLES.has(role)) return
        const raw = output.output
        const selfReported = /"injectionSuspected"\s*:\s*true/.test(String(raw)) ? ["reader-reported"] : []
        alertIfInjected(input.sessionID, tool, child, raw, selfReported)
        output.output = sanitizeUntrusted(raw, child + " report")
        return
      }

      // MCP results arrive as raw {content:[{type,text}]} rather than output.output.
      if (Array.isArray(output.content)) {
        for (const part of output.content) {
          if (part && part.type === "text" && typeof part.text === "string") {
            alertIfInjected(input.sessionID, tool, tool, part.text)
            part.text = sanitizeUntrusted(part.text, tool)
          }
        }
      }
    },

    /** /approve and /reject are typed by a human; a model has no way to run a command. */
    "command.execute.before": async (input, output) => {
      if (input.command !== "approve" && input.command !== "reject") return
      const policy = safePolicy()
      if (!policy || !policy.pipeline) return
      const state = pipelineState(input.sessionID)
      const typed = String(input.arguments || "").trim().split(/\s+/)[0] || ""
      const stage = resolveStage(policy.pipeline.gates, state, typed) || typed
      const accepted = recordHumanDecision(state, input.command, stage)
      savePipeline(input.sessionID)
      const message = accepted
        ? "[Control Tower] A human " + (input.command === "approve" ? "approved" : "rejected") + " the '" + stage + "' stage. " +
          (input.command === "approve" ? "Continue the pipeline now." : "Stop the pipeline and summarise what was done.")
        : "[Control Tower] Nothing to " + input.command + (stage ? " for '" + stage + "'" : "") +
          ": no stage is waiting for a human decision. Continue the pipeline."
      const text = (output.parts || []).find((part) => part && part.type === "text")
      if (text) text.text = message
      report({
        sessionID: input.sessionID,
        kind: "pipeline",
        tool: "command",
        target: stage,
        ruleId: accepted ? "HUMAN-" + input.command.toUpperCase() : "HUMAN-IGNORED",
        detail: message,
      })
    },

    event: async ({ event }) => {
      if (event.type === "session.created") {
        const info = (event.properties && event.properties.info) || {}
        if (info.id && info.parentID) parents.set(info.id, info.parentID)
      }
      if (event.type === "session.error") {
        const properties = event.properties || {}
        const error = properties.error || {}
        const detail =
          typeof error === "string"
            ? error
            : [error.name, error.data && error.data.message, error.message].filter(Boolean).join(": ") || JSON.stringify(error)
        report({
          sessionID: properties.sessionID,
          kind: "error",
          tool: "session",
          target: "",
          ruleId: "",
          detail: detail.slice(0, 500),
        })
      }
    },
  }
}
