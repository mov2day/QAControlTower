// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { editToml, getPath, parseToml, renderValue, TomlError } from './toml.js'

describe('parseToml', () => {
  it('reads every value form a config file uses', () => {
    const { data } = parseToml(`# comment
title = "a \\"quoted\\" \\u00e9" # trailing
literal = 'C:\\path'
multi = """
line one
line two"""
raw = '''
keep \\n as is'''
int = 1_000
hex = 0xff
float = -1.5e3
yes = true
date = 1979-05-27T07:32:00Z
list = [
  1,
  2, # comment
]
inline = { a = 1, "b c" = "x" }
dotted.key = "v"

[table."quoted key"]
x = 1

[[items]]
name = "one"
[[items]]
name = "two"
`)
    expect(data.title).toBe('a "quoted" é')
    expect(data.literal).toBe('C:\\path')
    expect(data.multi).toBe('line one\nline two')
    expect(data.raw).toBe('keep \\n as is')
    expect([data.int, data.hex, data.float, data.yes]).toEqual([1000, 255, -1500, true])
    expect(data.date).toBe('1979-05-27T07:32:00Z')
    expect(data.list).toEqual([1, 2])
    expect(data.inline).toEqual({ a: 1, 'b c': 'x' })
    expect(getPath(data, ['dotted', 'key'])).toBe('v')
    expect(getPath(data, ['table', 'quoted key', 'x'])).toBe(1)
    expect(data.items).toEqual([{ name: 'one' }, { name: 'two' }])
  })

  it('records where each statement is', () => {
    const { statements } = parseToml('a = 1\n\n[t]\nb = [\n 1,\n]\n')
    expect(statements).toEqual([
      { kind: 'pair', path: ['a'], start: 0, end: 0 },
      { kind: 'header', path: ['t'], start: 2, end: 2 },
      { kind: 'pair', path: ['t', 'b'], start: 3, end: 5 },
    ])
  })

  it.each([
    ['a = 1\na = 2\n', 'defined twice'],
    ['[t]\n[t]\n', 'defined twice'],
    ['t.x = 1\n[t]\n', 'defined twice'],
    ['t = { a = 1 }\n[t]\n', 'already a value'],
    ['a = \n', 'Expected a value'],
    ['a = "open\n', 'Newline in a string'],
    ['a = what\n', 'Unrecognised value'],
    ['[t\n', 'close'],
  ])('refuses %j', (text, message) => {
    expect(() => parseToml(text)).toThrow(TomlError)
    expect(() => parseToml(text)).toThrow(message)
  })
})

describe('renderValue', () => {
  it('writes values TOML reads back', () => {
    const value = { s: 'x "y"', n: 2, b: false, l: ['a', 1], t: { 'k k': 'v' }, m: 'one\ntwo' }
    const text = Object.entries(value)
      .map(([key, item]) => `${key} = ${renderValue(item)}`)
      .join('\n')
    expect(parseToml(text).data).toEqual(value)
  })
})

describe('editToml', () => {
  const persons = `# My Codex settings
model = "o3" # I like this one
personality = "terse"

[features]
# keep this
memories = true

[mcp_servers.docs]
command = "docs-mcp"
`

  it("keeps the person's lines byte for byte", () => {
    const out = editToml(persons, { set: [{ path: ['approval_policy'], value: 'on-request' }], remove: [] })
    expect(out).toBe(
      persons.replace('personality = "terse"\n', 'personality = "terse"\napproval_policy = "on-request"\n'),
    )
  })

  it("replaces the person's own value of a key the Tower sets", () => {
    const out = editToml(persons, { set: [{ path: ['model'], value: 'gpt-5.4' }], remove: [] })
    expect(out).not.toContain('o3')
    expect(parseToml(out).data.model).toBe('gpt-5.4')
    expect(out).toContain('# My Codex settings')
  })

  it("sets a key inside the person's own table", () => {
    const out = editToml(persons, { set: [{ path: ['features', 'multi_agent'], value: false }], remove: [] })
    expect(out).toContain('memories = true\nmulti_agent = false\n')
  })

  it('adds a new table at the end', () => {
    const out = editToml(persons, {
      set: [
        { path: ['permissions', 'control_tower', 'filesystem', '/r/**/.env'], value: 'deny' },
        { path: ['permissions', 'control_tower', 'filesystem', '/r/.git'], value: 'read' },
      ],
      remove: [],
    })
    expect(
      out.endsWith('\n[permissions.control_tower.filesystem]\n"/r/**/.env" = "deny"\n"/r/.git" = "read"\n'),
    ).toBe(true)
  })

  it('removes a table with its body and keeps the comments of the next one', () => {
    const text = `a = 1\n\n[old]\nx = 1\n\n# about next\n[next]\ny = 2\n`
    expect(editToml(text, { set: [], remove: [['old']] })).toBe('a = 1\n\n# about next\n[next]\ny = 2\n')
  })

  it('refuses a key under an inline value', () => {
    expect(() =>
      editToml('features = { memories = true }\n', {
        set: [{ path: ['features', 'multi_agent'], value: false }],
        remove: [],
      }),
    ).toThrow('Write it as a [features] table')
  })

  it('writes a dotted key when the table exists through dotted keys', () => {
    const out = editToml('features.memories = true\n', {
      set: [{ path: ['features', 'multi_agent'], value: false }],
      remove: [],
    })
    expect(out).toBe('features.memories = true\nfeatures.multi_agent = false\n')
  })

  it('puts root keys above the first header and its comments', () => {
    const out = editToml('# intro\n[t]\nx = 1\n', { set: [{ path: ['model'], value: 'm' }], remove: [] })
    expect(out).toBe('model = "m"\n\n# intro\n[t]\nx = 1\n')
  })

  it('builds a file from nothing', () => {
    const out = editToml('', {
      set: [
        { path: ['model'], value: 'm' },
        { path: ['features', 'multi_agent'], value: false },
        { path: ['approval_policy'], value: 'on-request' },
      ],
      remove: [],
    })
    expect(out).toBe('model = "m"\napproval_policy = "on-request"\n\n[features]\nmulti_agent = false\n')
  })
})
