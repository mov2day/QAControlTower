import type { Binding, Budgets, OfflineConfig, ReviewPolicy, Stage, StageGate } from '../src/types.js'
import { BUILTIN_SKILL_IDS, craftSkillsForAgent, skillsForAgent, type TestStack } from './builtin-skills.js'

export interface TemplateParams {
  /** Where generated tests may be written. */
  testPath: string
  /** The one command the Executer may run. */
  command: string
  /** The one host the web reader may fetch. Empty for no web access. */
  stagingHost: string
}

export type TemplateField = keyof TemplateParams

const ALL_STAGES: Stage[] = ['research', 'plan', 'implement', 'execute', 'verify']
const ALL_FIELDS: TemplateField[] = ['testPath', 'command', 'stagingHost']

export interface GovernanceTemplate {
  id: string
  name: string
  description: string
  defaults: TemplateParams
  /** The test stack whose built-in skills this template mounts, or null for work that fits any stack. */
  stack: TestStack | null
  /** The pipeline stages this template leaves enabled; the others are switched off. */
  stages: Stage[]
  /** The values this template needs from the owner. A value it does not list is ignored. */
  fields: TemplateField[]
}

export const TEMPLATES: GovernanceTemplate[] = [
  {
    id: 'playwright-test-generator',
    name: 'Playwright test generator (checkout)',
    description:
      'Writes only under the generated-tests folder, runs one approved command, reads one staging host, ' +
      'repairs at most twice, and forces human review for checkout and payment changes or changed assertions.',
    stack: 'playwright',
    stages: ALL_STAGES,
    fields: ALL_FIELDS,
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
    stages: ALL_STAGES,
    fields: ALL_FIELDS,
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
    stages: ALL_STAGES,
    fields: ALL_FIELDS,
    defaults: {
      testPath: '.maestro/**',
      command: 'maestro test .maestro --format junit --output build/maestro-report.xml',
      stagingHost: '',
    },
  },
  {
    id: 'qa-test-plan',
    name: 'QA analysis and test plan',
    description:
      'Read-only QA analysis: researches the behaviour, existing coverage and risks, then writes a risk-ranked ' +
      'test plan with scenarios, oracles and traceability under docs/plans. Changes no code and runs no commands.',
    stack: null,
    stages: ['research', 'plan'],
    fields: ['stagingHost'],
    defaults: { testPath: '', command: '', stagingHost: '' },
  },
  {
    id: 'failure-triage',
    name: 'Failure triage',
    description:
      'Investigates a failing or flaky suite: runs one approved command, classifies each failure as product, ' +
      'test or environment from the evidence, and writes defect reports. Changes no files.',
    stack: null,
    stages: ['research', 'execute', 'verify'],
    fields: ['command', 'stagingHost'],
    defaults: { testPath: '', command: 'npm test', stagingHost: '' },
  },
]

/** Shell metacharacters could widen an allowlisted command into several; keep it one plain command. */
const SAFE_COMMAND = /^[A-Za-z0-9 ._:/@=+,-]+(?: -- [A-Za-z0-9 ._:/@=+,-]+)?$/

export function validateTemplateParams(
  params: TemplateParams,
  fields: TemplateField[] = ALL_FIELDS,
): string[] {
  const problems: string[] = []
  if (
    fields.includes('testPath') &&
    (!/^[A-Za-z0-9._\-/*]+$/.test(params.testPath) ||
      params.testPath.startsWith('/') ||
      params.testPath.includes('..'))
  ) {
    problems.push('The test folder must be a relative path pattern such as tests/generated/**.')
  }
  if (fields.includes('command') && (!SAFE_COMMAND.test(params.command) || params.command.length > 200)) {
    problems.push('The command must be a single plain command with no shell operators.')
  }
  if (
    fields.includes('stagingHost') &&
    params.stagingHost &&
    !/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d+)?$/i.test(params.stagingHost)
  ) {
    problems.push('The staging host must be a bare host name such as staging.example.test.')
  }
  return problems
}

export interface TemplateResult {
  agents: Binding['agents']
  pipeline: StageGate[]
  budgets: Budgets
  reviewPolicy: ReviewPolicy
  governance: NonNullable<Binding['governance']>
  offline: OfflineConfig
  commandOutputFolders?: string[]
}

/**
 * Applies a template's authority to a binding's agents. Instructions are left alone so applying a
 * template never creates an unreviewed prompt change. It mounts the QA craft skills and the stack's
 * built-in skills, leaves any other skill the owner chose, and switches on only the template's stages.
 */
export function applyTemplate(binding: Binding, templateId: string, input: TemplateParams): TemplateResult {
  const template = TEMPLATES.find((entry) => entry.id === templateId)
  if (!template) throw new Error('Unknown template.')
  const problems = validateTemplateParams(input, template.fields)
  if (problems.length > 0) throw new Error(problems.join(' '))
  // A value the template does not ask for grants nothing, whatever the caller sent.
  const uses = (field: TemplateField) => template.fields.includes(field)
  const params: TemplateParams = {
    testPath: uses('testPath') ? input.testPath : '',
    command: uses('command') ? input.command : '',
    stagingHost: uses('stagingHost') ? input.stagingHost : '',
  }

  const agents = structuredClone(binding.agents)
  const get = (id: string) => agents.find((agent) => agent.id === id)

  const implementer = get('implementer')
  if (implementer) {
    implementer.authority.edit = {
      ...implementer.authority.edit,
      default: 'deny',
      allow: params.testPath ? [params.testPath] : [],
    }
    implementer.authority.bash = { ...implementer.authority.bash, default: 'deny', allow: [] }
    implementer.authority.webfetch = { default: 'deny', allow: [], deny: [] }
    implementer.authority.delegation = { enabled: false, allowedAgents: [], maxDepth: 1 }
  }
  // Skills: replace any built-in skill with this template's, and leave every other skill alone.
  for (const agent of agents) {
    agent.skills = [
      ...agent.skills.filter((id) => !BUILTIN_SKILL_IDS.includes(id)),
      ...(template.stack ? skillsForAgent(template.stack, agent.id) : []),
      ...craftSkillsForAgent(agent.id),
    ]
  }
  const executer = get('executer')
  if (executer) {
    executer.authority.edit = { ...executer.authority.edit, default: 'deny', allow: [] }
    executer.authority.bash = {
      ...executer.authority.bash,
      default: 'deny',
      allow: params.command ? [params.command] : [],
      deny: [
        ...executer.authority.bash.deny,
        ...(template.stack === 'playwright' ? ['npx playwright test*--update-snapshots*', 'npx playwright codegen*'] : []),
      ],
    }
  }
  const reader = get('web-reader')
  if (reader) {
    reader.authority.webfetch = params.stagingHost
      ? { default: 'deny', allow: [`https://${params.stagingHost.toLowerCase()}/*`], deny: [] }
      : { default: 'deny', allow: [], deny: [] }
  }

  return {
    agents,
    pipeline: binding.pipeline.map((gate) => ({ ...gate, enabled: template.stages.includes(gate.stage) })),
    budgets: {
      maxRunMinutes: 10,
      maxRepairAttempts: 2,
      maxReviewRounds: 2,
      reviewRoundsByStage: { research: 1 },
      // Checkout and payment changes: a stage that cannot pass review goes to a person, not forward.
      onRoundsExhausted: 'ask',
      // With no Implement stage, a failing command is what Verify is there to explain.
      ...(template.stages.includes('execute') && !template.stages.includes('implement')
        ? { onTestFailure: 'report' as const }
        : {}),
    },
    reviewPolicy: {
      assertionChanges: true,
      sensitivePaths: ['**/checkout/**', '**/payment*/**', '**/pricing*'],
    },
    governance: { requireInstructionApproval: true },
    offline: { mode: 'fail-closed', ttlMinutes: 24 * 60, graceMinutes: 0 },
    // Reports, traces and screenshots, so the test command can produce evidence without writing application source.
    ...(template.stack === 'playwright'
      ? { commandOutputFolders: ['test-results', 'playwright-report', 'blob-report'] }
      : {}),
  }
}
