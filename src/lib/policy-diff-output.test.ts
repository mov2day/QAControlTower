import { describe, expect, it } from 'vitest'
import { currentConfig, diffPolicy } from './policy-diff'
import type { Binding } from '../types'

const base = { agents: [], pipeline: [], budgets: {}, reviewPolicy: {}, mcpAccess: [], baseline: null, defaultModel: null, offline: null } as unknown as Binding

describe('test command output folders in the publish comparison', () => {
  it('names folders added since publishing', () => {
    const published = currentConfig(base)
    expect(diffPolicy(published, { ...base, commandOutputFolders: ['test-results'] } as Binding)).toEqual([
      { section: 'access', label: 'Test command output folders', detail: 'added test-results' },
    ])
  })
})
