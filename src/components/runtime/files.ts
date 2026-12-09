import type { RuntimeId } from '../../types'

export interface PlannedFile {
  path: string
  /** `owned`: the Tower's own file, replaced. `merged`: a file people also edit; their entries are kept. */
  kind: 'owned' | 'merged'
  note: string
}

/** What a publish writes into the repository, per runtime, as the materializers do it. */
export const PUBLISHED_FILES: Record<RuntimeId, PlannedFile[]> = {
  opencode: [
    { path: '.opencode/opencode.json', kind: 'owned', note: 'agents, their prompts, permissions and models' },
    { path: '.opencode/command/', kind: 'owned', note: '/approve, /reject, /scope' },
    {
      path: '.opencode/plugins/, .opencode/control-tower/',
      kind: 'owned',
      note: 'enforcement plugin, signed policy, secret',
    },
    { path: '.opencode/skills/', kind: 'owned', note: 'selected skills only' },
  ],
  'claude-code': [
    {
      path: '.claude/settings.json',
      kind: 'merged',
      note: 'your own rules, hooks and keys are kept; the Tower’s hooks are added and disableAllHooks is set to false',
    },
    {
      path: '.claude/agents/, .claude/commands/',
      kind: 'owned',
      note: 'stage agents; /approve, /reject, /scope',
    },
    {
      path: '.claude/control-tower/',
      kind: 'owned',
      note: 'enforcement hook, decision core, signed policy, secret',
    },
    { path: '.claude/skills/', kind: 'owned', note: 'selected skills only' },
  ],
  codex: [
    {
      path: '.codex/config.toml',
      kind: 'merged',
      note: 'only the Tower’s keys are written; your other keys stay as they are',
    },
    { path: 'AGENTS.md', kind: 'merged', note: 'the Tower’s section only; your text around it is untouched' },
    { path: '.codex/agents/', kind: 'owned', note: 'stage agents' },
    { path: '.codex/control-tower/', kind: 'owned', note: 'signed policy, secret, publish-time snapshot' },
    { path: '.codex/skills/', kind: 'owned', note: 'selected skills only' },
  ],
}
