import type { Binding, Budgets, OfflineConfig, ReviewPolicy } from '../src/types.js'

export interface TemplateParams {
  /** Where generated tests may be written. */
  testPath: string
  /** The one command the Executer may run. */
  command: string
  /** The one host the web reader may fetch. Empty for no web access. */
  stagingHost: string
}

export interface GovernanceTemplate {
  id: string
  name: string
  description: string
  defaults: TemplateParams
}

export const TEMPLATES: GovernanceTemplate[] = [
  {
    id: 'playwright-test-generator',
    name: 'Playwright test generator (checkout)',
    description:
      'Writes only under the generated-tests folder, runs one approved command, reads one staging host, ' +
      'repairs at most twice, and forces human review for checkout and payment changes or changed assertions.',
    defaults: {
      testPath: 'tests/generated/**',
      command: 'npm run test:e2e -- cart-remove-item',
      stagingHost: 'staging.example.test',
    },
  },
]

/** Shell metacharacters could widen an allowlisted command into several; keep it one plain command. */
const SAFE_COMMAND = /^[A-Za-z0-9 ._:/@=+,-]+(?: -- [A-Za-z0-9 ._:/@=+,-]+)?$/

export function validateTemplateParams(params: TemplateParams): string[] {
  const problems: string[] = []
  if (
    !/^[A-Za-z0-9._\-/*]+$/.test(params.testPath) ||
    params.testPath.startsWith('/') ||
    params.testPath.includes('..')
  ) {
    problems.push('The test folder must be a relative path pattern such as tests/generated/**.')
  }
  if (!SAFE_COMMAND.test(params.command) || params.command.length > 200) {
    problems.push('The command must be a single plain command with no shell operators.')
  }
  if (params.stagingHost && !/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d+)?$/i.test(params.stagingHost)) {
    problems.push('The staging host must be a bare host name such as staging.example.test.')
  }
  return problems
}

export interface TemplateResult {
  agents: Binding['agents']
  budgets: Budgets
  reviewPolicy: ReviewPolicy
  governance: NonNullable<Binding['governance']>
  offline: OfflineConfig
}

/**
 * Applies a template's authority to a binding's agents. Instructions are left alone so applying a
 * template never creates an unreviewed prompt change; skills are chosen per repository.
 */
export function applyTemplate(binding: Binding, templateId: string, params: TemplateParams): TemplateResult {
  if (!TEMPLATES.some((template) => template.id === templateId)) throw new Error('Unknown template.')
  const problems = validateTemplateParams(params)
  if (problems.length > 0) throw new Error(problems.join(' '))

  const agents = structuredClone(binding.agents)
  const get = (id: string) => agents.find((agent) => agent.id === id)

  const implementer = get('implementer')
  if (implementer) {
    implementer.authority.edit = { ...implementer.authority.edit, default: 'deny', allow: [params.testPath] }
    implementer.authority.bash = { ...implementer.authority.bash, default: 'deny', allow: [] }
    implementer.authority.webfetch = { default: 'deny', allow: [], deny: [] }
    implementer.authority.delegation = { enabled: false, allowedAgents: [], maxDepth: 1 }
  }
  const executer = get('executer')
  if (executer) {
    executer.authority.edit = { ...executer.authority.edit, default: 'deny', allow: [] }
    executer.authority.bash = { ...executer.authority.bash, default: 'deny', allow: [params.command] }
  }
  const reader = get('web-reader')
  if (reader) {
    reader.authority.webfetch = params.stagingHost
      ? { default: 'deny', allow: [`https://${params.stagingHost.toLowerCase()}/*`], deny: [] }
      : { default: 'deny', allow: [], deny: [] }
  }

  return {
    agents,
    budgets: {
      maxRunMinutes: 10,
      maxRepairAttempts: 2,
      maxReviewRounds: 2,
      reviewRoundsByStage: { research: 1 },
      // Checkout and payment changes: a stage that cannot pass review goes to a person, not forward.
      onRoundsExhausted: 'ask',
    },
    reviewPolicy: {
      assertionChanges: true,
      sensitivePaths: ['**/checkout/**', '**/payment*/**', '**/pricing*'],
    },
    governance: { requireInstructionApproval: true },
    offline: { mode: 'fail-closed', ttlMinutes: 24 * 60, graceMinutes: 0 },
  }
}
