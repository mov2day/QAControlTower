// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { describeLaunch, whichBinary } from './launch.js'
import { OpenCodeIntrospection } from './opencode.js'

describe('launch context', () => {
  it('completes the machine and the time', () => {
    const launch = describeLaunch({
      runtime: 'codex',
      version: '0.165.0',
      binary: null,
      launchPath: 'manual',
      cwd: '/repo',
      configHome: null,
      trust: 'untrusted',
    })
    expect(launch.platform).toBe(process.platform)
    expect(launch.arch).toBe(process.arch)
    expect(Date.parse(launch.at)).not.toBeNaN()
    expect(describeLaunch({ ...launch, at: '2026-01-01T00:00:00Z' }).at).toBe('2026-01-01T00:00:00Z')
  })

  it('finds a binary on PATH without running a shell, and says null when it is absent', () => {
    expect(whichBinary('sh', '/nonexistent:/bin')).toBe('/bin/sh')
    expect(whichBinary('definitely-not-a-binary-ct', '/bin:/usr/bin')).toBeNull()
    expect(whichBinary('sh', '')).toBeNull()
  })

  it('describes an OpenCode launch with the installed version', async () => {
    const introspection = new OpenCodeIntrospection({ get: async () => ({}) as never }, async () => '1.19.3')
    const launch = await introspection.launchContext('/repo', 'tower')
    expect(launch).toMatchObject({
      runtime: 'opencode',
      version: '1.19.3',
      launchPath: 'tower',
      cwd: '/repo',
      trust: 'not-applicable',
    })
    expect(launch.configHome).toMatch(/opencode$/)
  })
})
