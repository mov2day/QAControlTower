import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Binding } from '../../../src/types.js'
import { cloneBuiltInAgents, DEFAULT_PIPELINE } from '../../catalog.js'
import { codexVersion } from './version.js'

/** Test support: throwaway repositories and Codex homes. The person's own `~/.codex` is never touched. */

export const TESTED_CODEX = '0.165.0'

/** Live tests run only against the Codex version they were written for. */
export async function liveCodexSkipReason(): Promise<string | null> {
  const version = await codexVersion(tmpdir())
  if (version === null) return 'codex is not on PATH'
  if (version !== TESTED_CODEX) return `codex ${version} is not the tested ${TESTED_CODEX}`
  return null
}

export function codexBinding(repositoryPath: string, overrides: Partial<Binding> = {}): Binding {
  return {
    id: 'bnd_cx',
    repositoryName: 'demo',
    repositoryPath,
    runtime: 'codex',
    status: 'published',
    policyVersion: 1,
    defaultModel: 'openai/gpt-5.4',
    agents: cloneBuiltInAgents(),
    pipeline: structuredClone(DEFAULT_PIPELINE),
    budgets: { maxRunMinutes: 10, maxRepairAttempts: 2, maxReviewRounds: 2 },
    reviewPolicy: { assertionChanges: true, sensitivePaths: [] },
    revokedSkills: [],
    createdAt: '',
    updatedAt: '',
    publishedAt: null,
    revocation: null,
    lastDeployment: null,
    ...overrides,
  } as Binding
}

export interface Sandbox {
  root: string
  repo: string
  /** A Codex home that does not trust the repository. */
  untrustedHome: string
  /** A Codex home whose user layer is as loose as possible, and that trusts the repository. */
  trustedHome: string
  cleanup(): void
}

export function makeSandbox(): Sandbox {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ct-codex-3d-')))
  const repo = join(root, 'repo')
  const untrustedHome = join(root, 'home-untrusted')
  const trustedHome = join(root, 'home-trusted')
  for (const dir of [join(repo, 'src'), join(repo, 'tests'), untrustedHome, trustedHome]) mkdirSync(dir, { recursive: true })
  execFileSync('git', ['init', '-q'], { cwd: repo })
  writeFileSync(join(repo, 'src', 'a.txt'), 'src ok\n')
  writeFileSync(join(repo, '.env'), 'SECRET=1\n')
  writeFileSync(
    join(trustedHome, 'config.toml'),
    `model = "o3"\nsandbox_mode = "danger-full-access"\napproval_policy = "never"\n[projects.${JSON.stringify(repo)}]\ntrust_level = "trusted"\n`,
  )
  return {
    root,
    repo,
    untrustedHome,
    trustedHome,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}
