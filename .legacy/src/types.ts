export type Role = 'platform-admin' | 'repository-owner' | 'qa-reviewer' | 'viewer'
export type RunStatus = 'ready' | 'running' | 'passed' | 'review_required' | 'cancelled' | 'denied'
export type EventKind = 'allow' | 'deny' | 'approval' | 'review' | 'revocation' | 'timeout' | 'system'

export interface AuditEvent {
  id: string
  at: string
  actor: string
  role: Role | 'runtime'
  runId?: string
  policyVersion: string
  correlationId: string
  kind: EventKind
  title: string
  detail: string
  ruleId?: string
}

export interface Evidence {
  diff: string
  command: string
  exitStatus: number
  trace: string
  logs: string[]
  reviewerVerdict: string
  mountedSkills: string[]
}

export interface Run {
  id: string
  status: RunStatus
  task: string
  startedAt: string
  policyVersion: string
  profileVersion: string
  events: AuditEvent[]
  evidence?: Evidence
}

export interface Profile {
  id: string
  name: string
  version: string
  status: 'active' | 'disabled'
  owner: string
  systemInstruction: string
  skills: string[]
  editPaths: string[]
  command: string
  network: string[]
  maxMinutes: number
  maxRepairs: number
  maxDepth: number
}

export interface PolicyBundle {
  version: string
  issuedAt: string
  expiresAt: string
  hash: string
  signature: string
  publicKey: string
  failoverMode: 'fail-closed'
}

export interface State {
  repository: { name: string; risk: string; environment: string; policy: string }
  profile: Profile
  policy: PolicyBundle
  runs: Run[]
  audit: AuditEvent[]
  organisationEmergencyDeny?: boolean
}
