// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { AgentConfig, Binding } from '../../../src/types.js'
import { cloneBuiltInAgents, DEFAULT_PIPELINE, HARD_DENY_EDIT, HARD_DENY_READ } from '../../catalog.js'
import {
  bashPatternToRule,
  claudeFetchRule,
  compileClaudeCode,
  mcpToolName,
  pathRule,
  renderAgentFile,
  renderCommandFile,
  toolsFor,
} from './compile.js'

const binding = (overrides: Partial<Binding> = {}): Binding => {
  const agents = cloneBuiltInAgents()
  agents.find((agent) => agent.id === 'reviewer')!.model = 'claude-haiku-5-5'
  return {
    id: 'bnd_cc',
    repositoryName: 'demo',
    repositoryPath: '/tmp/demo',
    runtime: 'claude-code',
    status: 'published',
    policyVersion: 1,
    defaultModel: 'claude-sonnet-5-5',
    agents,
    pipeline: structuredClone(DEFAULT_PIPELINE),
    budgets: { maxRunMinutes: 10, maxRepairAttempts: 2, maxReviewRounds: 2 },
    reviewPolicy: { assertionChanges: true, sensitivePaths: [] },
    revokedSkills: [],
    createdAt: '',
    updatedAt: '',
    publishedAt: null,
    revocation: null,
    lastDeployment: null,
    ...overrides,
  } as Binding
}

const agentOf = (id: string): AgentConfig => cloneBuiltInAgents().find((agent) => agent.id === id)!

describe('toolsFor', () => {
  it('gives Research read and search tools, delegation to its reader, and nothing that writes', () => {
    const tools = toolsFor(agentOf('research'))
    expect(tools).toEqual(expect.arrayContaining(['Read', 'Glob', 'Grep', 'Agent']))
    for (const forbidden of ['Edit', 'Write', 'Bash', 'WebFetch']) expect(tools).not.toContain(forbidden)
  })

  it('gives the Implementer edit tools and no shell, and the Executer a shell and no edit tools', () => {
    expect(toolsFor(agentOf('implementer'))).toEqual(expect.arrayContaining(['Edit', 'Write']))
    expect(toolsFor(agentOf('implementer'))).not.toContain('Bash')
    expect(toolsFor(agentOf('executer'))).toContain('Bash')
    expect(toolsFor(agentOf('executer'))).not.toContain('Edit')
  })

  it('gives the web reader only the fetch tool, and the Reviewer read-only tools', () => {
    expect(toolsFor(agentOf('web-reader'))).toEqual(expect.arrayContaining(['WebFetch']))
    for (const forbidden of ['Read', 'Edit', 'Write', 'Bash', 'Glob', 'Grep'])
      expect(toolsFor(agentOf('web-reader'))).not.toContain(forbidden)
    expect(toolsFor(agentOf('reviewer'))).toEqual(expect.arrayContaining(['Read']))
    expect(toolsFor(agentOf('reviewer'))).not.toContain('Edit')
  })

  it('gives no read or search tools to an agent whose read policy denies everything', () => {
    const agent = agentOf('research')
    agent.authority.read = { default: 'deny', allow: [], deny: [] }
    const tools = toolsFor(agent)
    for (const name of ['Read', 'Glob', 'Grep']) expect(tools).not.toContain(name)
  })

  it('names MCP tools the way Claude Code does', () => {
    expect(mcpToolName('docs', 'search')).toBe('mcp__docs__search')
  })
})

describe('rule conversion', () => {
  it('turns OpenCode command patterns into Claude prefix rules and keeps exact commands exact', () => {
    expect(bashPatternToRule('npm test*')).toBe('Bash(npm test:*)')
    expect(bashPatternToRule('rm -rf *')).toBe('Bash(rm -rf:*)')
    expect(bashPatternToRule('npm run test:e2e -- cart')).toBe('Bash(npm run test:e2e -- cart)')
  })

  it('roots repository paths at the project and leaves any-depth patterns alone', () => {
    expect(pathRule('Edit', 'src/**')).toBe('Edit(./src/**)')
    expect(pathRule('Read', '**/.env')).toBe('Read(**/.env)')
    expect(pathRule('Read', '*.pem')).toBe('Read(*.pem)')
  })
})

describe('compileClaudeCode', () => {
  const config = compileClaudeCode(binding())

  it('never prompts, never bypasses, and never asks', () => {
    expect(config.settings.permissions.defaultMode).toBe('dontAsk')
    const everything = JSON.stringify(config)
    expect(everything).not.toMatch(/bypassPermissions|"ask"/)
    expect(config.settings.disableAllHooks).toBe(false)
  })

  it('denies the hard-deny paths, the Claude configuration and the signing secret to every agent', () => {
    const deny = config.settings.permissions.deny
    for (const pattern of HARD_DENY_READ) expect(deny).toContain(pathRule('Read', pattern))
    for (const pattern of HARD_DENY_EDIT) expect(deny).toContain(pathRule('Edit', pattern))
    expect(deny).toEqual(
      expect.arrayContaining([
        'Edit(./.claude/**)',
        'Edit(CLAUDE.md)',
        'Read(./.claude/control-tower/secret.json)',
        'Read(**/.claude/control-tower/secret.json)',
        'Bash(git push:*)',
      ]),
    )
  })

  it('registers the hook on every event with failure meaning block', () => {
    const hooks = config.settings.hooks
    for (const event of [
      'PreToolUse',
      'PostToolUse',
      'PostToolUseFailure',
      'SubagentStart',
      'SubagentStop',
      'SessionStart',
      'UserPromptSubmit',
    ]) {
      expect(hooks[event], event).toBeDefined()
      for (const group of hooks[event]) {
        for (const hook of group.hooks) expect(hook.onFailure).toBe('block')
      }
    }
    expect(hooks.PreToolUse[0].matcher).toBe('*')
  })

  it('gives only the orchestrator a delegation allowlist', () => {
    const orchestrator = config.agents.orchestrator.tools.find((tool) => tool.startsWith('Agent('))!
    expect(orchestrator).toContain('research')
    expect(orchestrator).toContain('reviewer')
    expect(config.agents.research.tools).toContain('Agent')
    expect(config.agents.research.tools.some((tool) => tool.startsWith('Agent('))).toBe(false)
    expect(config.agents.research.disallowedTools).toEqual([])
    expect(config.agents.implementer.tools.some((tool) => tool.startsWith('Agent'))).toBe(false)
  })

  it('makes the orchestrator the default agent and passes models through', () => {
    expect(config.defaultAgent).toBe('orchestrator')
    expect(config.settings.agent).toBe('orchestrator')
    expect(config.agents.research.model).toBe('claude-sonnet-5-5')
    expect(config.agents.reviewer.model).toBe('claude-haiku-5-5')
    const none = compileClaudeCode(binding({ defaultModel: null }))
    expect(none.agents.research.model).toBeUndefined()
  })

  it('allows what the agents may use, and scopes shell and fetch by pattern', () => {
    const allow = config.settings.permissions.allow
    expect(allow).toEqual(expect.arrayContaining(['Read', 'Glob', 'Grep', 'Agent', 'TodoWrite']))
    expect(allow).toContain('Bash(npm test:*)')
    expect(allow).not.toContain('Bash')
  })

  it('removes revoked skills from every agent', () => {
    const b = binding({ revokedSkills: [{ id: 'old', reason: 'retired', at: 'x' }] })
    b.agents.find((agent) => agent.id === 'research')!.skills = ['old', 'keep']
    expect(compileClaudeCode(b).agents.research.skills).toEqual(['keep'])
  })

  it('writes the orchestrator its pipeline and renders agent and command files as Claude Code reads them', () => {
    const file = renderAgentFile(config.agents.orchestrator)
    expect(file.startsWith('---\nname: orchestrator\n')).toBe(true)
    expect(file).toContain('permissionMode: dontAsk')
    expect(file).toContain('tools:\n  - ')
    expect(file).toContain("This repository's pipeline")
    expect(file.endsWith('\n')).toBe(true)
    const approve = renderCommandFile(config.commands.find((command) => command.name === 'approve')!)
    expect(approve).toContain('disable-model-invocation: true')
    expect(config.commands.map((command) => command.name)).toEqual(['approve', 'reject', 'scope'])
  })

  it('is deterministic', () => {
    expect(JSON.stringify(compileClaudeCode(binding()))).toBe(JSON.stringify(config))
  })
})

describe('claudeFetchRule', () => {
  it('gives an exact host its domain rule whatever the path, port or scheme narrows to', () => {
    expect(claudeFetchRule('https://Docs.Example.com/guide/*')).toEqual({
      rule: 'WebFetch(domain:docs.example.com)',
      hookOnly: false,
    })
    expect(claudeFetchRule('*://x.com/*')).toEqual({ rule: 'WebFetch(domain:x.com)', hookOnly: false })
    expect(claudeFetchRule('x.com:8443')?.rule).toBe('WebFetch(domain:x.com)')
  })

  it('gives a wildcard host its subdomain domain rule, and only a catch-all the plain tool rule', () => {
    expect(claudeFetchRule('https://*.example.com/*')).toEqual({
      rule: 'WebFetch(domain:*.example.com)',
      hookOnly: false,
    })
    expect(claudeFetchRule('https://*/*')).toEqual({ rule: 'WebFetch', hookOnly: true })
  })

  it('refuses a pattern that is not a destination, and compile warns about each kind', () => {
    expect(claudeFetchRule('ftp://x.com/*')).toBeNull()
    const web = binding()
    const reader = web.agents.find((agent) => agent.id === 'web-reader')!
    reader.authority.webfetch = { default: 'deny', allow: ['https://*/*', 'ftp://x.com/*'], deny: [] }
    const { warnings, settings } = compileClaudeCode(web)
    expect(settings.permissions.allow).toContain('WebFetch')
    expect(warnings.join('\n')).toMatch(/allows any host/)
    expect(warnings.join('\n')).toMatch(/not a readable destination/)
  })
})
