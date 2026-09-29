import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const E2E_ROOT = join(tmpdir(), 'ct-e2e')
export const E2E_DATA_FILE = join(E2E_ROOT, 'tower.json')
export const E2E_REPOSITORIES = join(E2E_ROOT, 'repos')
export const E2E_REPO = join(E2E_REPOSITORIES, 'governed-shop')
export const E2E_SKILL = 'cart-domain'

/** Rebuilds a throwaway governed repo and wipes Tower state, before the API starts. */
export function buildFixture() {
  rmSync(E2E_ROOT, { recursive: true, force: true })
  mkdirSync(join(E2E_REPO, 'src'), { recursive: true })
  mkdirSync(join(E2E_REPO, '.opencode', 'skills', E2E_SKILL), { recursive: true })

  writeFileSync(
    join(E2E_REPO, 'src', 'cart.js'),
    'export function total(items) {\n  return items.reduce((sum, item) => sum + item.price, 0)\n}\n',
  )
  writeFileSync(
    join(E2E_REPO, '.opencode', 'skills', E2E_SKILL, 'SKILL.md'),
    `---\nname: ${E2E_SKILL}\ndescription: Cart pricing rules for the governed shop.\n---\n\nTotals are the sum of line prices.\n`,
  )

  const git = (...args: string[]) => execFileSync('git', args, { cwd: E2E_REPO, stdio: 'ignore' })
  git('init', '-q')
  git('config', 'user.email', 'e2e@example.test')
  git('config', 'user.name', 'E2E')
  git('add', '-A')
  git('commit', '-qm', 'baseline')
}

if (process.argv[1]?.endsWith('fixture.ts')) buildFixture()
