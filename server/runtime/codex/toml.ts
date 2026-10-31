/**
 * Just enough TOML to merge the Tower's keys into a `.codex/config.toml` that a person also edits. The parser
 * reads the whole TOML 1.0 syntax a config file uses and refuses what it cannot read; the editor changes only
 * the lines of the keys it sets or removes, so the person's comments, order and formatting survive.
 */

export type TomlValue = string | number | boolean | TomlValue[] | TomlTable
export interface TomlTable {
  [key: string]: TomlValue
}

export class TomlError extends Error {}

export interface Statement {
  kind: 'header' | 'array-header' | 'pair'
  /** Absolute: a pair's table prefix plus its own key. */
  path: string[]
  /** First and last line (0-based, inclusive). */
  start: number
  end: number
}

const BARE = /^[A-Za-z0-9_-]+$/
const isTable = (value: unknown): value is TomlTable =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const keyOf = (path: string[]) => JSON.stringify(path)

export function parseToml(text: string): { data: TomlTable; statements: Statement[] } {
  let pos = 0
  const lineAt = (at: number) => {
    let line = 0
    for (let i = 0; i < at && i < text.length; i++) if (text[i] === '\n') line++
    return line
  }
  const fail = (message: string): never => {
    throw new TomlError(`Line ${lineAt(pos) + 1}: ${message}`)
  }
  const peek = (n = 0) => text[pos + n]
  const skipSpaces = () => {
    while (peek() === ' ' || peek() === '\t') pos++
  }
  const skipComment = () => {
    if (peek() === '#') while (pos < text.length && peek() !== '\n') pos++
  }
  /** Spaces, newlines and comments, as allowed inside arrays. */
  const skipBlank = () => {
    for (;;) {
      skipSpaces()
      if (peek() === '#') skipComment()
      else if (peek() === '\n' || (peek() === '\r' && peek(1) === '\n')) pos += peek() === '\r' ? 2 : 1
      else return
    }
  }
  const endOfLine = () => {
    skipSpaces()
    skipComment()
    if (peek() === '\r') pos++
    if (pos < text.length && peek() !== '\n') fail(`Unexpected "${peek()}".`)
  }

  const escapes: Record<string, string> = {
    b: '\b',
    t: '\t',
    n: '\n',
    f: '\f',
    r: '\r',
    '"': '"',
    '\\': '\\',
  }
  const basicString = (multiline: boolean): string => {
    let out = ''
    for (;;) {
      if (pos >= text.length) fail('Unterminated string.')
      const ch = peek()
      if (multiline && text.startsWith('"""', pos)) {
        // Up to two quotes may sit right before the closing delimiter.
        let extra = 0
        while (text[pos + 3 + extra] === '"' && extra < 2) extra++
        out += '"'.repeat(extra)
        pos += 3 + extra
        return out
      }
      if (!multiline && ch === '"') {
        pos++
        return out
      }
      if (!multiline && ch === '\n') fail('Newline in a string.')
      if (ch === '\\') {
        const next = peek(1)
        if (multiline && /[ \t\r\n]/.test(next ?? '')) {
          // A line-ending backslash trims the newline and the whitespace after it.
          let look = pos + 1
          while (text[look] === ' ' || text[look] === '\t') look++
          if (text[look] === '\r') look++
          if (text[look] !== '\n') fail('Invalid escape.')
          pos = look
          while (/[ \t\r\n]/.test(peek() ?? '')) pos++
          continue
        }
        if (next === 'u' || next === 'U') {
          const size = next === 'u' ? 4 : 8
          const hex = text.slice(pos + 2, pos + 2 + size)
          if (!new RegExp(`^[0-9a-fA-F]{${size}}$`).test(hex)) fail('Invalid unicode escape.')
          out += String.fromCodePoint(parseInt(hex, 16))
          pos += 2 + size
          continue
        }
        if (!(next in escapes)) fail(`Invalid escape "\\${next}".`)
        out += escapes[next]
        pos += 2
        continue
      }
      out += ch
      pos++
    }
  }
  const literalString = (multiline: boolean): string => {
    const close = multiline ? "'''" : "'"
    const at = text.indexOf(close, pos)
    if (at < 0) fail('Unterminated string.')
    let end = at
    if (multiline) while (text[end + 3] === "'" && end - at < 2) end++
    const value = text.slice(pos, end)
    if (!multiline && value.includes('\n')) fail('Newline in a string.')
    pos = end + close.length
    return value
  }
  const string = (): string => {
    const multiline = text.startsWith('"""', pos) || text.startsWith("'''", pos)
    const literal = peek() === "'"
    pos += multiline ? 3 : 1
    if (multiline && peek() === '\n') pos++
    else if (multiline && peek() === '\r' && peek(1) === '\n') pos += 2
    return literal ? literalString(multiline) : basicString(multiline)
  }

  const key = (): string[] => {
    const parts: string[] = []
    for (;;) {
      skipSpaces()
      if (peek() === '"' || peek() === "'") {
        if (text.startsWith('"""', pos) || text.startsWith("'''", pos)) fail('A key cannot be multi-line.')
        parts.push(string())
      } else {
        const match = /^[A-Za-z0-9_-]+/.exec(text.slice(pos))
        if (!match) fail('Expected a key.')
        parts.push(match![0])
        pos += match![0].length
      }
      skipSpaces()
      if (peek() !== '.') return parts
      pos++
    }
  }

  const scalar = (): TomlValue => {
    const match = /^[^,\]}\n#]+/.exec(text.slice(pos))
    if (!match) fail('Expected a value.')
    const token = match![0].replace(/[ \t\r]+$/, '')
    pos += token.length
    if (token === 'true') return true
    if (token === 'false') return false
    if (/^\d{4}-\d{2}-\d{2}([Tt ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?([Zz]|[+-]\d{2}:\d{2})?$/.test(token))
      return token
    if (/^\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(token)) return token
    const plain = token.replace(/_/g, '')
    if (/^[+-]?(0|[1-9]\d*)$/.test(plain)) return Number(plain)
    if (/^0x[0-9a-fA-F]+$/.test(plain)) return parseInt(plain.slice(2), 16)
    if (/^0o[0-7]+$/.test(plain)) return parseInt(plain.slice(2), 8)
    if (/^0b[01]+$/.test(plain)) return parseInt(plain.slice(2), 2)
    if (/^[+-]?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(plain)) return Number(plain)
    if (/^[+-]?inf$/.test(token)) return token.startsWith('-') ? -Infinity : Infinity
    if (/^[+-]?nan$/.test(token)) return NaN
    return fail(`Unrecognised value "${token}".`)
  }

  const value = (): TomlValue => {
    const ch = peek()
    if (ch === '"' || ch === "'") return string()
    if (ch === '[') {
      pos++
      const items: TomlValue[] = []
      for (;;) {
        skipBlank()
        if (peek() === ']') {
          pos++
          return items
        }
        items.push(value())
        skipBlank()
        if (peek() === ',') pos++
        else if (peek() !== ']') fail('Expected "," or "]" in an array.')
      }
    }
    if (ch === '{') {
      pos++
      const table: TomlTable = {}
      skipSpaces()
      if (peek() === '}') {
        pos++
        return table
      }
      for (;;) {
        const path = key()
        if (peek() !== '=') fail('Expected "=".')
        pos++
        skipSpaces()
        assign(table, path, value(), new Set())
        skipSpaces()
        if (peek() === ',') {
          pos++
          continue
        }
        if (peek() === '}') {
          pos++
          return table
        }
        fail('Expected "," or "}" in an inline table.')
      }
    }
    return scalar()
  }

  const root: TomlTable = {}
  /** Tables that may not be extended or redefined: inline tables and plain arrays. */
  const frozen = new Set<string>()
  /** Tables defined by a [header]; a second header for one is an error. */
  const defined = new Set<string>()
  /** Tables created by dotted keys; a [header] for one is an error. */
  const dotted = new Set<string>()

  function assign(
    table: TomlTable,
    path: string[],
    item: TomlValue,
    track: Set<string>,
    prefix: string[] = [],
  ) {
    let cursor = table
    for (let i = 0; i < path.length - 1; i++) {
      const here = [...prefix, ...path.slice(0, i + 1)]
      const existing = cursor[path[i]]
      if (existing === undefined) cursor[path[i]] = {}
      else if (!isTable(existing) || frozen.has(keyOf(here))) fail(`"${here.join('.')}" is already a value.`)
      track.add(keyOf(here))
      cursor = cursor[path[i]] as TomlTable
    }
    const last = path[path.length - 1]
    if (last in cursor) fail(`"${[...prefix, ...path].join('.')}" is defined twice.`)
    cursor[last] = item
    if (isTable(item) || Array.isArray(item)) frozen.add(keyOf([...prefix, ...path]))
  }

  const statements: Statement[] = []
  let current: string[] = []
  let currentTable = root
  const tableAt = (path: string[], forArray: boolean): TomlTable => {
    let cursor = root
    for (let i = 0; i < path.length; i++) {
      const here = path.slice(0, i + 1)
      const last = i === path.length - 1
      let existing = cursor[path[i]]
      if (last && forArray) {
        if (existing === undefined) existing = cursor[path[i]] = []
        if (!Array.isArray(existing) || frozen.has(keyOf(here)))
          fail(`"${here.join('.')}" is not an array of tables.`)
        const entry: TomlTable = {}
        ;(existing as TomlValue[]).push(entry)
        return entry
      }
      if (existing === undefined) existing = cursor[path[i]] = {}
      if (Array.isArray(existing) && !frozen.has(keyOf(here))) {
        // Inside the latest entry of an array of tables.
        cursor = existing[existing.length - 1] as TomlTable
        continue
      }
      if (!isTable(existing) || frozen.has(keyOf(here))) fail(`"${here.join('.')}" is already a value.`)
      cursor = existing as TomlTable
    }
    return cursor
  }

  for (;;) {
    skipBlank()
    if (pos >= text.length) break
    const start = lineAt(pos)
    if (peek() === '[') {
      const array = peek(1) === '['
      pos += array ? 2 : 1
      const path = key()
      if (array ? !text.startsWith(']]', pos) : peek() !== ']') fail('Expected the header to close.')
      pos += array ? 2 : 1
      endOfLine()
      if (!array) {
        if (defined.has(keyOf(path)) || dotted.has(keyOf(path)))
          fail(`The table "${path.join('.')}" is defined twice.`)
        defined.add(keyOf(path))
      }
      currentTable = tableAt(path, array)
      current = path
      statements.push({ kind: array ? 'array-header' : 'header', path, start, end: lineAt(pos) })
      continue
    }
    const path = key()
    if (peek() !== '=') fail('Expected "=".')
    pos++
    skipSpaces()
    const item = value()
    endOfLine()
    assign(currentTable, path, item, dotted, current)
    statements.push({ kind: 'pair', path: [...current, ...path], start, end: lineAt(pos) })
  }
  return { data: root, statements }
}

export function getPath(data: TomlTable, path: string[]): TomlValue | undefined {
  let cursor: TomlValue | undefined = data
  for (const part of path) {
    if (!isTable(cursor)) return undefined
    cursor = cursor[part]
  }
  return cursor
}

export const renderKey = (path: string[]) =>
  path.map((part) => (BARE.test(part) ? part : JSON.stringify(part))).join('.')

export function renderValue(value: TomlValue): string {
  if (typeof value === 'string') {
    // Multi-line text reads better as a literal block, when it can be one.
    if (value.includes('\n') && !value.includes("'''") && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(value)) {
      return `'''\n${value}'''`
    }
    return JSON.stringify(value)
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return `[${value.map(renderValue).join(', ')}]`
  const entries = Object.entries(value)
  return entries.length === 0
    ? '{}'
    : `{ ${entries.map(([k, v]) => `${renderKey([k])} = ${renderValue(v)}`).join(', ')} }`
}

const startsWith = (path: string[], prefix: string[]) =>
  prefix.length <= path.length && prefix.every((part, i) => path[i] === part)

export interface TomlEdit {
  set: Array<{ path: string[]; value: TomlValue }>
  remove: string[][]
}

/**
 * Sets and removes keys in a TOML text, touching only their own lines. Every statement at or below a path
 * that is set or removed goes (a header takes its body with it); each set path is then written into the
 * deepest table section that holds it, a new section at the end, or the root section. A path whose ancestor
 * the file holds as an inline value cannot be edited this way and is refused.
 */
export function editToml(text: string, edit: TomlEdit): string {
  const targets = [...edit.remove, ...edit.set.map((entry) => entry.path)]
  const { statements } = parseToml(text)
  const lines = text.split('\n')
  const drop = new Set<number>()
  const sections = statements.map((statement, index) => {
    if (statement.kind === 'pair') return null
    const next = statements.slice(index + 1).find((later) => later.kind !== 'pair')
    return next ? next.start : lines.length
  })
  statements.forEach((statement, index) => {
    for (const target of targets) {
      if (
        statement.kind === 'pair' &&
        startsWith(target, statement.path) &&
        target.length > statement.path.length
      ) {
        throw new TomlError(
          `"${statement.path.join('.')}" is written as a single value, so "${target.join('.')}" cannot be set beside it. Write it as a [${renderKey(statement.path)}] table.`,
        )
      }
      if (statement.kind === 'array-header' && startsWith(target, statement.path)) {
        throw new TomlError(
          `"${statement.path.join('.')}" is an array of tables, so "${target.join('.')}" cannot be set.`,
        )
      }
      if (!startsWith(statement.path, target)) continue
      let until = statement.kind === 'pair' ? statement.end + 1 : sections[index]!
      // Comments right above the next header introduce it, so they stay.
      if (statement.kind !== 'pair') {
        while (until - 1 > statement.end && lines[until - 1].trim().startsWith('#')) until--
      }
      for (let line = statement.start; line < until; line++) drop.add(line)
    }
  })
  let result = dropEmptyHeaders(lines.filter((_, index) => !drop.has(index)).join('\n'), edit.remove)
  for (const { path, value } of edit.set) result = insert(result, path, value)
  parseToml(result)
  return result
}

/** Headers a removal left with nothing in them, on the way to a removed key, go too. */
function dropEmptyHeaders(text: string, removed: string[][]): string {
  for (;;) {
    const { statements } = parseToml(text)
    const lines = text.split('\n')
    const empty = statements.find(
      (statement, index) =>
        statement.kind === 'header' &&
        statements[index + 1]?.kind !== 'pair' &&
        removed.some((target) => startsWith(target, statement.path)),
    )
    if (!empty) return text
    let end = empty.end + 1
    while (end < lines.length && lines[end].trim() === '') end++
    text = [...lines.slice(0, empty.start), ...lines.slice(end)].join('\n')
  }
}

function insert(text: string, path: string[], value: TomlValue): string {
  const { statements } = parseToml(text)
  const lines = text === '' ? [] : text.replace(/\n$/, '').split('\n')
  const headers = statements.filter((statement) => statement.kind === 'header')
  const sectionEnd = (header: Statement | null) => {
    const after = header ? statements.indexOf(header) + 1 : 0
    const next = statements.slice(after).findIndex((statement) => statement.kind !== 'pair')
    const body = statements.slice(after, next < 0 ? undefined : after + next)
    return body.length > 0 ? body[body.length - 1].end + 1 : header ? header.end + 1 : -1
  }
  const at = (line: number, entry: string[]) =>
    [...lines.slice(0, line), ...entry, ...lines.slice(line)].join('\n') + '\n'
  const holder = headers
    .filter((header) => startsWith(path, header.path) && header.path.length < path.length)
    .sort((a, b) => b.path.length - a.path.length)[0]
  const pair = (prefix: string[]) => `${renderKey(path.slice(prefix.length))} = ${renderValue(value)}`

  // A new section for the parent, at the end, unless the file already holds that table some other way.
  if (path.length > 1 && (!holder || holder.path.length < path.length - 1)) {
    const parent = path.slice(0, -1)
    const gap = lines.length > 0 && lines[lines.length - 1].trim() !== '' ? [''] : []
    const candidate = [...lines, ...gap, `[${renderKey(parent)}]`, pair(parent)].join('\n') + '\n'
    try {
      parseToml(candidate)
      return candidate
    } catch {
      // The table exists through dotted keys; write a dotted key into the section that holds it instead.
    }
  }
  if (holder) return at(sectionEnd(holder), [pair(holder.path)])
  const rootEnd = sectionEnd(null)
  if (rootEnd >= 0) return at(rootEnd, [pair([])])
  if (headers.length > 0) {
    // Above the first header, and above the comments that introduce it.
    let line = headers[0].start
    while (line > 0 && lines[line - 1].trim().startsWith('#')) line--
    return at(line, [pair([]), ''])
  }
  return at(lines.length, [pair([])])
}
