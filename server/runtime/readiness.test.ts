import { describe, expect, it } from 'vitest'
import type { LaunchContext } from '../../src/types.js'
import { runtimeReadiness, type ReadinessProbes } from './readiness.js'
import { runtimeView } from './runtime-checks.js'

const launch = (
  runtime: LaunchContext['runtime'],
  version: string | null,
  binary: string | null = '/bin/x',
) =>
  ({
    runtime,
    version,
    binary,
    platform: 'darwin',
    arch: 'arm64',
    launchPath: 'tower',
    cwd: '/',
    configHome: null,
    trust: 'not-applicable',
    at: '2026-10-31T00:00:00Z',
  }) as LaunchContext

const probes = (overrides: Partial<ReadinessProbes> = {}): ReadinessProbes => ({
  claudeAuth: async () => ({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro' }),
  codexSignIn: () => ({ signedIn: true, message: null, command: 'codex login' }),
  ...overrides,
})

const byId = (checks: Awaited<ReturnType<typeof runtimeReadiness>>) =>
  Object.fromEntries(checks.map((check) => [check.id, check]))

describe('runtimeReadiness', () => {
  it('does not mark OpenCode subscription authentication as verified', async () => {
    const view = runtimeView('opencode', true, launch('opencode', '1.19.3'), 'darwin')
    const checks = byId(await runtimeReadiness(view, [], probes()))
    expect(checks['opencode-subscription']).toMatchObject({ state: 'unknown', path: 'tower' })
    expect(checks['opencode-subscription'].detail).toMatch(/not enforced/)
  })
  it('is ready for Claude Code on a tested version, a subscription login and a working sandbox', async () => {
    const view = runtimeView('claude-code', true, launch('claude-code', '2.1.310'), 'darwin')
    const checks = byId(await runtimeReadiness(view, ['seatbelt'], probes()))
    expect(checks.version.state).toBe('ok')
    expect(checks.login).toMatchObject({ state: 'ok', path: 'tower' })
    expect(checks.login.detail).toMatch(/subscription \(pro\)/)
    expect(checks.executor.state).toBe('ok')
    expect(checks.observation).toMatchObject({ state: 'ok', path: 'manual' })
  })

  it('blocks a Claude login by API key and says how to sign in with the subscription', async () => {
    const view = runtimeView('claude-code', true, launch('claude-code', '2.1.310'), 'darwin')
    const apiKey = probes({
      claudeAuth: async () => ({ loggedIn: true, authMethod: 'api_key', subscriptionType: null }),
    })
    const checks = byId(await runtimeReadiness(view, [], apiKey))
    expect(checks.login).toMatchObject({ state: 'blocked', command: 'claude auth login' })
    expect(checks.login.detail).toMatch(/never an API key/)
    expect(checks.executor.state).toBe('blocked')
  })

  it('gives the exact codex login command for the Tower’s own home when it is not signed in', async () => {
    const view = runtimeView('codex', true, launch('codex', '0.165.0'), 'darwin')
    const checks = byId(
      await runtimeReadiness(
        view,
        [],
        probes({
          codexSignIn: () => ({
            signedIn: false,
            message: 'Not signed in.',
            command: "mkdir -p '/t' && CODEX_HOME='/t' codex login",
          }),
        }),
      ),
    )
    expect(checks['codex-home']).toMatchObject({
      state: 'blocked',
      command: "mkdir -p '/t' && CODEX_HOME='/t' codex login",
    })
    expect(checks.observation.state).toBe('attention')
  })

  it('stops at a missing binary and refuses an untested version where the runtime refuses them', async () => {
    const missing = runtimeView('codex', true, launch('codex', null, null), 'darwin')
    expect((await runtimeReadiness(missing, [], probes())).map((check) => check.id)).toEqual(['installed'])
    const untested = runtimeView('codex', true, launch('codex', '0.170.0'), 'darwin')
    expect(byId(await runtimeReadiness(untested, [], probes())).version.state).toBe('blocked')
  })

  it('states each runtime’s limits as sentences', () => {
    expect(runtimeView('codex', true, null).limits.join(' ')).toMatch(/safe reads without asking/)
  })
})
