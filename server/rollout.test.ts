import { describe, expect, it } from 'vitest'
import type { Binding } from '../src/types.js'
import { COMPILER_VERSION } from './compile.js'
import { findStale, rollout, staleReasons } from './rollout.js'

const binding = (
  id: string,
  overrides: Partial<Binding> & { deployment?: Record<string, unknown> | null } = {},
): Binding => {
  const { deployment, ...rest } = overrides
  return {
    id,
    repositoryName: `repo-${id}`,
    status: 'published',
    lastDeployment:
      deployment === null
        ? null
        : { compilerVersion: COMPILER_VERSION, orgPolicyHash: '', verification: { ok: true }, ...deployment },
    ...rest,
  } as unknown as Binding
}

describe('staleReasons', () => {
  it('has nothing to say about a current deployment, a draft or a revoked binding', () => {
    expect(staleReasons(binding('a'), '')).toEqual([])
    expect(staleReasons(binding('a', { status: 'draft' }), 'abc')).toEqual([])
    expect(staleReasons(binding('a', { status: 'revoked' }), 'abc')).toEqual([])
    expect(staleReasons(binding('a', { deployment: null }), 'abc')).toEqual([])
  })

  it('names every reason a deployment is out of date', () => {
    expect(staleReasons(binding('a', { deployment: { compilerVersion: 1 } }), '')).toEqual([
      'compiled by an older Tower',
    ])
    expect(staleReasons(binding('a'), 'newhash')).toEqual(['organisation policy changed'])
    expect(staleReasons(binding('a', { deployment: { verification: { ok: false } } }), '')).toEqual([
      'last deployment did not verify',
    ])
    expect(
      staleReasons(binding('a', { deployment: { compilerVersion: 1, orgPolicyHash: 'x' } }), 'y'),
    ).toHaveLength(2)
  })

  it('treats a deployment made before org policies existed as matching "no policy"', () => {
    expect(staleReasons(binding('a', { deployment: { orgPolicyHash: undefined } }), '')).toEqual([])
  })

  it('lists only the stale ones', () => {
    const stale = findStale([binding('a'), binding('b', { deployment: { compilerVersion: 1 } })], '')
    expect(stale).toEqual([
      { bindingId: 'b', repositoryName: 'repo-b', reasons: ['compiled by an older Tower'] },
    ])
  })
})

describe('rollout', () => {
  const ok = (version: number) => ({ policyVersion: version, lastDeployment: { verification: { ok: true } } })

  it('publishes in order, one at a time', async () => {
    const order: string[] = []
    let running = 0
    let overlap = false
    const outcomes = await rollout(
      [
        { id: 'a', repositoryName: 'A' },
        { id: 'b', repositoryName: 'B' },
      ],
      async (id) => {
        running++
        overlap ||= running > 1
        await new Promise((done) => setTimeout(done, 5))
        order.push(id)
        running--
        return ok(2)
      },
    )
    expect(order).toEqual(['a', 'b'])
    expect(overlap).toBe(false)
    expect(outcomes.map((o) => o.ok)).toEqual([true, true])
  })

  it('reports a failure and an unverified deployment without stopping the rest', async () => {
    const outcomes = await rollout(
      [
        { id: 'a', repositoryName: 'A' },
        { id: 'b', repositoryName: 'B' },
        { id: 'c', repositoryName: 'C' },
      ],
      async (id) => {
        if (id === 'a') throw new Error('Instruction changes need approval before publishing: planner.')
        if (id === 'b') return { policyVersion: 3, lastDeployment: { verification: { ok: false } } }
        return ok(4)
      },
    )
    expect(outcomes).toEqual([
      {
        bindingId: 'a',
        repositoryName: 'A',
        ok: false,
        error: 'Instruction changes need approval before publishing: planner.',
      },
      {
        bindingId: 'b',
        repositoryName: 'B',
        ok: false,
        policyVersion: 3,
        error: 'Published, but the deployment did not verify.',
      },
      { bindingId: 'c', repositoryName: 'C', ok: true, policyVersion: 4 },
    ])
  })
})
