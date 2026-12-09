import { describe, expect, it } from 'vitest'
import { diffPolicy, currentConfig } from './policy-diff'
import type { Binding } from '../types'

const base = { agents: [], pipeline: [], budgets: {}, reviewPolicy: {}, mcpAccess: [], baseline: null, defaultModel: null, offline: null } as unknown as Binding

describe('plugin changes in the publish comparison', () => {
  it('names a plugin that was allowed since publishing', () => {
    const published = currentConfig(base)
    const saved = { ...base, pluginAccess: [{ id: 'gh@mk', skills: ['gh:pr'], agents: [] }] } as Binding
    expect(diffPolicy(published, saved)).toEqual([
      { section: 'skills', label: 'Plugin gh@mk', detail: 'allowed (added gh:pr)' },
    ])
  })
  it('names a plugin that was removed', () => {
    const published = currentConfig({ ...base, pluginAccess: [{ id: 'gh@mk', skills: [], agents: [] }] } as Binding)
    expect(diffPolicy(published, base)).toEqual([{ section: 'skills', label: 'Plugin gh@mk', detail: 'removed' }])
  })
})
