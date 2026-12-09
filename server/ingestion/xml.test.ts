import { describe, expect, it } from 'vitest'
import { DEFAULT_XML_LIMITS, XmlError, childrenNamed, parseXml } from './xml.js'

describe('safe XML reader', () => {
  it('parses elements, attributes, text, CDATA, comments and the predefined entities', () => {
    const root = parseXml(
      `<?xml version="1.0"?><!-- hi --><a x="1 &amp; 2" y='q'><b>t &lt;1&gt;</b><c/><d><![CDATA[<raw & text>]]></d><e>&#65;&#x42;</e></a>`,
    )
    expect(root.name).toBe('a')
    expect(root.attrs).toEqual({ x: '1 & 2', y: 'q' })
    expect(childrenNamed(root, 'b')[0].text).toBe('t <1>')
    expect(childrenNamed(root, 'd')[0].text).toBe('<raw & text>')
    expect(childrenNamed(root, 'e')[0].text).toBe('AB')
    expect(root.children.map((c) => c.name)).toEqual(['b', 'c', 'd', 'e'])
  })

  it.each([
    ['a DOCTYPE', '<!DOCTYPE a [<!ENTITY x "y">]><a>&x;</a>'],
    ['an entity declaration', '<!ENTITY x "y"><a/>'],
    ['an undeclared entity', '<a>&xxe;</a>'],
    ['an external-style entity', '<a>&file;</a>'],
    [
      'a billion-laughs payload',
      '<!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;">]><lolz>&lol2;</lolz>',
    ],
  ])('refuses %s', (_label, xml) => {
    expect(() => parseXml(xml)).toThrow(XmlError)
  })

  it.each([
    ['mismatched tags', '<a><b></a></b>'],
    ['an unclosed element', '<a><b>'],
    ['two roots', '<a/><b/>'],
    ['text outside the root', 'hello<a/>'],
    ['unquoted attributes', '<a x=1/>'],
    ['duplicate attributes', '<a x="1" x="2"/>'],
    ['a "<" in an attribute', '<a x="<"/>'],
    ['an unterminated comment', '<a><!-- no end</a>'],
    ['a control character reference', '<a>&#1;</a>'],
    ['nothing at all', ''],
  ])('rejects malformed input: %s', (_label, xml) => {
    expect(() => parseXml(xml)).toThrow(XmlError)
  })

  it('bounds depth, size, element count and attributes', () => {
    expect(() => parseXml('<a>'.repeat(70) + '</a>'.repeat(70))).toThrow(/nested too deeply/)
    expect(() => parseXml(`<a>${'<b/>'.repeat(50)}</a>`, { ...DEFAULT_XML_LIMITS, maxNodes: 10 })).toThrow(
      /too many elements/,
    )
    expect(() => parseXml(`<a>${'x'.repeat(100)}</a>`, { ...DEFAULT_XML_LIMITS, maxBytes: 50 })).toThrow(
      /too large/,
    )
    expect(() =>
      parseXml(`<a>${'x'.repeat(100)}</a>`, { ...DEFAULT_XML_LIMITS, maxTextPerNode: 50 }),
    ).toThrow(/too much text/)
    const attrs = Array.from({ length: 101 }, (_, i) => `a${i}="1"`).join(' ')
    expect(() => parseXml(`<a ${attrs}/>`)).toThrow(/Too many attributes/)
  })

  it('finishes quickly on adversarial repetition', () => {
    const started = Date.now()
    expect(() => parseXml('<a ' + 'x="1" '.repeat(5) + '>' + '<!--'.repeat(1000))).toThrow(XmlError)
    parseXml('<a>' + '<b>t</b>'.repeat(50_000) + '</a>')
    expect(Date.now() - started).toBeLessThan(2000)
  })
})
