// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { CodexSetting } from './compile.js'
import {
  AGENTS_BEGIN,
  AGENTS_END,
  InvalidCodexFileError,
  mergeAgentsMd,
  mergeCodexConfig,
  type CodexManifest,
} from './merge.js'
import { getPath, parseToml } from './toml.js'

const settings: CodexSetting[] = [
  { path: ['model'], value: 'gpt-5.4' },
  { path: ['sandbox_mode'], value: 'workspace-write' },
  { path: ['features', 'multi_agent'], value: false },
  { path: ['permissions', 'control_tower', 'filesystem', '/r/**/.env'], value: 'deny' },
]

const persons = `# mine
model = "o3"
personality = "terse"

[features]
memories = true # keep me

[mcp_servers.docs]
command = "docs-mcp"
`

const manifestOf = (owned: CodexManifest['settings']): CodexManifest => ({
  schema: 1,
  settings: owned,
  files: [],
})

describe('mergeCodexConfig', () => {
  it("keeps the person's keys and comments on the first deploy and says what it replaced", () => {
    const merged = mergeCodexConfig(persons, settings, null)
    const { data } = parseToml(merged.text)
    expect(data).toMatchObject({ model: 'gpt-5.4', personality: 'terse', sandbox_mode: 'workspace-write' })
    expect(getPath(data, ['features', 'memories'])).toBe(true)
    expect(getPath(data, ['features', 'multi_agent'])).toBe(false)
    expect(getPath(data, ['mcp_servers', 'docs', 'command'])).toBe('docs-mcp')
    expect(merged.text).toContain('# mine\n')
    expect(merged.text).toContain('memories = true # keep me')
    expect(merged.changes).toEqual([
      `The person's model = "o3" in .codex/config.toml was replaced by model = "gpt-5.4".`,
    ])
    expect(merged.settings.map((entry) => entry.path)).toEqual(settings.map((setting) => setting.path))
  })

  it('restores a Tower key the person edited, records it, and keeps what they added since', () => {
    const first = mergeCodexConfig(persons, settings, null)
    // A root key goes above the first table; at the end of the file it would belong to the last table.
    const edited = `notify = ["say"]\n${first.text.replace('sandbox_mode = "workspace-write"', 'sandbox_mode = "danger-full-access"')}`
    const second = mergeCodexConfig(edited, settings, manifestOf(first.settings))
    const { data } = parseToml(second.text)
    expect(data.sandbox_mode).toBe('workspace-write')
    expect(data.notify).toEqual(['say'])
    expect(second.changes).toEqual([
      'sandbox_mode = "danger-full-access" was edited in .codex/config.toml; the Tower restored sandbox_mode = "workspace-write".',
    ])
  })

  it('leaves the file byte-identical when nothing changed', () => {
    const first = mergeCodexConfig(persons, settings, null)
    const again = mergeCodexConfig(first.text, settings, manifestOf(first.settings))
    expect(again.text).toBe(first.text)
    expect(again.changes).toEqual([])
  })

  it('removes a key the Tower no longer wants', () => {
    const first = mergeCodexConfig(persons, settings, null)
    const fewer = settings.filter((setting) => setting.path[0] !== 'permissions')
    const second = mergeCodexConfig(first.text, fewer, manifestOf(first.settings))
    expect(getPath(parseToml(second.text).data, ['permissions'])).toBeUndefined()
    expect(second.changes[0]).toContain('no longer set by the Tower')
  })

  it('writes a fresh file when there is none', () => {
    const merged = mergeCodexConfig(null, settings, null)
    expect(parseToml(merged.text).data.model).toBe('gpt-5.4')
  })

  it('refuses a file it cannot read, or cannot merge into', () => {
    expect(() => mergeCodexConfig('model = \n', settings, null)).toThrow(InvalidCodexFileError)
    expect(() => mergeCodexConfig('features = { memories = true }\n', settings, null)).toThrow(
      '[features] table',
    )
  })
})

describe('mergeAgentsMd', () => {
  const section = '## Control Tower\n\nStages.'
  it('appends to the person file and replaces only its own block later', () => {
    const first = mergeAgentsMd('# Project\n\nOur rules.\n', section)
    expect(first).toBe(`# Project\n\nOur rules.\n\n${AGENTS_BEGIN}\n${section}\n${AGENTS_END}\n`)
    const withMore = `${first}\n## More of mine\n`
    const second = mergeAgentsMd(withMore, '## Control Tower\n\nNew.')
    expect(second).toBe(withMore.replace('Stages.', 'New.'))
  })

  it('refuses a damaged section', () => {
    expect(() => mergeAgentsMd(`${AGENTS_BEGIN}\nhalf`, section)).toThrow(InvalidCodexFileError)
  })
})
