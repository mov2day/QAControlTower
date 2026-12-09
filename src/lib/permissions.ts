import type { Role } from '../types'

/** What each role may do. Shared by the server (enforcement) and the UI (what to offer). */
export type Permission =
  | 'read'
  | 'bindings:write'
  | 'publish'
  | 'revoke'
  | 'run:start'
  | 'run:review'
  | 'run:cancel'
  | 'run:pause'
  | 'run:resume'
  | 'run:repair'
  | 'run:ingest'
  | 'instruction:approve'
  | 'admin'

export const GRANTS: Record<Role, Permission[]> = {
  viewer: ['read'],
  reviewer: ['read', 'run:review', 'run:cancel', 'run:pause', 'instruction:approve'],
  owner: [
    'read',
    'bindings:write',
    'publish',
    'revoke',
    'run:start',
    'run:review',
    'run:cancel',
    'run:pause',
    'run:resume',
    'run:repair',
    'run:ingest',
    'instruction:approve',
  ],
  admin: [
    'read',
    'bindings:write',
    'publish',
    'revoke',
    'run:start',
    'run:review',
    'run:cancel',
    'run:pause',
    'run:resume',
    'run:repair',
    'run:ingest',
    'instruction:approve',
    'admin',
  ],
}

export const can = (role: Role, permission: Permission) => GRANTS[role].includes(permission)
