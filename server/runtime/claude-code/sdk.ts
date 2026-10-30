import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createSdkMcpServer, query } from '@anthropic-ai/claude-agent-sdk'

/**
 * The part of the Agent SDK the driver uses, behind one seam so tests can script it without a model. The
 * SDK is pinned exactly: it bundles its own Claude Code binary, so the version the Tower tested is the one
 * that runs, whatever `claude` is on the person's PATH (adapters-scoping.md §11, Q7).
 */

export const SDK_PACKAGE = '@anthropic-ai/claude-agent-sdk'
export const SDK_VERSION = '0.3.310'

export interface ClaudeSdk {
  query: typeof query
  createSdkMcpServer: typeof createSdkMcpServer
}

export const realSdk: ClaudeSdk = { query, createSdkMcpServer }

function sdkFolder(): string | null {
  try {
    return dirname(fileURLToPath(import.meta.resolve(SDK_PACKAGE)))
  } catch {
    return null
  }
}

/** The installed SDK's own manifest: its version and the Claude Code version it bundles. */
export function installedSdk(): { version: string | null; claudeCodeVersion: string | null } {
  const folder = sdkFolder()
  if (!folder) return { version: null, claudeCodeVersion: null }
  try {
    const manifest = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as {
      version?: string
      claudeCodeVersion?: string
    }
    return { version: manifest.version ?? null, claudeCodeVersion: manifest.claudeCodeVersion ?? null }
  } catch {
    return { version: null, claudeCodeVersion: null }
  }
}

/** The Claude Code binary the SDK starts on this platform, when its platform package is installed. */
export function bundledBinary(platform = process.platform, arch = process.arch): string | null {
  const folder = sdkFolder()
  if (!folder) return null
  try {
    const name = `${SDK_PACKAGE}-${platform}-${arch}`
    const resolved = createRequire(join(folder, 'package.json')).resolve(`${name}/package.json`)
    return join(dirname(resolved), platform === 'win32' ? 'claude.exe' : 'claude')
  } catch {
    return null
  }
}
