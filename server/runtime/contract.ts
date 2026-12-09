import { describe, expect, it } from 'vitest'
import type { RuntimeDriver } from './types.js'

/** How a test makes a driver behave, independent of which runtime stands behind it. */
export interface ContractHarness {
  driver: RuntimeDriver
  /** Reply the next prompt returns. */
  reply(text: string): void
  /** The next prompt fails the way the runtime reports a provider error. */
  failNextPrompt(message: string): void
  /** What the next session to be prompted leaves behind. */
  leave(evidence: {
    commands?: { command: string; exit: number }[]
    denied?: { tool: string; target: string }[]
    changed?: { file: string; patch: string }[]
    tokens?: number
  }): void
}

/**
 * What every runtime driver must do. A new adapter passes this suite before the orchestrator will trust
 * it: the properties below are the ones the Tower's guarantees (exit codes decide Execute, a provider
 * failure is never a passing stage, unreported usage is "unknown") rest on.
 */
export function runDriverContract(name: string, make: () => ContractHarness) {
  describe(`${name} satisfies the runtime driver contract`, () => {
    it('creates sessions with distinct ids, also across repositories', async () => {
      const { driver } = make()
      const a = await driver.createSession('/repo-a', 'one')
      const b = await driver.createSession('/repo-b', 'two')
      expect(a.id).toBeTruthy()
      expect(b.id).toBeTruthy()
      expect(a.id).not.toBe(b.id)
    })

    it('returns the reply text of a prompt', async () => {
      const harness = make()
      harness.reply('the findings')
      const session = await harness.driver.createSession('/repo', 'Research')
      const turn = await harness.driver.prompt('/repo', session.id, { agent: 'research', text: 'go' })
      expect(turn.text).toBe('the findings')
    })

    it('rejects, never returns an empty reply, when the provider failed', async () => {
      const harness = make()
      harness.failNextPrompt('quota exceeded')
      const session = await harness.driver.createSession('/repo', 'Research')
      await expect(
        harness.driver.prompt('/repo', session.id, { agent: 'research', text: 'go' }),
      ).rejects.toThrow(/quota exceeded/)
    })

    it('reports commands with their real exit codes, denied calls, changed files and usage', async () => {
      const harness = make()
      harness.reply('ran it')
      harness.leave({
        commands: [
          { command: 'npm test', exit: 1 },
          { command: 'npm run lint', exit: 0 },
        ],
        denied: [{ tool: 'edit', target: '.env' }],
        changed: [{ file: 'src/a.ts', patch: '+x' }],
        tokens: 1200,
      })
      const session = await harness.driver.createSession('/repo', 'Execute')
      await harness.driver.prompt('/repo', session.id, { agent: 'executer', text: 'go' })
      const evidence = await harness.driver.collect('/repo', session.id)
      expect(evidence.commands.map((c) => [c.command, c.exit])).toEqual([
        ['npm test', 1],
        ['npm run lint', 0],
      ])
      expect(evidence.deniedCalls.map((d) => [d.tool, d.target])).toEqual([['edit', '.env']])
      expect(evidence.changedFiles.map((f) => [f.file, f.patch])).toEqual([['src/a.ts', '+x']])
      expect(evidence.usage.input).toBe(1200)
      expect(evidence.usage.reportedMessages).toBeGreaterThan(0)
    })

    it('says "not reported", not zero spend, and empty lists, for a session that left nothing', async () => {
      const harness = make()
      harness.reply('nothing happened')
      const session = await harness.driver.createSession('/repo', 'Research')
      await harness.driver.prompt('/repo', session.id, { agent: 'research', text: 'go' })
      const evidence = await harness.driver.collect('/repo', session.id)
      expect(evidence).toMatchObject({ changedFiles: [], commands: [], deniedCalls: [] })
      expect(evidence.usage.reportedMessages).toBe(0)
    })

    it('reads usage on its own, matching what collect reports', async () => {
      const harness = make()
      harness.reply('ok')
      harness.leave({ tokens: 300 })
      const session = await harness.driver.createSession('/repo', 'Review')
      await harness.driver.prompt('/repo', session.id, { agent: 'reviewer', text: 'go' })
      const usage = await harness.driver.usage('/repo', session.id)
      expect(usage).toEqual((await harness.driver.collect('/repo', session.id)).usage)
      expect(usage.input).toBe(300)
    })

    it('answers an abort with a boolean and can release and stop without error', async () => {
      const { driver } = make()
      const session = await driver.createSession('/repo', 'Research')
      expect(typeof (await driver.abort('/repo', session.id))).toBe('boolean')
      await expect(driver.release('/repo')).resolves.toBeUndefined()
      await expect(driver.stopAll()).resolves.toBeUndefined()
    })
  })
}
