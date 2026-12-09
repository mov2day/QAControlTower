import { describe, expect, it } from 'vitest'
import { createSerializer } from './serial.js'
import { markPublished } from './instructions.js'
import { sha256 } from './hash.js'
import type { Binding } from '../src/types.js'

describe('createSerializer', () => {
  it('never overlaps jobs with the same key, and one failure does not block the next', async () => {
    const serialize = createSerializer()
    const log: string[] = []
    let version = 7
    const publish = (name: string, fail = false) =>
      serialize('bnd', async () => {
        const mine = version + 1 // derived inside the lock, as publishing does
        log.push(`${name} start v${mine}`)
        await new Promise((r) => setTimeout(r, 10))
        if (fail) throw new Error('deploy failed')
        version = mine
        log.push(`${name} end v${mine}`)
      })
    const results = await Promise.allSettled([publish('a'), publish('b', true), publish('c')])
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled'])
    expect(log).toEqual(['a start v8', 'a end v8', 'b start v9', 'c start v9', 'c end v9'])
  })
})

describe('markPublished', () => {
  it('marks the instruction that was deployed, not one edited while deploying', () => {
    const binding = {
      agents: [{ id: 'implementer', prompt: 'edited during deploy' }],
      instructionVersions: [
        { agentId: 'implementer', hash: sha256('sent to deploy'), publishedIn: [] as number[] },
        { agentId: 'implementer', hash: sha256('edited during deploy'), publishedIn: [] as number[] },
      ],
    } as unknown as Binding
    markPublished(binding, 8, [{ agentId: 'implementer', hash: sha256('sent to deploy') }])
    expect(binding.instructionVersions!.map((v) => v.publishedIn)).toEqual([[8], []])
  })
})
