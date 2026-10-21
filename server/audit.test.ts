import { describe, expect, it } from 'vitest'
import type { TowerState } from '../src/types.js'
import { AUDIT_CAP, appendAudit, trimAuditWindow, verifyAuditChain } from './audit.js'

const entry = (title: string) => ({
  kind: 'system' as const,
  title,
  detail: '',
  bindingId: null,
  runId: null,
  stage: null,
  policyVersion: null,
  ruleId: null,
  actor: 'tester',
})

const stateWith = (count: number): TowerState => {
  const state = { bindings: [], runs: [], audit: [], settings: { repositoryRoots: [] } } as TowerState
  for (let i = 0; i < count; i++) appendAudit(state, entry(`event ${i}`))
  return state
}

describe('audit hash chain', () => {
  it('verifies an untouched log', () => {
    const result = verifyAuditChain(stateWith(5).audit)
    expect(result).toMatchObject({ ok: true, checked: 5, unchained: 0 })
  })

  it('detects an edited event', () => {
    const state = stateWith(4)
    state.audit[2].detail = 'rewritten'
    const result = verifyAuditChain(state.audit)
    expect(result.ok).toBe(false)
    expect(result.problems[0]).toContain(state.audit[2].id)
  })

  it('detects a removed event', () => {
    const state = stateWith(4)
    state.audit.splice(2, 1)
    expect(verifyAuditChain(state.audit).ok).toBe(false)
  })

  it('detects an unchained event inserted after the chain began', () => {
    const state = stateWith(3)
    state.audit.unshift({ ...state.audit[0], id: 'evt_forged', hash: undefined, prevHash: undefined })
    expect(verifyAuditChain(state.audit).ok).toBe(false)
  })

  it('accepts legacy events before the chain and a trimmed chain start', () => {
    const state = stateWith(3)
    state.audit.push({ ...state.audit[0], id: 'evt_legacy', hash: undefined, prevHash: undefined })
    const withLegacy = verifyAuditChain(state.audit)
    expect(withLegacy).toMatchObject({ ok: true, checked: 3, unchained: 1 })

    state.audit.pop()
    state.audit.pop()
    expect(verifyAuditChain(state.audit).ok).toBe(true)
  })

  it('trims only the in-memory window, and only when asked', () => {
    const state = stateWith(AUDIT_CAP + 5)
    expect(state.audit).toHaveLength(AUDIT_CAP + 5)
    trimAuditWindow(state)
    expect(state.audit).toHaveLength(AUDIT_CAP)
    expect(verifyAuditChain(state.audit).ok).toBe(true)
  })
})
