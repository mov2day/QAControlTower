import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { seededState } from './seed.js'
import { PolicySigner } from './policy.js'
import { Store } from './store.js'
import { activeRun, completeFixture, denialRun, escalationRun, event } from './runner.js'
import type { Role, State } from '../src/types.js'
import { deploy, discoverRepositories, type DeploymentRequest } from './opencode-deploy.js'

const signer = new PolicySigner()
const store = new Store(join(process.cwd(), 'data', 'control-tower.json'), seededState())
const permissions: Record<Role, string[]> = {
  'platform-admin': ['read', 'reset', 'revoke'], 'repository-owner': ['read', 'run', 'revoke'], 'qa-reviewer': ['read', 'review'], viewer: ['read'],
}
const body = async (req: IncomingMessage) => new Promise<Record<string, unknown>>((resolve, reject) => {
  let value = ''; req.on('data', (chunk) => { value += chunk }); req.on('end', () => { try { resolve(value ? JSON.parse(value) : {}) } catch { reject(new Error('Invalid JSON')) } })
})
const send = (res: ServerResponse, status: number, value: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)) }
const roleOf = (req: IncomingMessage): Role => (req.headers['x-demo-role'] as Role) || 'viewer'
const allow = (req: IncomingMessage, action: string) => permissions[roleOf(req)]?.includes(action)
const current = (): State => store.get()
const nextVersion = (current: string) => { const [major, minor] = current.split('.').map(Number); return `${major}.${minor + 1}` }
const hydratePolicy = async () => store.update((state) => { state.policy = signer.publish(state.profile, state.policy.version || '6.4') })
const publish = (state: State) => { const version = nextVersion(state.policy.version || '6.3'); state.policy = signer.publish(state.profile, version); state.repository.policy = `storefront-test-governance@${version}` }

await store.load(); await hydratePolicy()
const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://localhost')
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type,x-demo-role' }); return res.end() }
  try {
    if (req.method === 'GET' && url.pathname === '/api/state') return send(res, 200, current())
    if (req.method === 'GET' && url.pathname === '/api/repositories') return send(res, 200, await discoverRepositories())
    if (!url.pathname.startsWith('/api/')) return send(res, 404, { error: 'Not found' })
    const payload = await body(req)
    if (url.pathname === '/api/opencode/deploy' && req.method === 'POST') {
      if (!allow(req, 'revoke')) return send(res, 403, { error: 'Only a repository owner or platform admin can deploy OpenCode authority.' })
      const result = await deploy(payload as DeploymentRequest)
      return send(res, 201, result)
    }
    if (url.pathname === '/api/reset' && req.method === 'POST') {
      if (!allow(req, 'reset')) return send(res, 403, { error: 'Only platform admins may reset the demo.' })
      if (payload.confirmation !== 'RESET DEMO') return send(res, 400, { error: 'Confirmation must be RESET DEMO.' })
      const reset = seededState(); reset.policy = signer.publish(reset.profile); await store.replace(reset); return send(res, 200, current())
    }
    if (url.pathname === '/api/runs/fixture' && req.method === 'POST') {
      if (!allow(req, 'run')) return send(res, 403, { error: 'Your role cannot start a run.' })
      const state = current(); if (state.organisationEmergencyDeny) return send(res, 409, { error: 'Organisation emergency deny: new runs are denied.' })
      if (state.profile.status !== 'active') return send(res, 409, { error: 'Profile disabled: new runs are denied.' })
      if (!state.profile.skills.some((skill) => skill.startsWith('playwright-generation@'))) return send(res, 409, { error: 'Required playwright-generation skill is revoked and cannot be mounted.' })
      if (!signer.verify(state.policy, state.profile)) return send(res, 503, { error: 'Fail closed: policy bundle is unavailable, stale, or invalid.' })
      const run = await completeFixture(state, roleOf(req)); await store.update((s) => { s.runs.unshift(run); s.audit.unshift(...run.events) }); return send(res, 201, run)
    }
    if (url.pathname === '/api/runs/active' && req.method === 'POST') {
      if (!allow(req, 'run')) return send(res, 403, { error: 'Your role cannot start a run.' })
      const state = current(); if (state.profile.status !== 'active' || state.organisationEmergencyDeny) return send(res, 409, { error: 'Current policy denies new runs.' })
      const run = activeRun(state); await store.update((s) => { s.runs.unshift(run); s.audit.unshift(...run.events) }); return send(res, 201, run)
    }
    if (url.pathname.match(/^\/api\/runs\/(timeout|repairs)$/) && req.method === 'POST') {
      if (!allow(req, 'run')) return send(res, 403, { error: 'Your role cannot start a run.' })
      const type = url.pathname.split('/').pop() as 'timeout' | 'repairs'; const run = escalationRun(current(), type)
      await store.update((s) => { s.runs.unshift(run); s.audit.unshift(...run.events) }); return send(res, 201, run)
    }
    if (url.pathname.match(/^\/api\/runs\/deny\/(source|skill|command)$/) && req.method === 'POST') {
      if (!allow(req, 'run')) return send(res, 403, { error: 'Your role cannot start a run.' })
      const type = url.pathname.split('/').pop() as 'source' | 'skill' | 'command'; const run = denialRun(current(), roleOf(req), type)
      await store.update((s) => { s.runs.unshift(run); s.audit.unshift(...run.events) }); return send(res, 201, run)
    }
    if (url.pathname === '/api/profile/disable' && req.method === 'POST') {
      if (!allow(req, 'revoke')) return send(res, 403, { error: 'Your role cannot revoke a profile.' })
      if (typeof payload.reason !== 'string' || payload.reason.trim().length < 8 || payload.confirmation !== 'DISABLE PROFILE') return send(res, 400, { error: 'A reason (8+ characters) and confirmation DISABLE PROFILE are required.' })
      await store.update((s) => {
        s.profile.status = 'disabled'; publish(s)
        const audit = event(s, { actor: roleOf(req), role: roleOf(req), kind: 'revocation', title: 'Profile disabled for repository', detail: payload.reason as string, ruleId: 'PROFILE-REVOCATION' }); s.audit.unshift(audit)
        for (const run of s.runs.filter((r) => r.status === 'running')) { run.status = 'cancelled'; const stop = event(s, { actor: 'runtime', role: 'runtime', runId: run.id, kind: 'revocation', title: 'Stop signal delivered', detail: 'Active isolated runner cancelled by profile revocation.', ruleId: 'RUN-STOP-REVOCATION' }); run.events.push(stop); s.audit.unshift(stop) }
      }); return send(res, 200, current())
    }
    if (url.pathname === '/api/skills/revoke' && req.method === 'POST') {
      if (!allow(req, 'revoke')) return send(res, 403, { error: 'Your role cannot revoke a skill.' })
      const id = payload.skillId
      if (typeof id !== 'string' || !id || payload.confirmation !== 'REVOKE SKILL') return send(res, 400, { error: 'A selected skill and confirmation REVOKE SKILL are required.' })
      await store.update((s) => {
        s.profile.skills = s.profile.skills.filter((skill) => !skill.startsWith(id))
        publish(s)
        const audit = event(s, { actor: roleOf(req), role: roleOf(req), kind: 'revocation', title: 'Skill revoked from repository profile', detail: `${id} removed from mounted catalogue.`, ruleId: 'SKILL-REVOCATION' }); s.audit.unshift(audit)
      }); return send(res, 200, current())
    }
    if (url.pathname === '/api/organisation/emergency-deny' && req.method === 'POST') {
      if (!allow(req, 'reset')) return send(res, 403, { error: 'Only platform admins may apply an organisation emergency deny.' })
      if (payload.confirmation !== 'EMERGENCY DENY' || typeof payload.reason !== 'string' || payload.reason.trim().length < 8) return send(res, 400, { error: 'A reason (8+ characters) and confirmation EMERGENCY DENY are required.' })
      await store.update((s) => { s.organisationEmergencyDeny = true; publish(s); const audit = event(s, { actor: roleOf(req), role: roleOf(req), kind: 'revocation', title: 'Emergency organisation hard deny applied', detail: payload.reason as string, ruleId: 'ORG-HARD-DENY' }); s.audit.unshift(audit) })
      return send(res, 200, current())
    }
    return send(res, 404, { error: 'Not found' })
  } catch (error) { return send(res, 500, { error: error instanceof Error ? error.message : 'Server error' }) }
})
server.listen(8787, () => console.log('Control Tower API listening on http://localhost:8787'))
