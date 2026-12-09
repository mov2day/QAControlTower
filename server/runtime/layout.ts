/** Where a runtime keeps what the Tower deploys into a repository. */
export interface RuntimeLayout {
  /** The runtime's own folder in the repository. */
  dir: string
  /** The signed policy, relative to `dir`. */
  policyFile: string
  /** The secret that signs the plugin's or hook's callbacks, relative to `dir`. */
  secretFile: string
  skillsDir: string
  commandsDir: string
}

export const OPENCODE_LAYOUT: RuntimeLayout = {
  dir: '.opencode',
  policyFile: 'control-tower.policy.json',
  secretFile: 'control-tower/secret.json',
  skillsDir: 'skills',
  commandsDir: 'command',
}

export const CLAUDE_CODE_LAYOUT: RuntimeLayout = {
  dir: '.claude',
  policyFile: 'control-tower/policy.json',
  secretFile: 'control-tower/secret.json',
  skillsDir: 'skills',
  commandsDir: 'commands',
}
