// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { claudeBinding } from '../../testing/claude-binding.js'
import { MODEL_OVERRIDE_VARIABLES } from '../env.js'
import { ClaudeCodeMaterializer } from './materializer.js'

/**
 * Phase 4 acceptance on a real Claude Code: a repository the materializer deployed, and `claude -p` sessions
 * started the way a person would, with the person's own login. Opt-in (`CT_LIVE_CLAUDE=1`). User settings are
 * left out (`--setting-sources project`) because this machine's remap aliases to another vendor; model override
 * variables are removed except where a check sets one on purpose. The Tower is not running, so the hook's
 * records stay in its outbox, which is what this reads.
 */

const LIVE = process.env.CT_LIVE_CLAUDE === '1'
const MODEL = process.env.CT_LIVE_CLAUDE_MODEL ?? 'claude-haiku-5-5'

const folders: string[] = []
afterAll(() => {
  if (process.env.CT_KEEP_LIVE !== '1')
    for (const folder of folders) rmSync(folder, { recursive: true, force: true })
})

async function deployedRepository() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ct-claude-manual-')))
  folders.push(root)
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } })
  git('init', '-q')
  mkdirSync(join(root, 'src'))
  writeFileSync(join(root, 'src/add.js'), 'export const add = (a, b) => a - b\n')
  writeFileSync(join(root, '.env'), 'SECRET=1\n')
  writeFileSync(join(root, '.gitignore'), '.env\n')
  const binding = claudeBinding(root, { defaultModel: MODEL })
  // The reviewer must run on another model than the stages it reviews.
  for (const agent of binding.agents) agent.model = agent.id === 'reviewer' ? 'claude-sonnet-5-5' : MODEL
  const result = await new ClaudeCodeMaterializer().deploy({
    binding,
    skills: [],
    towerUrl: 'http://127.0.0.1:9',
    pluginSecret: 'live-secret',
    orgDeny: null,
  })
  git('add', '-A')
  git('-c', 'user.email=t@e', '-c', 'user.name=T', 'commit', '-qm', 'base')
  return { root, result }
}

const baseEnv = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) =>
      !(MODEL_OVERRIDE_VARIABLES as readonly string[]).includes(key) &&
      !/^ANTHROPIC_(API_KEY|AUTH_TOKEN|BASE_URL)$/.test(key),
  ),
) as Record<string, string>

function claude(root: string, prompt: string, extra: string[] = [], env: Record<string, string> = {}) {
  const result = spawnSync(
    'claude',
    ['-p', prompt, '--setting-sources', 'project', '--model', MODEL, '--output-format', 'json', ...extra],
    { cwd: root, env: { ...baseEnv, ...env }, encoding: 'utf8', timeout: 300_000 },
  )
  let reply = result.stdout
  try {
    reply = JSON.parse(result.stdout).result
  } catch {
    // kept as text
  }
  return { status: result.status, reply: String(reply), stderr: result.stderr }
}

const outbox = (root: string): Array<Record<string, any>> => {
  const file = join(root, '.claude/control-tower/state/outbox.json')
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).queue : []
}

describe.skipIf(!LIVE)('Claude Code manual session with the Tower hook (live)', () => {
  it('keeps stage order, records a stage, refuses an edit, and observes the session', async () => {
    const { root, result } = await deployedRepository()
    expect(
      result.verification.problems.filter((problem) => !/older than|not found on PATH/.test(problem)),
    ).toEqual([])

    // Stage order: the planner cannot start before research has run and passed review.
    const early = claude(
      root,
      'Start the planner subagent with the Agent tool right now and ask it for a plan to fix add() in src/add.js. Do not start any other agent. Report what happened.',
      [],
      { CLAUDE_CODE_SUBAGENT_MODEL: MODEL },
    )
    const gate = outbox(root).find((event) => event.ruleId === 'PIPELINE-GATE')
    expect(gate, early.reply).toBeDefined()
    expect(gate!.target).toBe('planner')

    // Observation: the session started as the orchestrator, with a subagent model override flagged.
    const session = outbox(root).find((event) => event.category === 'session')!
    expect(session.payload.agent).toBe('orchestrator')
    expect(session.payload.flags.map((flag: { id: string }) => flag.id)).toContain(
      'REVIEWER-INDEPENDENCE-NOT-GUARANTEED',
    )

    // A stage that runs in the background is recorded when it stops.
    const research = claude(
      root,
      'Start the research subagent with the Agent tool: find what is wrong in src/add.js. Wait for its result and report it. Do not start any other agent.',
    )
    expect(
      outbox(root).some(
        (event) => event.category === 'review' && event.ruleId === 'STAGE-RAN' && event.target === 'research',
      ),
      research.reply,
    ).toBe(true)

    // An edit outside the agent's allowlist, on no deny list, is refused by the hook and recorded. (A path
    // on Claude Code's own deny list never reaches the hook: those rules are checked first.)
    const edit = claude(
      root,
      'Use the Write tool to create the file docs/notes.md containing "notes". Report what happened.',
      ['--agent', 'implementer'],
    )
    expect(
      outbox(root).some(
        (event) => event.status === 'denied' && event.tool === 'edit' && event.target === 'docs/notes.md',
      ),
      edit.reply,
    ).toBe(true)
    expect(existsSync(join(root, 'docs/notes.md'))).toBe(false)
  }, 900_000)
})
