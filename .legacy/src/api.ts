import type { Role, Run, State } from './types'

let role: Role = 'repository-owner'
export const setRole = (next: Role) => { role = next }
export const getRole = () => role
async function request<T>(path: string, method = 'GET', value?: unknown): Promise<T> {
  const response = await fetch(path, { method, headers: { 'content-type': 'application/json', 'x-demo-role': role }, body: value ? JSON.stringify(value) : undefined })
  const payload = await response.json() as T & { error?: string }
  if (!response.ok) throw new Error(payload.error || 'Request failed')
  return payload
}
export const api = {
  state: () => request<State>('/api/state'),
  fixture: () => request<Run>('/api/runs/fixture', 'POST'),
  active: () => request<Run>('/api/runs/active', 'POST'),
  escalation: (type: 'timeout' | 'repairs') => request<Run>(`/api/runs/${type}`, 'POST'),
  deny: (type: 'source' | 'skill' | 'command') => request<Run>(`/api/runs/deny/${type}`, 'POST'),
  disable: (reason: string) => request<State>('/api/profile/disable', 'POST', { reason, confirmation: 'DISABLE PROFILE' }),
  revokeSkill: (skillId: string) => request<State>('/api/skills/revoke', 'POST', { skillId, confirmation: 'REVOKE SKILL' }),
  reset: () => request<State>('/api/reset', 'POST', { confirmation: 'RESET DEMO' }),
  repositories: () => request<Array<{ name: string; path: string }>>('/api/repositories'),
  deployOpenCode: (value: { repositoryPath: string; agent: { id: string; description: string; system: string }; skills: string[]; permissions: Array<{ action: string; resource: string; effect: 'allow' | 'deny' | 'ask' }> }) => request<{ target: string; runtime: { available: boolean; output: string } }>('/api/opencode/deploy', 'POST', value),
}
