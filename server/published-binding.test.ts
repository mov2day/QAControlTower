import { describe, expect, it } from 'vitest'
import { publishedBinding } from './org-policy.js'
import type { Binding } from '../src/types.js'

const binding = (over: Partial<Binding> = {}) =>
  ({
    agents: [], pipeline: [{ stage: 'research', enabled: true, review: 'never' }], budgets: {}, reviewPolicy: {},
    mcpAccess: [], pluginAccess: [], baseline: null, defaultModel: null, offline: null, revokedSkills: [],
    status: 'published', ...over,
  }) as unknown as Binding

describe('publishedBinding', () => {
  it('ignores unpublished edits to plugins and gates', () => {
    const published = binding()
    const live = binding({
      pluginAccess: [{ id: 'new@m', skills: [], agents: [] }],
      pipeline: [{ stage: 'research', enabled: false, review: 'always' }] as never,
      lastDeployment: { config: structuredClone({ ...published, revokedSkills: [] }) } as never,
    })
    const seen = publishedBinding(live)
    expect(seen.pluginAccess ?? []).toEqual([])
    expect(seen.pipeline[0]).toMatchObject({ enabled: true, review: 'never' })
  })
  it('keeps revocation live and does not mutate the saved binding', () => {
    const live = binding({
      status: 'revoked',
      pluginAccess: [{ id: 'new@m', skills: [], agents: [] }],
      lastDeployment: { config: structuredClone(binding()) } as never,
    })
    expect(publishedBinding(live).status).toBe('revoked')
    expect(live.pluginAccess).toHaveLength(1)
  })
  it('returns a binding with no deployment unchanged', () => {
    const live = binding()
    expect(publishedBinding(live)).toBe(live)
  })
})
