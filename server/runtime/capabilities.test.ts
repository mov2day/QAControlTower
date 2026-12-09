import { describe, expect, it } from 'vitest'
import { GUARANTEE_IDS } from '../../src/types.js'
import { CAPABILITIES, GUARANTEES, levelOf, levelRank, requirementProblems } from './capabilities.js'

describe('guarantee levels', () => {
  it('orders levels weakest first', () => {
    expect(levelRank('not-available')).toBeLessThan(levelRank('proposed'))
    expect(levelRank('proposed')).toBeLessThan(levelRank('configured'))
    expect(levelRank('configured')).toBeLessThan(levelRank('verified'))
  })

  it('describes every guarantee', () => {
    for (const id of GUARANTEE_IDS) expect(GUARANTEES[id].title).toBeTruthy()
  })

  it('names evidence for every entry above proposed', () => {
    const unsupported = CAPABILITIES.filter(
      (entry) => levelRank(entry.level) > levelRank('proposed') && !entry.evidence,
    )
    expect(unsupported).toEqual([])
  })

  it('has one entry per runtime, path and guarantee', () => {
    const keys = CAPABILITIES.map((entry) => `${entry.runtime}/${entry.path}/${entry.guarantee}`)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('treats a guarantee without an entry as not available', () => {
    expect(levelOf('codex', 'manual', 'G10').level).toBe('not-available')
  })

  it('holds verified only on the versions its evidence covered', () => {
    expect(levelOf('opencode', 'tower', 'G3', { version: '1.18.23' }).level).toBe('verified')
    const other = levelOf('opencode', 'tower', 'G3', { version: '1.20.0' })
    expect(other.level).toBe('configured')
    expect(other.capped).toMatch(/1\.18\.23, 1\.19\.3 only; this is 1\.20\.0/)
    expect(levelOf('opencode', 'tower', 'G3', { version: null }).level).toBe('configured')
  })

  it('applies a platform-limited entry only on its platforms', () => {
    CAPABILITIES.push({
      runtime: 'codex',
      path: 'tower',
      guarantee: 'G10',
      level: 'configured',
      platforms: ['darwin'],
      note: 'test',
      evidence: 'test',
    })
    try {
      expect(levelOf('codex', 'tower', 'G10', { platform: 'darwin' }).level).toBe('configured')
      expect(levelOf('codex', 'tower', 'G10', { platform: 'linux' }).level).toBe('not-available')
    } finally {
      CAPABILITIES.pop()
    }
  })
})

describe('required guarantees', () => {
  const context = { platform: 'darwin' as const, version: '1.18.23', executors: ['tower-seatbelt'] }

  it('requires nothing unless the binding says so', () => {
    expect(requirementProblems({}, context)).toEqual([])
    expect(requirementProblems({ runtime: 'claude-code', requiredGuarantees: [] }, context)).toEqual([])
  })

  it('accepts a verified guarantee', () => {
    expect(requirementProblems({ requiredGuarantees: ['G3', 'G5'] }, context)).toEqual([])
  })

  it('names the guarantee, the runtime and its level when one is unmet', () => {
    const problems = requirementProblems({ runtime: 'claude-code', requiredGuarantees: ['G8'] }, context)
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/G8 .* on claude-code it is configured/)
  })

  it('refuses a verified guarantee on a version it was not verified on, and says why', () => {
    const [problem] = requirementProblems({ requiredGuarantees: ['G3'] }, { ...context, version: '1.20.0' })
    expect(problem).toMatch(/configured\. Verified on 1\.18\.23, 1\.19\.3 only/)
  })

  it('refuses G6 on a machine without a sandboxed executor', () => {
    const problems = requirementProblems({ requiredGuarantees: ['G6'] }, { ...context, executors: [] })
    expect(problems.some((problem) => /no sandboxed executor/.test(problem))).toBe(true)
  })
})
