import type {
  Binding,
  McpServerInfo,
  ProviderModel,
  Repository,
  Run,
  SkillRef,
  Stage,
  TowerState,
} from './types'

const BASE = import.meta.env.DEV ? (import.meta.env.VITE_API_URL ?? 'http://127.0.0.1:8787') : ''

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  })
  const text = await response.text()
  const data = text ? JSON.parse(text) : null
  if (!response.ok) throw new Error(data?.error ?? `Request failed: ${response.status}`)
  return data as T
}

export const api = {
  state: () => call<TowerState>('/api/state'),
  repositories: () => call<Repository[]>('/api/repositories'),
  skills: (repositoryPath: string) =>
    call<SkillRef[]>(`/api/skills?repositoryPath=${encodeURIComponent(repositoryPath)}`),
  models: (repositoryPath: string) =>
    call<ProviderModel[]>(`/api/models?repositoryPath=${encodeURIComponent(repositoryPath)}`),
  mcp: (repositoryPath: string) =>
    call<McpServerInfo[]>(`/api/mcp?repositoryPath=${encodeURIComponent(repositoryPath)}`),

  createBinding: (repository: Repository) =>
    call<Binding>('/api/bindings', {
      method: 'POST',
      body: JSON.stringify({
        repositoryPath: repository.path,
        repositoryName: repository.name,
      }),
    }),
  saveBinding: (id: string, patch: Partial<Binding>) =>
    call<Binding>(`/api/bindings/${id}`, { method: 'PUT', body: JSON.stringify(patch) }),
  publish: (id: string) => call<Binding>(`/api/bindings/${id}/publish`, { method: 'POST' }),
  revoke: (id: string, reason: string) =>
    call<Binding>(`/api/bindings/${id}/revoke`, {
      method: 'POST',
      body: JSON.stringify({ reason, confirmation: 'REVOKE' }),
    }),
  revokeSkill: (id: string, skillId: string, reason: string) =>
    call<Binding>(`/api/bindings/${id}/skills/${encodeURIComponent(skillId)}/revoke`, {
      method: 'POST',
      body: JSON.stringify({ reason, confirmation: 'REVOKE' }),
    }),
  restoreSkill: (id: string, skillId: string, reason: string) =>
    call<Binding>(`/api/bindings/${id}/skills/${encodeURIComponent(skillId)}/restore`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  startRun: (bindingId: string, task: string) =>
    call<Run>('/api/runs', { method: 'POST', body: JSON.stringify({ bindingId, task }) }),
  review: (runId: string, stage: Stage, decision: 'approved' | 'rejected', note: string) =>
    call<Run>(`/api/runs/${runId}/review`, {
      method: 'POST',
      body: JSON.stringify({ stage, decision, note }),
    }),
  cancelRun: (runId: string) => call<Run>(`/api/runs/${runId}/cancel`, { method: 'POST' }),
}
