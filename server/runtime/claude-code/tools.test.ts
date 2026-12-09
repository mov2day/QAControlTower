// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { effectiveModelProblem, isFullModelId, modelProblem } from './models.js'
import { canonicalTool, RUN_COMMAND_TOOL, toNeutral } from './tools.js'

const call = (tool: string, input: unknown) => {
  const translated = toNeutral(tool, input)
  return translated.kind === 'decide' ? translated.call : translated.kind
}

describe('toNeutral', () => {
  it('maps file tools to read and edit', () => {
    expect(call('Read', { file_path: '/r/a.ts' })).toEqual({ tool: 'read', target: '/r/a.ts' })
    expect(call('Grep', { pattern: 'x', path: 'src' })).toEqual({ tool: 'read', target: 'src' })
    expect(call('Glob', { pattern: '**/*.ts' })).toEqual({ tool: 'read', target: '.' })
    expect(call('Edit', { file_path: '/r/.env' })).toEqual({ tool: 'edit', target: '/r/.env' })
    expect(call('Write', { file_path: '/r/b.ts' })).toEqual({ tool: 'edit', target: '/r/b.ts' })
    expect(call('NotebookEdit', { notebook_path: '/r/n.ipynb' })).toEqual({
      tool: 'edit',
      target: '/r/n.ipynb',
    })
  })

  it('maps shell, web, skills and both delegation names', () => {
    expect(call('Bash', { command: 'npm test' })).toEqual({ tool: 'shell', target: 'npm test' })
    expect(call('WebFetch', { url: 'https://x.dev' })).toEqual({ tool: 'fetch', target: 'https://x.dev' })
    expect(call('WebSearch', { query: 'q' })).toEqual({ tool: 'search', target: 'q' })
    expect(call('Agent', { subagent_type: 'web-reader' })).toEqual({ tool: 'delegate', target: 'web-reader' })
    expect(call('Task', { subagent_type: 'web-reader' })).toEqual({ tool: 'delegate', target: 'web-reader' })
    expect(call('Agent', { prompt: 'x' })).toEqual({ tool: 'delegate', target: 'general-purpose' })
    expect(call('Skill', { skill: 'tdd' })).toEqual({ tool: 'skill', target: 'tdd' })
  })

  it("decides the Tower's command tool as the command line it runs", () => {
    expect(call(RUN_COMMAND_TOOL, { argv: ['npm', 'test'] })).toEqual({ tool: 'shell', target: 'npm test' })
  })

  it('maps other MCP tools to their Tower key, and refuses names it does not know', () => {
    expect(call('mcp__github__get_issue', {})).toEqual({ tool: 'mcp', target: 'github_get_issue' })
    expect(call('TodoWrite', {})).toBe('free')
    expect(call('SubagentHandback', {})).toBe('free')
    expect(call('Monitor', {})).toBe('unknown')
    expect(call('BashOutput', {})).toBe('unknown')
  })

  it('records denials under the names every runtime uses', () => {
    expect(canonicalTool({ tool: 'shell', target: 'x' })).toBe('bash')
    expect(canonicalTool({ tool: 'delegate', target: 'x' })).toBe('task')
    expect(canonicalTool({ tool: 'mcp', target: 'github_get_issue' })).toBe('github_get_issue')
  })
})

describe('model ids', () => {
  it('accepts full ids and refuses aliases', () => {
    for (const id of ['claude-sonnet-5-5', 'claude-fable-5-1', 'claude-haiku-4-5-20251001']) {
      expect(isFullModelId(id)).toBe(true)
    }
    for (const id of ['sonnet', 'opus', 'haiku', 'fable', 'inherit', 'claude-sonnet', 'opus[1m]', 'gpt-5']) {
      expect(isFullModelId(id)).toBe(false)
    }
    expect(modelProblem('sonnet', 'Agent "research"')).toMatch(/not a full Claude model id/)
    expect(modelProblem(null, 'Agent "research"')).toMatch(/has no model/)
    expect(modelProblem('claude-sonnet-5-5', 'x')).toBeNull()
  })

  it('names both models when the one that ran is not the bound one', () => {
    expect(effectiveModelProblem('claude-sonnet-5-5', ['claude-sonnet-5-5'])).toBeNull()
    expect(effectiveModelProblem('claude-sonnet-5-5', ['claude-sonnet-5-5', 'gpt-x'])).toBe(
      'The stage was bound to claude-sonnet-5-5 but ran on gpt-x.',
    )
  })
})
