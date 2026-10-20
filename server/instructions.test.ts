import { describe, expect, it } from 'vitest'
import type { Binding, SkillRef } from '../src/types.js'
import { cloneBuiltInAgents } from './catalog.js'
import {
  approveInstruction,
  markPublished,
  skillDrift,
  SYSTEM_ACTOR,
  syncInstructionVersions,
  unapprovedInstructions,
  withoutPromptBodies,
} from './instructions.js'

const alice = { id: 'tok_a', label: 'alice (owner)' }
const bob = { id: 'tok_b', label: 'bob (reviewer)' }

const binding = (): Binding => {
  const b = {
    agents: cloneBuiltInAgents(),
    governance: { requireInstructionApproval: true },
  } as unknown as Binding
  syncInstructionVersions(b, SYSTEM_ACTOR)
  return b
}

const edit = (b: Binding, agentId: string, prompt: string, actor = alice) => {
  b.agents.find((a) => a.id === agentId)!.prompt = prompt
  return syncInstructionVersions(b, actor)
}

describe('instruction versions', () => {
  it('records an approved baseline revision per agent', () => {
    const b = binding()
    expect(b.instructionVersions).toHaveLength(b.agents.length)
    expect(b.instructionVersions!.every((v) => v.version === 1 && v.status === 'approved')).toBe(true)
    expect(unapprovedInstructions(b)).toEqual([])
    expect(syncInstructionVersions(b, alice)).toEqual([])
  })

  it('turns an edit into an unapproved draft with a content hash', () => {
    const b = binding()
    expect(edit(b, 'research', 'Be thorough.')).toEqual(['research'])
    const latest = b.instructionVersions!.filter((v) => v.agentId === 'research').at(-1)!
    expect(latest).toMatchObject({ version: 2, status: 'draft', createdBy: 'alice (owner)' })
    expect(latest.hash).toMatch(/^[0-9a-f]{64}$/)
    expect(unapprovedInstructions(b)).toEqual(['research'])
  })

  it('keeps one draft while its author keeps editing, but a second person starts a new revision', () => {
    const b = binding()
    edit(b, 'research', 'one')
    edit(b, 'research', 'one two')
    expect(b.instructionVersions!.filter((v) => v.agentId === 'research')).toHaveLength(2)
    edit(b, 'research', 'one two three', bob)
    expect(b.instructionVersions!.filter((v) => v.agentId === 'research')).toHaveLength(3)
  })

  it('requires a different person to approve when approval is required', () => {
    const b = binding()
    edit(b, 'planner', 'Plan carefully.')
    expect(() => approveInstruction(b, 'planner', alice)).toThrow(/different person/)
    const approved = approveInstruction(b, 'planner', bob)
    expect(approved).toMatchObject({ status: 'approved', approvedBy: 'bob (reviewer)' })
    expect(unapprovedInstructions(b)).toEqual([])
  })

  it('lets the author approve when approval is not required', () => {
    const b = binding()
    b.governance = { requireInstructionApproval: false }
    edit(b, 'planner', 'Plan carefully.')
    expect(approveInstruction(b, 'planner', alice).status).toBe('approved')
  })

  it('refuses to approve when nothing is pending', () => {
    expect(() => approveInstruction(binding(), 'planner', bob)).toThrow(/no unapproved/)
  })

  it('treats a revert to earlier approved text as already approved', () => {
    const b = binding()
    const original = b.agents.find((a) => a.id === 'research')!.prompt
    edit(b, 'research', 'changed')
    approveInstruction(b, 'research', bob)
    edit(b, 'research', original, bob)
    const latest = b.instructionVersions!.filter((v) => v.agentId === 'research').at(-1)!
    expect(latest.status).toBe('approved')
    expect(latest.approvedBy).toContain('revert to v1')
  })

  it('records which policy versions ran each revision', () => {
    const b = binding()
    markPublished(b, 4)
    markPublished(b, 4)
    expect(b.instructionVersions!.every((v) => v.publishedIn.join() === '4')).toBe(true)
  })

  it('strips prompt bodies from the state view without touching the stored history', () => {
    const b = binding()
    const view = withoutPromptBodies(b)
    expect(view.instructionVersions!.every((v) => v.prompt === undefined)).toBe(true)
    expect(b.instructionVersions!.every((v) => typeof v.prompt === 'string')).toBe(true)
  })
})

describe('skillDrift', () => {
  const skill = (id: string, hash: string) => ({ id, hash }) as SkillRef
  const deployed = {
    lastDeployment: {
      skills: [
        { id: 'cart', hash: 'aaa' },
        { id: 'pay', hash: 'bbb' },
      ],
    },
  } as unknown as Binding

  it('reports changed and missing skills only', () => {
    expect(skillDrift(deployed, [skill('cart', 'aaa'), skill('pay', 'zzz')])).toEqual([
      { id: 'pay', reason: 'changed' },
    ])
    expect(skillDrift(deployed, [skill('cart', 'aaa')])).toEqual([{ id: 'pay', reason: 'missing' }])
    expect(skillDrift(deployed, [skill('cart', 'aaa'), skill('pay', 'bbb'), skill('new', 'c')])).toEqual([])
  })

  it('has no opinion before anything was deployed', () => {
    expect(skillDrift({} as Binding, [skill('cart', 'x')])).toEqual([])
  })
})
