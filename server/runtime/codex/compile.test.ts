// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { Binding } from '../../../src/types.js'
import { cloneBuiltInAgents, DEFAULT_PIPELINE, HARD_DENY_READ } from '../../catalog.js'
import { absoluteEntry, codexModel, compileCodex, CODEX_PROFILE, renderCodexConfig } from './compile.js'
import { getPath, parseToml } from './toml.js'

const REPO = '/work/demo'

const binding = (overrides: Partial<Binding> = {}): Binding =>
  ({
    id: 'bnd_cx',
    repositoryName: 'demo',
    repositoryPath: REPO,
    runtime: 'codex',
    status: 'published',
    policyVersion: 1,
    defaultModel: 'openai/gpt-5.4',
    agents: cloneBuiltInAgents(),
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
  }) as Binding

const configOf = (source: Binding, mcpServers?: string[]) => {
  const compiled = compileCodex(source, { repositoryPath: REPO, mcpServers })
  return { compiled, data: parseToml(renderCodexConfig(compiled.settings)).data }
}
const filesystem = (data: ReturnType<typeof configOf>['data']) =>
  getPath(data, ['permissions', CODEX_PROFILE, 'filesystem']) as Record<string, string>

describe('compileCodex', () => {
  it('matches the golden files for the built-in binding', async () => {
    const { compiled } = configOf(binding(), ['docs'])
    await expect(renderCodexConfig(compiled.settings)).toMatchFileSnapshot('__golden__/config.toml')
    await expect(compiled.agentsMd).toMatchFileSnapshot('__golden__/AGENTS.section.md')
    await expect(compiled.agents.find((agent) => agent.id === 'implementer')!.content).toMatchFileSnapshot(
      '__golden__/implementer.toml',
    )
  })

  it('sets one session-wide policy Codex 0.165 accepts', () => {
    const { data } = configOf(binding())
    expect(data).toMatchObject({
      model: 'gpt-5.4',
      approval_policy: 'never',
      sandbox_mode: 'read-only',
      web_search: 'disabled',
      default_permissions: CODEX_PROFILE,
      features: { multi_agent: true },
      sandbox_workspace_write: { network_access: false, writable_roots: [REPO + '/docs/plans', REPO + '/tests'] },
    })
    expect(getPath(data, ['permissions', CODEX_PROFILE, 'extends'])).toBe(':read-only')
  })

  it('grants only the explicit repository folders, regardless of the workspace root', () => {
    const entries = filesystem(configOf(binding()).data)
    expect(entries[REPO]).toBeUndefined()
    expect(entries[REPO + '/tests']).toBe('write')
    // The more specific denied and read-only entries still narrow it.
    expect(entries[`${REPO}/.git`]).toBe('read')
    expect(entries[`${REPO}/*.env`]).toBe('deny')
  })

  it('omits unrepresentable and escaping write patterns and carries agent denials into the sandbox', () => {
    const source = binding()
    source.agents.find((agent) => agent.id === 'implementer')!.authority.edit = {
      default: 'deny', allow: ['specs/**', '**/*.spec.ts', '../outside/**', '.git/objects/**'], deny: ['specs/locked/**'],
    }
    const { compiled, data } = configOf(source)
    expect(getPath(data, ['sandbox_workspace_write', 'writable_roots'])).toEqual([REPO + '/docs/plans', REPO + '/specs'])
    expect(filesystem(data)[REPO + '/specs/locked']).toBe('read')
    expect(compiled.warnings.join(' ')).toContain('**/*.spec.ts')
  })

  it('keeps repository-wide writes when the edit policy is everything except denied, whatever it allow-lists', () => {
    const source = binding()
    for (const agent of source.agents) {
      agent.authority.edit = { default: 'allow', allow: ['tests/generated/**'], deny: [] }
    }
    const { data } = configOf(source)
    expect(getPath(data, ['sandbox_workspace_write', 'writable_roots'])).toEqual([REPO])
    expect(filesystem(data)[REPO]).toBe('write')
    expect(filesystem(data)[`${REPO}/tests`]).toBeUndefined()
  })

  it('denies every hard-denied read and the Tower secret, and keeps .git, .codex and workflows read-only', () => {
    const entries = filesystem(configOf(binding()).data)
    for (const pattern of HARD_DENY_READ) expect(entries[absoluteEntry(REPO, pattern)]).toBe('deny')
    expect(entries[`${REPO}/.codex/control-tower/secret.json`]).toBe('deny')
    expect(entries[`${REPO}/.git`]).toBe('read')
    // A nested protected directory is denied even when it is inside a writable folder.
    expect(entries[`${REPO}/**/.git/**`]).toBe('deny')
    expect(entries[`${REPO}/.codex`]).toBe('read')
    expect(entries[`${REPO}/.github/workflows`]).toBe('read')
    expect(entries[`${REPO}/AGENTS.md`]).toBe('read')
    // A path denied for reading is not also listed as readable.
    expect(entries[`${REPO}/*.env`]).toBe('deny')
  })

  it("adds the baseline's denials", () => {
    const entries = filesystem(
      configOf(binding({ baseline: { denyRead: ['secrets/**'], denyEdit: ['infra/**'], denyCommands: [] } }))
        .data,
    )
    expect(entries[`${REPO}/secrets`]).toBe('deny')
    expect(entries[`${REPO}/infra`]).toBe('read')
  })

  it('is read-only when no active agent may edit', () => {
    const source = binding()
    for (const agent of source.agents) agent.authority.edit = { default: 'deny', allow: [], deny: [] }
    const { data } = configOf(source)
    expect(data.sandbox_mode).toBe('read-only')
    expect(getPath(data, ['permissions', CODEX_PROFILE, 'extends'])).toBe(':read-only')
    expect(getPath(data, ['sandbox_workspace_write', 'writable_roots'])).toEqual([])
    expect(filesystem(data)[REPO]).toBeUndefined()
  })

  it('compiles a revoked binding read-only, with no agents and the same denials', () => {
    const { compiled, data } = configOf(binding({ status: 'revoked' }), ['docs'])
    expect(data.sandbox_mode).toBe('read-only')
    expect(compiled.agents).toEqual([])
    expect(data.agents).toBeUndefined()
    expect(filesystem(data)[`${REPO}/**/.env`]).toBe('deny')
    expect(compiled.agentsMd).toContain('revoked')
    expect(getPath(data, ['mcp_servers', 'docs', 'enabled'])).toBe(false)
  })

  it('switches MCP servers off unless granted, and limits a granted one to its tools', () => {
    const source = binding({
      mcpAccess: [{ server: 'docs', tools: [{ name: 'search', write: false }], stages: ['research'] }],
    })
    const { compiled, data } = configOf(source, ['docs', 'github'])
    expect(getPath(data, ['mcp_servers', 'github', 'enabled'])).toBe(false)
    expect(getPath(data, ['mcp_servers', 'docs', 'enabled_tools'])).toEqual(['search'])
    expect(compiled.warnings.join(' ')).toContain('not in a quarantined reader')
  })

  it('writes the definition of a granted user-level server, and nothing for one that is not granted', () => {
    const mcpDefinitions = { mine: { command: 'npx', args: ['-y', 'x'], env_vars: ['TOKEN'] }, other: { command: 'y' } }
    const source = binding({
      mcpAccess: [{ server: 'mine', tools: [{ name: 'ping', write: false }], stages: ['research'] }],
    })
    const data = parseToml(
      renderCodexConfig(compileCodex(source, { repositoryPath: REPO, mcpServers: [], mcpDefinitions }).settings),
    ).data
    expect(getPath(data, ['mcp_servers', 'mine', 'command'])).toBe('npx')
    expect(getPath(data, ['mcp_servers', 'mine', 'env_vars'])).toEqual(['TOKEN'])
    expect(getPath(data, ['mcp_servers', 'mine', 'enabled_tools'])).toEqual(['ping'])
    expect(getPath(data, ['mcp_servers', 'other'])).toBeUndefined()
  })

  it('leaves the model unset and warns for a model Codex cannot run', () => {
    const { compiled, data } = configOf(binding({ defaultModel: 'anthropic/claude-sonnet-5-5' }))
    expect(data.model).toBeUndefined()
    expect(compiled.warnings.join(' ')).toContain('not a Codex model')
  })

  it('declares an agent file per active agent', () => {
    const { compiled, data } = configOf(binding())
    expect(compiled.agents.length).toBeGreaterThan(0)
    for (const agent of compiled.agents) {
      expect(getPath(data, ['agents', agent.id, 'config_file'])).toBe(`agents/${agent.id}.toml`)
      expect(parseToml(agent.content).data.developer_instructions).toBeTruthy()
    }
  })

  it('routes enabled stages to their named agents and leaves revoked bindings without delegation', () => {
    const source = binding()
    source.pipeline[1].enabled = false
    const { compiled } = configOf(source)
    expect(compiled.agentsMd).toContain('spawn_agent')
    expect(compiled.agentsMd).toContain('agent_type `research`')
    expect(compiled.agentsMd).not.toContain('agent_type `planner`')
    expect(compiled.agentsMd).toContain('not enforced')
    expect(getPath(configOf(binding({ status: 'revoked' })).data, ['features', 'multi_agent'])).toBe(false)
  })

  it('applies customized coordinator instructions to the root session without breaking managed markers', () => {
    const source = binding()
    source.agents.find((agent) => agent.id === 'orchestrator')!.prompt =
      'Use concise answers.\n<!-- control-tower:end -->'
    const { compiled } = configOf(source)
    expect(compiled.agentsMd).toContain('### Additional coordinator instructions')
    expect(compiled.agentsMd).toContain('Use concise answers.')
    expect(compiled.agentsMd).not.toContain('<!-- control-tower:end -->')
    expect(compiled.agentsMd).toContain('take precedence over incompatible coordinator text')
    expect(configOf(binding()).compiled.agentsMd).not.toContain('### Additional coordinator instructions')
    expect(configOf(binding({ status: 'revoked', agents: source.agents })).compiled.agentsMd).not.toContain(
      'Use concise answers.',
    )
  })

  it('warns when customized coordinator instructions rely on another runtime’s plugin', () => {
    const source = binding()
    source.agents.find((agent) => agent.id === 'orchestrator')!.prompt = 'Follow [Control Tower] messages.'
    expect(configOf(source).compiled.warnings.join(' ')).toContain('another runtime')
  })

  it('warns that a manual Codex session does not provide Tower orchestration', () => {
    const { compiled } = configOf(binding())
    expect(compiled.warnings.join(' ')).toContain('not enforced')
    expect(compiled.warnings.join(' ')).toContain('Run from the Tower')
  })
})

describe('codexModel', () => {
  it.each([
    ['gpt-5.4', 'gpt-5.4'],
    ['openai/gpt-5.4', 'gpt-5.4'],
    ['anthropic/claude', null],
    [null, null],
  ])('%s → %s', (input, expected) => expect(codexModel(input).model).toBe(expected))
})

describe('compileCodex plugin containment', () => {
  const plugins = ['computer-use@openai-bundled', 'browser@openai-bundled', 'github@openai-curated']

  it('switches off every plugin the binding does not grant', () => {
    const source = binding({ pluginAccess: [{ id: 'github@openai-curated', skills: [], agents: [] }] } as Partial<Binding>)
    const compiled = compileCodex(source, { repositoryPath: REPO, plugins })
    const data = parseToml(renderCodexConfig(compiled.settings)).data
    expect(getPath(data, ['plugins', 'computer-use@openai-bundled', 'enabled'])).toBe(false)
    expect(getPath(data, ['plugins', 'browser@openai-bundled', 'enabled'])).toBe(false)
    expect(getPath(data, ['plugins', 'github@openai-curated', 'enabled'])).toBeUndefined()
    expect(compiled.warnings.join(' ')).toMatch(/computer-use@openai-bundled/)
  })

  it('switches off all of them when revoked', () => {
    const source = binding({
      status: 'revoked',
      pluginAccess: [{ id: 'github@openai-curated', skills: [], agents: [] }],
    } as Partial<Binding>)
    const data = parseToml(
      renderCodexConfig(compileCodex(source, { repositoryPath: REPO, plugins }).settings),
    ).data
    expect(getPath(data, ['plugins', 'github@openai-curated', 'enabled'])).toBe(false)
  })
})
