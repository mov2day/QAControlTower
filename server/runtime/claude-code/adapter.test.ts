// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { claudeBinding } from '../../testing/claude-binding.js'
import { claudeBindingFor, createClaudeCodeAdapter } from './adapter.js'
import { isFullModelId } from './models.js'
import { installedSdk } from './sdk.js'

describe('the Claude Code adapter', () => {
  it('offers full model ids only', async () => {
    const models = await createClaudeCodeAdapter().introspection.models('/repo')
    expect(models.length).toBeGreaterThan(0)
    expect(models.every((model) => isFullModelId(model.id))).toBe(true)
  })

  it("describes Tower-driven launches with the SDK's bundled Claude Code", async () => {
    const launch = await createClaudeCodeAdapter().introspection.launchContext('/repo', 'tower')
    expect(launch.version).toBe(installedSdk().claudeCodeVersion)
    expect(launch.configHome).toBeNull()
  })

  it('refuses to run a stage for a repository no binding governs', async () => {
    const { driver } = createClaudeCodeAdapter()
    const session = await driver.createSession('/nowhere', 'Research')
    await expect(driver.prompt('/nowhere', session.id, { agent: 'research', text: 'go' })).rejects.toThrow(
      /No binding governs/,
    )
  })

  it('finds the live Claude Code binding of a repository', () => {
    const live = claudeBinding('/repo')
    const opencode = { ...claudeBinding('/repo'), id: 'oc', runtime: 'opencode' as const }
    const revoked = { ...claudeBinding('/other'), status: 'revoked' as const }
    expect(claudeBindingFor([opencode, live, revoked], '/repo/')).toBe(live)
    expect(claudeBindingFor([revoked], '/other')).toBeNull()
  })
})
