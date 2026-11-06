import type { Binding, Budgets, OfflineConfig, ReviewPolicy } from '../src/types.js'
import { BUILTIN_SKILL_IDS, skillsForAgent, type TestStack } from './builtin-skills.js'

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
  /** The test stack whose built-in skills this template mounts. */
  stack: TestStack
}

export const TEMPLATES: GovernanceTemplate[] = [
  {
    id: 'playwright-test-generator',
    name: 'Playwright test generator (checkout)',
    description:
      'Writes only under the generated-tests folder, runs one approved command, reads one staging host, ' +
      'repairs at most twice, and forces human review for checkout and payment changes or changed assertions.',
    stack: 'playwright',
    defaults: {
      testPath: 'tests/generated/**',
      command: 'npm run test:e2e -- cart-remove-item',
      stagingHost: 'staging.example.test',
    },
  },
  {
    id: 'karate-api-test-generator',
    name: 'Karate API test generator (Gradle)',
    description:
      'Writes only Karate features under the allowed folder, runs one approved Gradle command, reads one ' +
      'staging API host, repairs at most twice, and forces human review for payment changes or changed assertions.',
    stack: 'karate',
    defaults: {
      testPath: 'src/test/java/**',
      command: './gradlew test --tests UsersRunner',
      stagingHost: 'api.staging.example.test',
    },
  },
  {
    id: 'mobile-test-generator',
    name: 'Mobile test generator (Appium, Maestro)',
    description:
      'Writes only mobile tests or flows under the allowed folder, runs one approved command on a simulator ' +
      'or emulator, has no web access, repairs at most twice, and forces human review for changed assertions.',
    stack: 'mobile',
    defaults: {
      testPath: '.maestro/**',
      command: 'maestro test .maestro --format junit --output build/maestro-report.xml',
      stagingHost: '',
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
 * template never creates an unreviewed prompt change. It mounts the stack's built-in skills and leaves
 * any other skill the owner chose.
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
  // Skills: replace any built-in test skill with this stack's, and leave every other skill alone.
  const template = TEMPLATES.find((entry) => entry.id === templateId)!
  for (const agent of agents) {
    agent.skills = [
      ...agent.skills.filter((id) => !BUILTIN_SKILL_IDS.includes(id)),
      ...skillsForAgent(template.stack, agent.id),
    ]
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
