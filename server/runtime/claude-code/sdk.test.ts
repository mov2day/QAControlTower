// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { TESTED_VERSIONS } from '../versions.js'
import { bundledBinary, installedSdk, SDK_PACKAGE, SDK_VERSION } from './sdk.js'

describe('the pinned Agent SDK', () => {
  it('is pinned exactly in package.json', () => {
    const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as {
      dependencies: Record<string, string>
    }
    expect(manifest.dependencies[SDK_PACKAGE]).toBe(SDK_VERSION)
  })

  it('is the installed version, and bundles a Claude Code version the Tower was tested on', () => {
    const sdk = installedSdk()
    expect(sdk.version).toBe(SDK_VERSION)
    expect(TESTED_VERSIONS['claude-code'].tested).toContain(sdk.claudeCodeVersion)
  })

  it('finds the bundled binary on this platform', () => {
    const binary = bundledBinary()
    if (binary === null) return // No platform package for this machine; the SDK reports it at launch.
    expect(existsSync(binary)).toBe(true)
  })
})
