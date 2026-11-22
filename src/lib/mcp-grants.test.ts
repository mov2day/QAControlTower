import { describe, expect, it } from 'vitest'
import type { McpAccess, McpServerInfo } from '../types'
import { dropWrites, emptyEntry, grantAll, grantState, revokeAll, toolsOf } from './mcp-grants'

const server: McpServerInfo = {
  name: 's',
  readerId: 'mcp-s',
  type: 'local',
  enabled: true,
  error: null,
  tools: [
    { name: 'read_a', description: '', readOnly: true },
    { name: 'read_b', description: '', readOnly: true },
    { name: 'write_c', description: '', readOnly: false },
    { name: 'unknown_d', description: '', readOnly: null },
  ],
}

describe('MCP grants', () => {
  it('grants only the read-only tools by default, and everything when asked', () => {
    const entry = grantAll(emptyEntry('s'), server.tools, true)
    expect(entry.tools).toEqual([
      { name: 'read_a', write: false },
      { name: 'read_b', write: false },
    ])
    expect(grantAll(emptyEntry('s'), server.tools, false).tools.map((tool) => tool.name)).toEqual([
      'read_a',
      'read_b',
      'write_c',
      'unknown_d',
    ])
  })

  it('treats a tool with no read-only declaration as a write', () => {
    const all = grantAll(emptyEntry('s'), server.tools, false)
    expect(all.tools.find((tool) => tool.name === 'unknown_d')?.write).toBe(true)
  })

  it('keeps stages and tools already granted, and does not grant twice', () => {
    const before: McpAccess = { server: 's', tools: [{ name: 'write_c', write: true }], stages: ['plan'] }
    const after = grantAll(before, server.tools, true)
    expect(after.stages).toEqual(['plan'])
    expect(after.tools.map((tool) => tool.name)).toEqual(['write_c', 'read_a', 'read_b'])
    expect(grantAll(after, server.tools, true).tools).toHaveLength(3)
  })

  it('revokes everything, or only the writes', () => {
    const all = grantAll(emptyEntry('s'), server.tools, false)
    expect(revokeAll(all).tools).toEqual([])
    expect(dropWrites(all).tools.map((tool) => tool.name)).toEqual(['read_a', 'read_b'])
  })

  it('summarises what is granted', () => {
    expect(grantState(server.tools, emptyEntry('s'))).toMatchObject({
      granted: 0,
      total: 4,
      readOnlyOnly: false,
    })
    expect(grantState(server.tools, grantAll(emptyEntry('s'), server.tools, true))).toMatchObject({
      granted: 2,
      writes: 0,
      readOnlyOnly: true,
    })
    expect(grantState(server.tools, grantAll(emptyEntry('s'), server.tools, false))).toMatchObject({
      granted: 4,
      writes: 2,
      readOnlyOnly: false,
    })
  })

  it('lists a tool granted by hand that the server did not list', () => {
    const entry: McpAccess = { server: 's', tools: [{ name: 'hidden', write: true }], stages: ['research'] }
    expect(toolsOf(server, entry).at(-1)).toMatchObject({ name: 'hidden', readOnly: false })
  })
})
