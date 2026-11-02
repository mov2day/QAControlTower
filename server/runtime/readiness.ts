import { execFile } from 'node:child_process'
import type { DescribedRuntime, ReadinessCheck, RuntimeView } from '../../src/types.js'
import { codexSignIn, towerCodexHome, type CodexSignIn } from './codex/driver-home.js'
import { childEnvironment } from './env.js'

/**
 * What a person must have in place before each runtime can be used here, as lamps that say what to do next.
 * Only the person's own subscriptions count: a Claude login by API key, or a Codex home signed in another way,
 * is shown as blocked, never as ready.
 */

export interface ClaudeAuth {
  loggedIn: boolean
  /** `claude.ai` for a subscription login; anything else is an API key or a cloud provider. */
  authMethod: string | null
  subscriptionType: string | null
}

export interface ReadinessProbes {
  claudeAuth: () => Promise<ClaudeAuth | null>
  codexSignIn: () => CodexSignIn
}

/**
 * `claude auth status` as Tower-driven runs start Claude Code: the allowlisted environment and no setting
 * sources. Without the latter it reads the person's settings `env`, which on this machine named a proxy token
 * the runs never use.
 */
export function claudeAuthStatus(command = 'claude'): Promise<ClaudeAuth | null> {
  return new Promise((resolve) => {
    execFile(
      command,
      ['--setting-sources', '', 'auth', 'status', '--json'],
      { env: childEnvironment(process.env).env, timeout: 15_000 },
      (_error, stdout) => {
        try {
          const parsed = JSON.parse(stdout) as Record<string, unknown>
          resolve({
            loggedIn: parsed.loggedIn === true,
            authMethod: typeof parsed.authMethod === 'string' ? parsed.authMethod : null,
            subscriptionType: typeof parsed.subscriptionType === 'string' ? parsed.subscriptionType : null,
          })
        } catch {
          resolve(null)
        }
      },
    )
  })
}

export const defaultProbes: ReadinessProbes = {
  claudeAuth: () => claudeAuthStatus(),
  codexSignIn: () => codexSignIn(towerCodexHome()),
}

const NAMES: Record<DescribedRuntime, string> = {
  opencode: 'OpenCode',
  'claude-code': 'Claude Code',
  codex: 'Codex',
}

/** What can happen on each runtime, written as sentences for the guarantees panel. */
export const RUNTIME_LIMITS: Record<DescribedRuntime, string[]> = {
  opencode: [
    'The Tower filters inherited provider keys and refuses an explicitly selected model when OpenCode reports its provider source as API or environment. Other sources and default models are not verified; OpenCode can load keys from configuration or a project environment file. Use subscription authentication and remove API keys from those sources.',
    'A session a person starts has no operating-system sandbox: the plugin decides each tool call, and what an allowed shell command does is not seen.',
    'The configuration is read back at publish only; a later session is not inspected.',
  ],
  'claude-code': [
    'Claude Code sessions have no operating-system sandbox; only Execute commands in Tower-driven runs are confined.',
    'Claude Code checks its own deny rules before the Tower hook, so those refusals hold but are not recorded.',
    'A person can start a stage agent directly (claude --agent implementer): its own rules hold, stage order does not, and the session is flagged.',
    'CLAUDE_CODE_SUBAGENT_MODEL moves every subagent, the reviewer included, to one model; such sessions are flagged.',
  ],
  codex: [
    'Codex runs commands it treats as safe reads without asking, so the Tower does not see them.',
    'A person can launch Codex with full access (--sandbox danger-full-access) unless an administrator sets requirements.',
    'Codex ignores the repository’s .codex/ configuration until the project is trusted.',
    'Codex does not report the reads and writes its sandbox refused, so the Tower cannot record them.',
  ],
}

const observed = (view: RuntimeView) =>
  view.guarantees.manual.find((guarantee) => guarantee.id === 'G9')?.level ?? 'not-available'

export async function runtimeReadiness(
  view: RuntimeView,
  executors: string[],
  probes: ReadinessProbes = defaultProbes,
): Promise<ReadinessCheck[]> {
  const name = NAMES[view.id]
  const checks: ReadinessCheck[] = []
  if (!view.adapter) return checks

  if (!view.launch?.binary) {
    checks.push({
      id: 'installed',
      label: `${name} installed`,
      state: 'blocked',
      detail: `${name} was not found on the Tower's PATH. Install it, then check again.`,
    })
    return checks
  }
  const version = view.version
  checks.push({
    id: 'version',
    label: 'Version tested',
    state:
      version?.status === 'tested'
        ? 'ok'
        : version?.action === 'refuse'
          ? 'blocked'
          : version?.status === 'unknown'
            ? 'unknown'
            : 'attention',
    detail:
      version?.status === 'tested'
        ? `${name} ${view.launch.version} is a version the Tower was tested on.`
        : (version?.message ?? `${name} did not report a version.`),
  })

  if (view.id === 'opencode') {
    checks.push({
      id: 'opencode-subscription',
      label: 'OpenCode subscription',
      state: 'unknown',
      detail:
        'The Tower cannot verify that the selected provider uses a subscription or rule out a key from OpenCode configuration or a project environment file. Subscription-only use is not enforced.',
      path: 'tower',
    })
  }

  if (view.id === 'claude-code') {
    const auth = await probes.claudeAuth().catch(() => null)
    checks.push(
      auth === null
        ? {
            id: 'login',
            label: 'Claude login',
            state: 'unknown',
            detail: 'Claude Code did not say whether it is signed in.',
            command: 'claude auth status',
            path: 'tower',
          }
        : !auth.loggedIn
          ? {
              id: 'login',
              label: 'Claude login',
              state: 'blocked',
              detail:
                'Not signed in. Tower-driven runs use your own Claude subscription: sign in once in a terminal.',
              command: 'claude auth login',
              path: 'tower',
            }
          : auth.authMethod !== 'claude.ai'
            ? {
                id: 'login',
                label: 'Claude login',
                state: 'blocked',
                detail: `Signed in with ${auth.authMethod ?? 'another method'}. The Tower uses Claude subscriptions only, never an API key: sign in with your Claude account.`,
                command: 'claude auth login',
                path: 'tower',
              }
            : {
                id: 'login',
                label: 'Claude login',
                state: 'ok',
                detail: `Signed in with your Claude subscription${auth.subscriptionType ? ` (${auth.subscriptionType})` : ''}.`,
                path: 'tower',
              },
    )
    checks.push({
      id: 'executor',
      label: 'Execute sandbox',
      state: executors.length > 0 ? 'ok' : 'blocked',
      detail:
        executors.length > 0
          ? `Execute commands run in the Tower sandbox (${executors.join(', ')}).`
          : 'No sandbox passed its self-test on this machine, so Tower-driven Execute stages are refused.',
      path: 'tower',
    })
  }

  if (view.id === 'codex') {
    const signIn = probes.codexSignIn()
    checks.push({
      id: 'codex-home',
      label: 'Tower’s Codex sign-in',
      state: signIn.signedIn ? 'ok' : 'blocked',
      detail: signIn.signedIn
        ? 'The Tower’s own Codex home is signed in with your ChatGPT account.'
        : (signIn.message ?? 'Not signed in.'),
      ...(signIn.signedIn ? {} : { command: signIn.command }),
      path: 'tower',
    })
  }

  const level = observed(view)
  checks.push({
    id: 'observation',
    label: 'Session observation',
    state: level === 'verified' || level === 'configured' ? 'ok' : 'attention',
    detail:
      level === 'verified' || level === 'configured'
        ? 'Sessions a person starts report the configuration they run with.'
        : 'Sessions a person starts are not inspectable: the Tower sees their configuration only at publish.',
    path: 'manual',
  })
  return checks
}
