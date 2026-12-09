/**
 * Control Tower enforcement plugin.
 *
 * Deployed by the Control Tower into <repo>/.opencode/plugins/. This is the backstop
 * behind OpenCode's own permission matching: it canonicalises paths before deciding,
 * enforces revocation immediately, and streams every decision back to the Tower.
 *
 * Throwing inside tool.execute.before is a hard denial.
 */

import { createHash, createHmac } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import {
  Outbox,
  buildManualReviewPrompt,
  buildReworkBrief,
  noteRequest,
  preflightCheck,
  canonicalJson,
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
  setScopeOverride,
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
  const usageSeen = new Set()
  const pendingCalls = new Map()
  const stateDir = join(root, ".opencode", "control-tower", "state")
  const outboxFile = join(root, ".opencode", "control-tower", "outbox.json")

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

  // --- Run Inspector capture -------------------------------------------------------
  // Events are queued on disk with stable IDs and delivered with retry; the Tower acknowledges
  // only after a durable commit. Capture never affects enforcement: every call here is guarded.
  const outbox = new Outbox({
    io: {
      read: () => {
        try {
          return readFileSync(outboxFile, "utf8")
        } catch {
          return null
        }
      },
      write: (text) => {
        mkdirSync(join(root, ".opencode", "control-tower"), { recursive: true })
        writeFileSync(outboxFile, text)
      },
    },
    send: async (batch) => {
      const policy = safePolicy()
      if (!policy) return { ok: false, permanent: false, error: "policy unreadable" }
      try {
        const response = await towerFetch(policy, "POST", "/api/plugin/events", JSON.stringify(batch), 5000)
        if (response.ok) return { ok: true, receipts: (await response.json()).receipts || [] }
        // A malformed batch will never succeed; anything else (auth skew, outage) is worth retrying.
        const permanent = response.status === 400
        let error = "HTTP " + response.status
        try {
          error += " " + String((await response.json()).error || "")
        } catch {
          // body not JSON
        }
        return { ok: false, permanent, error }
      } catch (error) {
        return { ok: false, permanent: false, error: String((error && error.message) || error) }
      }
    },
  })
  let flushTimer = null
  function scheduleFlush() {
    if (flushTimer) return
    flushTimer = setTimeout(async () => {
      flushTimer = null
      try {
        const result = await outbox.flush()
        if (result === "failed" || result === "backoff" || outbox.health().queued > 0) scheduleFlush()
      } catch {
        // delivery problems surface through outbox.health(), never through enforcement
      }
    }, 300)
    if (flushTimer.unref) flushTimer.unref()
  }
  function trace(event) {
    try {
      outbox.enqueue(event)
      scheduleFlush()
    } catch {
      // capture is best effort; the policy decision has already been made
    }
  }
  function policyHashOf(policy) {
    try {
      return createHash("sha256").update(canonicalJson(policy)).digest("hex")
    } catch {
      return undefined
    }
  }
  function describe(tool, args) {
    const a = args || {}
    return String(a.command || a.filePath || a.path || a.url || a.query || a.subagent_type || a.agent || "").slice(0, 300)
  }
  if (outbox.health().recovered > 0) {
    trace({
      category: "capture",
      status: "info",
      summary: "Plugin restarted; " + outbox.health().recovered + " unacknowledged event(s) recovered and will be redelivered",
    })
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

  function deny(sessionID, tool, target, rule, detail, callID) {
    report({ sessionID, kind: "deny", tool, target, ruleId: rule, detail })
    trace({
      category: "policy",
      status: "denied",
      sessionId: sessionID,
      callId: callID,
      tool,
      target,
      ruleId: rule,
      policyHash: policyHashOf(safePolicy()),
      summary: tool + " denied by " + rule,
    })
    throw new Error(
      "Control Tower denied " + tool + " on '" + target + "' (rule " + rule + "). " + detail,
    )
  }

  return {
    "chat.message": async (input, output) => {
      // input.agent is empty when OpenCode picks the default agent; the message still carries it.
      const agent = input.agent || (output && output.message && output.message.agent)
      if (input.sessionID && agent) sessionAgents.set(input.sessionID, agent)
      // The Orchestrator is a model, so what the user's request needs is decided here, from their own words.
      const policy = safePolicy()
      if (policy && policy.pipeline && input.sessionID && agent && policy.agents[agent] && policy.agents[agent].role === "orchestrator") {
        const textParts = ((output && output.parts) || []).filter((part) => part && part.type === "text" && !part.synthetic && typeof part.text === "string")
        const text = textParts.map((part) => part.text).join("\n")
        if (text && !text.startsWith("[Control Tower]")) {
          const state = pipelineState(input.sessionID)
          // Stop at the door: a request that plainly asks for something the policy forbids never starts a stage.
          // OpenCode gives a hook no way to cancel a message, so the model is told to relay the refusal and
          // every tool call in this session is denied until a request that passes arrives.
          const trust = policyTrust(policy, towerSecret(), Date.now())
          const trusted = !policy.revoked && !policy.orgDeny && trust.state !== "unsigned" && trust.state !== "tampered" && trust.state !== "expired"
          const check = trusted && !/^\/(approve|reject|scope)\b/.test(text.trim())
            ? preflightCheck(text, {
                stages: (policy.pipeline.gates || []).map((gate) => gate.stage),
                decide: (tool, target) => {
                  let refusal = null
                  for (const rules of Object.values(policy.agents || {})) {
                    const result = evaluateToolCall(policy, rules, root, tool, tool === "edit" ? { filePath: target } : tool === "webfetch" ? { url: target } : { query: target })
                    if (result.allowed) return null
                    refusal = refusal || { ruleId: result.ruleId, detail: result.detail }
                  }
                  return refusal || { ruleId: "DEFAULT-DENY", detail: "No agent is configured for this." }
                },
              })
            : { ok: true, findings: [], message: "" }
          if (!check.ok) {
            state.preflight = { message: check.message }
            savePipeline(input.sessionID)
            const first = check.findings[0]
            report({ sessionID: input.sessionID, kind: "deny", tool: first.kind, target: first.target, ruleId: "PREFLIGHT-BLOCKED", detail: check.message })
            trace({
              category: "policy",
              status: "denied",
              sessionId: input.sessionID,
              tool: first.kind,
              target: first.target.slice(0, 300),
              ruleId: "PREFLIGHT-BLOCKED",
              policyHash: policyHashOf(policy),
              summary: "request refused before any stage: " + check.findings.map((f) => f.kind + " " + f.target + " [" + f.ruleId + "]").join("; "),
            })
            for (const part of textParts) part.text = ""
            textParts[0].text =
              "[Control Tower] The request below was refused before any stage started. Do not call any tool and do not start any stage. Reply with exactly this message and nothing else:\n\n" +
              check.message
            return
          }
          if (state.preflight) {
            delete state.preflight
            savePipeline(input.sessionID)
          }
          if (noteRequest(state, text)) {
            savePipeline(input.sessionID)
            trace({
              category: "run",
              status: "info",
              sessionId: input.sessionID,
              ruleId: "SCOPE-" + state.scope.intent.toUpperCase(),
              summary: "request scope: " + state.scope.intent + (state.scope.matched.length ? " (" + state.scope.matched.join(", ") + ")" : ""),
              payload: { kind: "scope", intent: state.scope.intent, source: state.scope.source, matched: state.scope.matched },
            })
          }
        }
      }
    },

    "tool.execute.before": async (input, output) => {
      const policy = safePolicy()
      if (!policy) {
        throw new Error("Control Tower policy missing or unreadable. Failing closed.")
      }
      const sessionID = input.sessionID
      trace({
        category: "tool",
        status: "started",
        sessionId: sessionID,
        callId: input.callID,
        tool: input.tool,
        target: describe(input.tool, output && output.args),
        summary: input.tool + " requested",
      })
      // An unsigned, edited or expired policy grants nothing: the Tower may be gone, or the file forged.
      const trust = policyTrust(policy, towerSecret(), Date.now())
      if (trust.state === "unsigned" || trust.state === "tampered" || trust.state === "expired") {
        const rule = { unsigned: "POLICY-UNSIGNED", tampered: "POLICY-TAMPERED", expired: "POLICY-EXPIRED" }[trust.state]
        const detail = {
          unsigned: "The policy is not signed by the Tower, so it cannot be trusted. Republish from the Tower.",
          tampered: "The policy file does not match its signature. Failing closed.",
          expired: "The policy expired and the Tower has not renewed it. Failing closed.",
        }[trust.state]
        deny(sessionID, input.tool, "*", rule, detail, input.callID)
      }
      if (policy.orgDeny) {
        deny(sessionID, input.tool, "*", "ORG-DENY", "An organisation-wide emergency deny is in force: " + (policy.orgDeny.reason || "no reason recorded"), input.callID)
      }
      if (policy.revoked) {
        deny(sessionID, input.tool, "*", "POLICY-REVOKED", "This binding has been revoked by the Tower.", input.callID)
      }

      // A request refused at the door starts nothing: no stage, no read, no search, until a request that passes arrives.
      const refused = policy.pipeline && sessionID ? pipelineState(sessionID).preflight : null
      if (refused) {
        deny(sessionID, input.tool, "*", "PREFLIGHT-BLOCKED", "The request in this session was refused before any stage started. Send a request the policy allows.", input.callID)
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
      if (!verdict.allowed) deny(sessionID, tool, verdict.target, verdict.ruleId, verdict.detail, input.callID)
      trace({
        category: tool === "task" ? "delegation" : "policy",
        status: "allowed",
        sessionId: sessionID,
        callId: input.callID,
        agentId: agentId || undefined,
        tool,
        target: verdict.target,
        ruleId: verdict.ruleId || undefined,
        policyHash: policyHashOf(policy),
        summary: tool + " allowed",
      })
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
        if (!step.allowed) deny(sessionID, tool, child, "PIPELINE-GATE", step.reason, input.callID)
        pendingCalls.set(input.callID, { root: sessionID, stage: step.stage, review: Boolean(step.review) })
        const stageEntry = state.stages[step.stage]
        if (step.review) {
          output.args.prompt = buildManualReviewPrompt(
            pipeline,
            step.stage,
            state.outputs[step.stage],
            args.prompt,
            stageEntry ? stageEntry.findings || [] : [],
          )
        } else if (step.rework && stageEntry) {
          output.args.prompt = String(args.prompt || "") + "\n\n---\n\n" + buildReworkBrief(state.outputs[step.stage], stageEntry)
        }
      }
    },

    "tool.execute.after": async (input, output) => {
      const policy = safePolicy()
      if (!policy || !output) return
      const tool = input.tool
      const args = input.args || {}
      const exit = output.metadata && typeof output.metadata.exit === "number" ? output.metadata.exit : undefined
      trace({
        category: tool === "bash" ? "command" : tool === "task" ? "delegation" : "tool",
        status: "completed",
        sessionId: input.sessionID,
        callId: input.callID,
        tool,
        target: describe(tool, args),
        // The runtime reports an exit code only for shell commands; otherwise it stays unknown.
        exitCode: exit === undefined ? null : exit,
        summary: tool + " completed" + (exit === undefined ? "" : " (exit " + exit + ")"),
      })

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
            verdict = recordReview(
              state,
              pending.stage,
              output.output,
              gate && typeof gate.maxRounds === "number" ? gate.maxRounds : pipeline.maxReviewRounds,
              gate && typeof gate.asksWhenExhausted === "boolean" ? gate.asksWhenExhausted : Boolean(gate && gate.humanGate),
            )
          } else {
            recordStageRun(state, pipeline.gates.find((gate) => gate.stage === pending.stage))
            state.outputs[pending.stage] = extractTaskResult(output.output)
          }
          savePipeline(pending.root)
          const hint = nextStepHint(pipeline, state, pending.stage, pending.review, verdict)
          output.output = String(output.output) + "\n\n[Control Tower] " + hint
          trace({
            category: "review",
            status: "info",
            sessionId: pending.root,
            tool,
            target: pending.stage,
            ruleId: pending.review ? "REVIEW-" + String(verdict || "unreadable").toUpperCase() : "STAGE-RAN",
            summary: hint,
          })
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
      if (input.command === "scope") {
        const policy = safePolicy()
        if (!policy || !policy.pipeline) return
        const wanted = String(input.arguments || "").trim().split(/\s+/)[0].toLowerCase()
        const state = pipelineState(input.sessionID)
        const accepted = setScopeOverride(state, wanted)
        savePipeline(input.sessionID)
        const message = accepted
          ? "[Control Tower] A human set the request scope to '" + wanted + "'. Run only the stages it needs."
          : "[Control Tower] Unknown scope '" + wanted + "'. Use /scope analysis, /scope plan or /scope change."
        const text = (output.parts || []).find((part) => part && part.type === "text")
        if (text) text.text = message
        trace({
          category: "run",
          status: accepted ? "allowed" : "info",
          sessionId: input.sessionID,
          tool: "command",
          target: wanted,
          ruleId: accepted ? "HUMAN-SCOPE" : "HUMAN-IGNORED",
          summary: message,
          payload: accepted ? { kind: "scope", intent: wanted, source: "override" } : undefined,
        })
        return
      }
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
      trace({
        category: "review",
        status: accepted ? "allowed" : "info",
        sessionId: input.sessionID,
        tool: "command",
        target: stage,
        ruleId: accepted ? "HUMAN-" + input.command.toUpperCase() : "HUMAN-IGNORED",
        summary: message,
      })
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
        if (info.id) {
          trace({
            category: info.parentID ? "delegation" : "session",
            status: "started",
            sessionId: info.id,
            parentSessionId: info.parentID || undefined,
            summary: info.parentID ? "child session created" : "session created",
          })
        }
      }
      if (event.type === "message.updated") {
        // One usage event per finished assistant message, so manual sessions are measured like Tower runs.
        const info = (event.properties && event.properties.info) || {}
        const tokens = info.tokens
        if (info.role === "assistant" && info.id && info.time && info.time.completed && tokens && !usageSeen.has(info.id)) {
          const input = Number(tokens.input) || 0
          const output = Number(tokens.output) || 0
          const reasoning = Number(tokens.reasoning) || 0
          const cache = tokens.cache || {}
          if (input + output + reasoning + (Number(cache.read) || 0) + (Number(cache.write) || 0) > 0) {
            usageSeen.add(info.id)
            const agent = typeof info.agent === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/.test(info.agent) ? info.agent : undefined
            trace({
              category: "usage",
              status: "info",
              sessionId: info.sessionID,
              agentId: agent,
              summary: "tokens " + (input + output + reasoning) + (info.modelID ? " (" + String(info.modelID).slice(0, 80) + ")" : ""),
              payload: {
                messageId: info.id,
                modelId: info.modelID ? String(info.modelID).slice(0, 120) : undefined,
                providerId: info.providerID ? String(info.providerID).slice(0, 120) : undefined,
                input,
                output,
                reasoning,
                cacheRead: Number(cache.read) || 0,
                cacheWrite: Number(cache.write) || 0,
                cost: Number(info.cost) || 0,
              },
            })
          }
        }
      }
      if (event.type === "session.error") {
        const properties = event.properties || {}
        const error = properties.error || {}
        const detail =
          typeof error === "string"
            ? error
            : [error.name, error.data && error.data.message, error.message].filter(Boolean).join(": ") || JSON.stringify(error)
        trace({
          category: "session",
          status: "failed",
          sessionId: properties.sessionID,
          summary: "session error: " + detail.slice(0, 300),
        })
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
