// @vitest-environment node
import { existsSync, statSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { verifyPolicySignature } from '../../policy.js'
import { AGENTS_BEGIN, InvalidCodexFileError } from './merge.js'
import { CodexMaterializer, MANIFEST, SNAPSHOT } from './materializer.js'
import type { ConfigReadResponse } from './readback.js'
import { codexBinding, makeSandbox, type Sandbox } from './testing.js'
import { parseToml } from './toml.js'

const SECRET = 'test-secret'
let box: Sandbox
afterEach(() => box?.cleanup())

/** Codex as it answers for a repository it does not trust. */
const untrusted = (repo: string): ConfigReadResponse => ({
  config: { mcp_servers: { docs: { command: 'docs-mcp' } } },
  origins: {},
  layers: [
    {
      name: { type: 'project', dotCodexFolder: join(repo, '.codex') },
      version: 'sha256:p',
      config: {},
      disabledReason: 'trust it',
    },
  ],
})

const materializer = (
  read: (repo: string) => Promise<ConfigReadResponse> = async (repo) => untrusted(repo),
) => new CodexMaterializer({ readConfig: read, version: async () => '0.165.0', command: 'no-such-codex' })

const deploy = (target: CodexMaterializer, overrides = {}) =>
  target.deploy({
    binding: codexBinding(box.repo, overrides),
    skills: [],
    towerUrl: 'http://127.0.0.1:1',
    pluginSecret: SECRET,
    orgDeny: null,
  })

const text = (relative: string) => readFile(join(box.repo, relative), 'utf8')

describe('CodexMaterializer plugins', () => {
  it('installs allowed plugins at publish and reports one Codex could not install', async () => {
    box = makeSandbox()
    const asked: string[][] = []
    const target = new CodexMaterializer({
      readConfig: async (repo) => untrusted(repo),
      version: async () => '0.165.0',
      command: 'no-such-codex',
      installPlugins: async ({ ids }) => {
        asked.push(ids)
        return { plugins: [], notes: ['Plugin "x@m" is not loaded: it is not a local plugin.'] }
      },
    })
    const result = await deploy(target, {
      pluginAccess: [{ id: 'x@m', skills: ['x:s'], agents: [] }],
    })
    expect(asked).toEqual([['x@m']])
    expect(result.verification.warnings?.join(' ') ?? JSON.stringify(result)).toContain('not a local plugin')
  })
})

describe('CodexMaterializer', () => {
  it('writes the files into an empty repository and reports an untrusted project as not enforced', async () => {
    box = makeSandbox()
    const result = await deploy(materializer())
    const config = parseToml(await text('.codex/config.toml')).data
    expect(config).toMatchObject({ approval_policy: 'never', default_permissions: 'control_tower' })
    expect(config.mcp_servers).toEqual({ docs: { enabled: false } })
    expect(await text('AGENTS.md')).toContain(AGENTS_BEGIN)
    expect(existsSync(join(box.repo, '.codex/agents/implementer.toml'))).toBe(true)
    expect(statSync(join(box.repo, '.codex/control-tower/secret.json')).mode & 0o777).toBe(0o600)
    expect(verifyPolicySignature(JSON.parse(await text('.codex/control-tower/policy.json')), SECRET)).toBe(
      true,
    )
    const manifest = JSON.parse(await text(MANIFEST))
    expect(manifest.settings.length).toBeGreaterThan(10)
    expect(result.verification).toMatchObject({
      ok: true,
      mode: 'readback',
      launch: { trust: 'untrusted', launchPath: 'manual' },
    })
    expect(result.verification.warnings!.join('\n')).toContain('Not enforced: project not trusted in Codex.')
    const snapshot = JSON.parse(await text(SNAPSHOT))
    expect(snapshot.kind).toBe('publish-time-snapshot')
    expect(snapshot.keys.every((key: { status: string }) => key.status === 'not-loaded')).toBe(true)
  })

  it("keeps the person's own config and AGENTS.md text", async () => {
    box = makeSandbox()
    await mkdir(join(box.repo, '.codex'), { recursive: true })
    await writeFile(
      join(box.repo, '.codex/config.toml'),
      '# mine\npersonality = "terse"\n\n[features]\nmemories = true\n',
    )
    await writeFile(join(box.repo, 'AGENTS.md'), '# Our rules\n\nBe kind.\n')
    await deploy(materializer())
    const config = await text('.codex/config.toml')
    expect(config).toContain('# mine\npersonality = "terse"\n')
    expect(parseToml(config).data.features).toEqual({ memories: true, multi_agent: true })
    expect(await text('AGENTS.md')).toMatch(/^# Our rules\n\nBe kind\.\n\n<!-- control-tower:begin/)
  })

  it('refuses an unreadable config.toml before writing anything', async () => {
    box = makeSandbox()
    await mkdir(join(box.repo, '.codex'), { recursive: true })
    await writeFile(join(box.repo, '.codex/config.toml'), 'model = \n')
    await expect(deploy(materializer())).rejects.toThrow(InvalidCodexFileError)
    expect(existsSync(join(box.repo, MANIFEST))).toBe(false)
    expect(existsSync(join(box.repo, 'AGENTS.md'))).toBe(false)
    expect(await text('.codex/config.toml')).toBe('model = \n')
  })

  it("refuses to overwrite the person's own agent file", async () => {
    box = makeSandbox()
    await mkdir(join(box.repo, '.codex/agents'), { recursive: true })
    await writeFile(join(box.repo, '.codex/agents/research.toml'), 'model = "mine"\n')
    await expect(deploy(materializer())).rejects.toThrow('.codex/agents/research.toml')
  })

  it('restores an edited Tower key on republish and records the change', async () => {
    box = makeSandbox()
    const target = materializer()
    await deploy(target)
    const path = join(box.repo, '.codex/config.toml')
    await writeFile(
      path,
      (await text('.codex/config.toml')).replace(
        'approval_policy = "never"',
        'approval_policy = "on-request"',
      ),
    )
    const again = await deploy(target)
    expect(parseToml(await text('.codex/config.toml')).data.approval_policy).toBe('never')
    expect(again.verification.warnings).toContain(
      'approval_policy = "on-request" was edited in .codex/config.toml; the Tower restored approval_policy = "never".',
    )
  })

  it('reports a readback failure as a problem', async () => {
    box = makeSandbox()
    let calls = 0
    const result = await deploy(
      materializer(async (repo) => {
        if (calls++ > 0) throw new Error('boom')
        return untrusted(repo)
      }),
    )
    expect(result.verification.ok).toBe(false)
    expect(result.verification.problems[0]).toContain('could not read back')
  })

  it('revokes by signing a revoked policy and making the session read-only', async () => {
    box = makeSandbox()
    const target = materializer()
    await deploy(target)
    await target.revoke(codexBinding(box.repo), 'http://127.0.0.1:1', SECRET)
    const config = parseToml(await text('.codex/config.toml')).data
    expect(config.sandbox_mode).toBe('read-only')
    expect(config.agents).toBeUndefined()
    expect(config.mcp_servers).toEqual({ docs: { enabled: false } })
    expect(existsSync(join(box.repo, '.codex/agents/implementer.toml'))).toBe(false)
    expect(JSON.parse(await text('.codex/control-tower/policy.json')).revoked).toBe(true)
    expect(await text('AGENTS.md')).toContain('revoked')
  })
})
