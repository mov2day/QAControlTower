import { useState } from 'react'
import { api } from '../api'
import {
  describeRule,
  isCatchAll,
  LAYER_LABEL,
  type RuleKind,
  type RulesCheck,
  type RuleRow,
} from '../lib/rules'
import type { PatternPolicy } from '../types'
import { FolderPicker } from './FolderPicker'
import { ConfirmDialog } from './ui/ConfirmDialog'

interface Props {
  kind: RuleKind
  label: string
  hint: string
  agentId: string
  bindingId: string
  policy: PatternPolicy
  check: RulesCheck | null
  onChange: (policy: PatternPolicy) => void
  presets?: { label: string; hint: string; allow: string[] }[]
}

const NOUN: Record<RuleKind, { add: string; tryTool: string; tryPlaceholder: string; tryLabel: string }> = {
  read: {
    add: 'a path pattern, e.g. docs/**',
    tryTool: 'read',
    tryPlaceholder: 'src/cart/pricing.ts',
    tryLabel: 'Try a path',
  },
  edit: {
    add: 'a path pattern, e.g. tests/generated/**',
    tryTool: 'write',
    tryPlaceholder: 'src/cart/pricing.ts',
    tryLabel: 'Try a path',
  },
  bash: {
    add: 'a command, e.g. npm test*',
    tryTool: 'bash',
    tryPlaceholder: 'git push origin main',
    tryLabel: 'Try a command',
  },
  webfetch: {
    add: 'a URL pattern, e.g. https://staging.example.test/*',
    tryTool: 'webfetch',
    tryPlaceholder: 'https://example.com/',
    tryLabel: 'Try a URL',
  },
}

const LOCKED_LAYERS = ['builtin', 'baseline', 'organisation'] as const

/**
 * One kind of access (read, edit, shell, network) for one agent: where each rule comes from, what it
 * matches, what is wrong with it, and what the whole set means in a sentence.
 */
export function RulesEditor({
  kind,
  label,
  hint,
  agentId,
  bindingId,
  policy,
  check,
  onChange,
  presets,
}: Props) {
  const [effect, setEffect] = useState<'allow' | 'deny'>('allow')
  const [draft, setDraft] = useState('')
  const [picking, setPicking] = useState(false)
  const [target, setTarget] = useState('')
  const [tried, setTried] = useState<{ allowed: boolean; text: string } | null>(null)
  // A change that widens what the agent may do, held until the person confirms it.
  const [asking, setAsking] = useState<{
    title: string
    body: string
    confirmLabel: string
    phrase?: string
    run: () => void
  } | null>(null)
  const noun = NOUN[kind]
  const mode = policy.default === 'deny' ? 'allowlist' : 'blocklist'

  const addRule = (pattern: string, as: 'allow' | 'deny' = effect) => {
    const value = pattern.trim()
    if (!value || policy[as].includes(value)) return false
    if (as === 'allow' && isCatchAll(kind, value)) {
      const verb = kind === 'edit' ? 'change' : kind === 'read' ? 'read' : kind === 'bash' ? 'run' : 'fetch'
      setAsking({
        title: `Allow "${value}"?`,
        body: `It allows the agent to ${verb} everything that is not denied.`,
        confirmLabel: 'Allow everything',
        phrase: 'EVERYTHING',
        run: () => {
          onChange({ ...policy, [as]: [...policy[as], value] })
          setDraft('')
          setPicking(false)
        },
      })
      return false
    }
    onChange({ ...policy, [as]: [...policy[as], value] })
    return true
  }

  const move = (row: RuleRow, to: 'allow' | 'deny') => {
    if (row.effect === to || policy[to].includes(row.pattern)) return
    onChange({
      ...policy,
      [row.effect]: policy[row.effect].filter((item) => item !== row.pattern),
      [to]: [...policy[to], row.pattern],
    })
  }

  const remove = (row: RuleRow) =>
    onChange({ ...policy, [row.effect]: policy[row.effect].filter((item) => item !== row.pattern) })

  const setMode = (next: 'allowlist' | 'blocklist') => {
    if (next === mode) return
    if (next === 'blocklist' && kind !== 'read') {
      const what = kind === 'edit' ? 'change any file' : kind === 'bash' ? 'run any command' : 'fetch any URL'
      setAsking({
        title: 'Allow everything except what is denied?',
        body: `In this mode the agent may ${what} except what is denied. An allowlist is safer.`,
        confirmLabel: 'Switch to blocklist',
        phrase: 'EVERYTHING',
        run: () => onChange({ ...policy, default: 'allow' }),
      })
      return
    }
    onChange({ ...policy, default: next === 'allowlist' ? 'deny' : 'allow' })
  }

  const applyPreset = (allow: string[]) => {
    const run = () => onChange({ ...policy, default: 'deny', allow })
    if (policy.allow.length === 0) return run()
    setAsking({
      title: 'Replace the allowed patterns?',
      body: `The ${policy.allow.length} allowed ${policy.allow.length === 1 ? 'pattern' : 'patterns'} here now are replaced by the preset's. Denied patterns stay.`,
      confirmLabel: 'Replace patterns',
      run,
    })
  }

  const rows = check?.rows ?? []
  const own = rows.filter((row) => row.layer === 'agent')
  // Until the check answers, show the saved rules so the list never flickers empty.
  const fallbackOwn: RuleRow[] = [
    ...policy.allow.map((pattern) => ({
      effect: 'allow' as const,
      pattern,
      layer: 'agent' as const,
      locked: false,
      matches: null,
      sample: [],
    })),
  ]
  const shown = check ? own : fallbackOwn

  const tryIt = async () => {
    setTried(null)
    try {
      const result = await api.probe(bindingId, { agentId, tool: noun.tryTool, target })
      setTried({
        allowed: result.allowed,
        text: result.allowed
          ? `Allowed: ${describeRule(result.ruleId)}.`
          : `Denied: ${describeRule(result.ruleId)}.`,
      })
    } catch (caught) {
      setTried({ allowed: false, text: caught instanceof Error ? caught.message : 'Could not check.' })
    }
  }

  return (
    <div className="field rules" data-kind={kind}>
      {asking && (
        <ConfirmDialog
          title={asking.title}
          confirmLabel={asking.confirmLabel}
          danger={Boolean(asking.phrase)}
          phrase={asking.phrase}
          onClose={() => setAsking(null)}
          onConfirm={() => {
            asking.run()
            setAsking(null)
          }}
        >
          <p>{asking.body}</p>
        </ConfirmDialog>
      )}
      <label>{label}</label>
      {check && <p className="rules-summary">{check.summary}</p>}
      <p className="hint">{hint}</p>

      {presets && presets.length > 0 && (
        <div className="presets" role="group" aria-label="Starting points">
          <span className="hint">Start from:</span>
          {presets.map((preset) => (
            <button
              key={preset.label}
              type="button"
              title={preset.hint}
              onClick={() => applyPreset(preset.allow)}
            >
              {preset.label}
            </button>
          ))}
        </div>
      )}

      {LOCKED_LAYERS.map((layer) => {
        const group = rows.filter((row) => row.layer === layer)
        if (group.length === 0) return null
        return (
          <details key={layer} className={`rule-group ${layer}`}>
            <summary>
              {LAYER_LABEL[layer]} ({group.length})
            </summary>
            <ul>
              {group.map((row) => (
                <li key={row.pattern}>
                  <span className="effect deny">Deny</span> <code>{row.pattern}</code>
                </li>
              ))}
            </ul>
            <p className="hint">
              {layer === 'builtin'
                ? 'Always applied. These cannot be changed.'
                : layer === 'baseline'
                  ? 'Set under Gates & budgets. Applies to every agent here.'
                  : 'Set by an admin. A repository cannot widen it.'}
            </p>
          </details>
        )
      })}

      <ul className="rule-rows">
        {shown.map((row) => {
          const rowFindings =
            check?.findings.filter(
              (finding) => finding.pattern === row.pattern && finding.level !== 'info',
            ) ?? []
          return (
            <li
              key={`${row.effect}:${row.pattern}`}
              className={`rule-row ${row.effect}${row.shadowedBy ? ' shadowed' : ''}`}
            >
              <select
                aria-label={`Rule type for ${row.pattern}`}
                value={row.effect}
                onChange={(event) => move(row, event.target.value as 'allow' | 'deny')}
              >
                <option value="allow">Allow</option>
                <option value="deny">Deny</option>
              </select>
              <code className="pattern">{row.pattern}</code>
              {row.matches !== null && (
                <span className={`matches${row.matches === 0 ? ' none' : ''}`} title={row.sample.join('\n')}>
                  {row.matches === 0
                    ? 'no files yet'
                    : `${row.matches} ${row.matches === 1 ? 'file' : 'files'}`}
                </span>
              )}
              {row.shadowedBy && <span className="chip warn">never applies</span>}
              {row.coveredBy && <span className="chip">covered by {row.coveredBy}</span>}
              {rowFindings.some((finding) => finding.level === 'confirm') && (
                <span className="chip warn">very broad</span>
              )}
              <button type="button" aria-label={`Remove ${row.pattern}`} onClick={() => remove(row)}>
                ×
              </button>
            </li>
          )
        })}
        {shown.length === 0 && (
          <li className="empty">
            {mode === 'allowlist'
              ? 'Nothing is allowed yet, so this agent can do none of this.'
              : 'No agent-specific rules.'}
          </li>
        )}
      </ul>

      <div className="row rule-add">
        <select
          aria-label="New rule type"
          value={effect}
          onChange={(event) => setEffect(event.target.value as 'allow' | 'deny')}
        >
          <option value="allow">Allow</option>
          <option value="deny">Deny</option>
        </select>
        <input
          aria-label={`New ${label.toLowerCase()} rule`}
          value={draft}
          placeholder={`add ${noun.add}`}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && addRule(draft)) setDraft('')
          }}
        />
        <button
          type="button"
          onClick={() => {
            if (addRule(draft)) setDraft('')
          }}
        >
          Add
        </button>
        {(kind === 'read' || kind === 'edit') && (
          <button type="button" onClick={() => setPicking(!picking)} aria-expanded={picking}>
            Choose from the repository
          </button>
        )}
      </div>
      {picking && (
        <FolderPicker
          bindingId={bindingId}
          onClose={() => setPicking(false)}
          onPick={(pattern) => {
            if (addRule(pattern)) setPicking(false)
          }}
        />
      )}

      <fieldset className="rule-mode">
        <legend className="sr-only">How the list is used</legend>
        <label className="inline">
          <input
            type="radio"
            name={`mode-${agentId}-${kind}`}
            checked={mode === 'allowlist'}
            onChange={() => setMode('allowlist')}
          />
          Only the allowed {kind === 'bash' ? 'commands' : kind === 'webfetch' ? 'URLs' : 'paths'}
        </label>
        <label className="inline">
          <input
            type="radio"
            name={`mode-${agentId}-${kind}`}
            checked={mode === 'blocklist'}
            onChange={() => setMode('blocklist')}
          />
          Everything except what is denied
        </label>
      </fieldset>

      {check && check.findings.length > 0 && (
        <ul className="findings">
          {check.findings.map((finding, index) => (
            <li key={`${finding.code}-${index}`} className={finding.level}>
              {finding.message}
            </li>
          ))}
        </ul>
      )}

      <div className="row try-rule">
        <input
          aria-label={noun.tryLabel}
          value={target}
          placeholder={noun.tryPlaceholder}
          onChange={(event) => setTarget(event.target.value)}
          onKeyDown={(event) => event.key === 'Enter' && target.trim() && void tryIt()}
        />
        <button type="button" disabled={target.trim() === ''} onClick={() => void tryIt()}>
          {noun.tryLabel}
        </button>
      </div>
      {tried && (
        <p className={`probe-result ${tried.allowed ? 'allowed' : 'denied'}`} role="status">
          {tried.text}
        </p>
      )}
    </div>
  )
}
