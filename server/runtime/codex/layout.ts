import type { RuntimeLayout } from '../layout.js'

/** Codex reads repository skills from `.codex/skills/` (and `.agents/skills/`), trusted or not. */
export const CODEX_LAYOUT: RuntimeLayout = {
  dir: '.codex',
  policyFile: 'control-tower/policy.json',
  secretFile: 'control-tower/secret.json',
  skillsDir: 'skills',
  commandsDir: 'prompts',
}
