// @vitest-environment node
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { LaunchContext } from '../../../src/types.js'
import { compileCodex, renderCodexConfig } from './compile.js'
import { readCodexConfig, snapshotOf, NOT_TRUSTED } from './readback.js'
import { codexBinding, liveCodexSkipReason, makeSandbox } from './testing.js'

/** Codex 0.165.0 on this machine, with throwaway Codex homes. No model call. */
const skip = await liveCodexSkipReason()
const launch = { runtime: 'codex', launchPath: 'manual' } as LaunchContext

describe.skipIf(skip !== null)(`Codex readback, live${skip ? ` (skipped: ${skip})` : ''}`, () => {
  const box = makeSandbox()
  afterAll(() => box.cleanup())
  const compiled = compileCodex(codexBinding(box.repo), { repositoryPath: box.repo })
  mkdirSync(join(box.repo, '.codex', 'agents'), { recursive: true })
  writeFileSync(join(box.repo, '.codex', 'config.toml'), renderCodexConfig(compiled.settings))
  for (const agent of compiled.agents) writeFileSync(join(box.repo, agent.file), agent.content)

  it('untrusted: nothing loads and the snapshot says not enforced', async () => {
    const response = await readCodexConfig(box.repo, { codexHome: box.untrustedHome })
    const snapshot = snapshotOf(response, compiled.settings, launch, box.repo)
    expect(snapshot.trust).toBe('untrusted')
    expect(snapshot.keys.every((key) => key.status === 'not-loaded')).toBe(true)
    expect(snapshot.warnings[0]).toContain(NOT_TRUSTED)
  })

  it('trusted: every Tower key comes from the project layer, over a loose user layer', async () => {
    const response = await readCodexConfig(box.repo, { codexHome: box.trustedHome })
    const snapshot = snapshotOf(response, compiled.settings, launch, box.repo)
    expect(snapshot.trust).toBe('trusted')
    expect(snapshot.problems).toEqual([])
    for (const key of snapshot.keys) {
      expect(key, key.key).toMatchObject({ status: 'from-project', origin: 'project' })
      expect(key.layerVersion).toMatch(/^sha256:/)
    }
  })
})
