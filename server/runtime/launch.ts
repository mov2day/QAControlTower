import { accessSync, constants } from 'node:fs'
import { delimiter, join } from 'node:path'
import type { LaunchContext } from '../../src/types.js'

export type LaunchInput = Omit<LaunchContext, 'platform' | 'arch' | 'at'> & Partial<Pick<LaunchContext, 'at'>>

/** Completes a launch context with the machine it describes and when. */
export function describeLaunch(input: LaunchInput): LaunchContext {
  return {
    ...input,
    platform: process.platform,
    arch: process.arch,
    at: input.at ?? new Date().toISOString(),
  }
}

/** The binary a launch would run, resolved from PATH the way a shell would, without running one. */
export function whichBinary(name: string, path: string | undefined = process.env.PATH): string | null {
  for (const dir of (path ?? '').split(delimiter)) {
    if (!dir) continue
    const candidate = join(dir, name)
    try {
      accessSync(candidate, constants.X_OK)
      return candidate
    } catch {
      // Not here; keep looking.
    }
  }
  return null
}
