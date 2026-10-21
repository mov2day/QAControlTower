/**
 * A deliberately small XML reader for test reports. It is not a general XML parser: it refuses
 * everything that makes XML dangerous (DOCTYPE, entity declarations, external references) and
 * bounds depth, node count and text size, so a hostile report cannot expand or hang.
 */

export interface XmlNode {
  name: string
  attrs: Record<string, string>
  children: XmlNode[]
  /** Character data directly inside this element, concatenated. */
  text: string
}

export class XmlError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'XmlError'
  }
}

export interface XmlLimits {
  maxDepth: number
  maxNodes: number
  maxAttributes: number
  maxTextPerNode: number
  maxBytes: number
}

export const DEFAULT_XML_LIMITS: XmlLimits = {
  maxDepth: 64,
  maxNodes: 200_000,
  maxAttributes: 100,
  maxTextPerNode: 200_000,
  maxBytes: 20 * 1024 * 1024,
}

const NAME_START = /[A-Za-z_:]/
const NAME_CHAR = /[A-Za-z0-9_:.-]/
const PREDEFINED: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }

function decode(raw: string): string {
  if (!raw.includes('&')) return raw
  return raw.replace(/&(#x[0-9A-Fa-f]{1,6}|#[0-9]{1,7}|[A-Za-z][A-Za-z0-9]*);/g, (_match, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
      if (
        !Number.isFinite(code) ||
        (code < 0x20 && code !== 9 && code !== 10 && code !== 13) ||
        code > 0x10ffff
      ) {
        throw new XmlError('A character reference is outside the allowed range.')
      }
      return String.fromCodePoint(code)
    }
    const value = PREDEFINED[body]
    if (value === undefined) throw new XmlError(`Entity &${body}; is not allowed.`)
    return value
  })
}

export function parseXml(input: string, limits: XmlLimits = DEFAULT_XML_LIMITS): XmlNode {
  if (Buffer.byteLength(input) > limits.maxBytes) throw new XmlError('The XML document is too large.')
  const length = input.length
  let position = 0
  let nodes = 0
  const stack: XmlNode[] = []
  let root: XmlNode | null = null

  const fail = (message: string): never => {
    throw new XmlError(`${message} (at offset ${position})`)
  }
  const addText = (value: string) => {
    const top = stack[stack.length - 1]
    if (!top) {
      if (value.trim()) fail('Text outside the root element')
      return
    }
    if (top.text.length + value.length > limits.maxTextPerNode) fail('An element holds too much text')
    top.text += value
  }

  while (position < length) {
    const open = input.indexOf('<', position)
    if (open === -1) {
      addText(decode(input.slice(position)))
      position = length
      break
    }
    if (open > position) addText(decode(input.slice(position, open)))
    position = open

    if (input.startsWith('<!--', position)) {
      const end = input.indexOf('-->', position + 4)
      if (end === -1) fail('Unterminated comment')
      position = end + 3
      continue
    }
    if (input.startsWith('<![CDATA[', position)) {
      const end = input.indexOf(']]>', position + 9)
      if (end === -1) fail('Unterminated CDATA section')
      addText(input.slice(position + 9, end))
      position = end + 3
      continue
    }
    if (input.startsWith('<!', position)) fail('DOCTYPE and entity declarations are not allowed')
    if (input.startsWith('<?', position)) {
      const end = input.indexOf('?>', position + 2)
      if (end === -1) fail('Unterminated processing instruction')
      position = end + 2
      continue
    }
    if (input.startsWith('</', position)) {
      const end = input.indexOf('>', position + 2)
      if (end === -1) fail('Unterminated closing tag')
      const name = input.slice(position + 2, end).trim()
      const top = stack.pop()
      if (!top || top.name !== name) fail(`Closing tag </${name}> does not match`)
      position = end + 1
      continue
    }

    // Opening tag
    position += 1
    if (!NAME_START.test(input[position] ?? '')) fail('Invalid tag name')
    let nameEnd = position
    while (nameEnd < length && NAME_CHAR.test(input[nameEnd])) nameEnd++
    const node: XmlNode = { name: input.slice(position, nameEnd), attrs: {}, children: [], text: '' }
    position = nameEnd
    if (++nodes > limits.maxNodes) fail('The document has too many elements')

    let selfClosing = false
    let attributes = 0
    for (;;) {
      while (position < length && /\s/.test(input[position])) position++
      if (position >= length) fail('Unterminated tag')
      if (input[position] === '/') {
        if (input[position + 1] !== '>') fail('Malformed self-closing tag')
        selfClosing = true
        position += 2
        break
      }
      if (input[position] === '>') {
        position += 1
        break
      }
      if (!NAME_START.test(input[position])) fail('Invalid attribute name')
      let attrEnd = position
      while (attrEnd < length && NAME_CHAR.test(input[attrEnd])) attrEnd++
      const attrName = input.slice(position, attrEnd)
      position = attrEnd
      while (position < length && /\s/.test(input[position])) position++
      if (input[position] !== '=') fail('Attribute without a value')
      position += 1
      while (position < length && /\s/.test(input[position])) position++
      const quote = input[position]
      if (quote !== '"' && quote !== "'") fail('Attribute values must be quoted')
      const close = input.indexOf(quote, position + 1)
      if (close === -1) fail('Unterminated attribute value')
      const value = input.slice(position + 1, close)
      if (value.includes('<')) fail('A "<" is not allowed in an attribute value')
      if (++attributes > limits.maxAttributes) fail('Too many attributes on one element')
      if (attrName in node.attrs) fail(`Duplicate attribute ${attrName}`)
      node.attrs[attrName] = decode(value)
      position = close + 1
    }

    const parent = stack[stack.length - 1]
    if (parent) parent.children.push(node)
    else if (root) fail('More than one root element')
    else root = node
    if (!selfClosing) {
      if (stack.length + 1 > limits.maxDepth) fail('The document is nested too deeply')
      stack.push(node)
    }
  }

  if (stack.length > 0) fail(`Element <${stack[stack.length - 1].name}> is never closed`)
  if (!root) throw new XmlError('The document has no root element.')
  return root
}

export const childrenNamed = (node: XmlNode, name: string): XmlNode[] =>
  node.children.filter((child) => child.name === name)
export const firstChild = (node: XmlNode, name: string): XmlNode | undefined =>
  node.children.find((child) => child.name === name)
