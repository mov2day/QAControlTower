import { describe, expect, it } from 'vitest'
import { describeSite, siteOptions } from './sites'

const patterns = (input: string) => siteOptions(input)?.map((option) => option.pattern)

describe('siteOptions', () => {
  it('offers only the site for a bare host', () => {
    expect(patterns('docs.example.com')).toEqual(['https://docs.example.com/*'])
    expect(patterns('https://Docs.Example.com')).toEqual(['https://docs.example.com/*'])
  })

  it('offers the page, its section and the site for a pasted URL', () => {
    expect(siteOptions('https://docs.example.com/guide/intro/setup?x=1')).toEqual([
      { label: 'This page', pattern: 'https://docs.example.com/guide/intro/setup?x=1' },
      { label: 'This section', pattern: 'https://docs.example.com/guide/intro/*' },
      { label: 'Whole site', pattern: 'https://docs.example.com/*' },
    ])
    expect(patterns('https://example.com/about')).toEqual([
      'https://example.com/about',
      'https://example.com/*',
    ])
  })

  it('reads wildcard subdomains, ports and http', () => {
    expect(siteOptions('*.example.com')).toEqual([
      { label: 'All subdomains', pattern: 'https://*.example.com/*' },
    ])
    expect(patterns('http://localhost:3000/app')).toEqual([
      'http://localhost:3000/app',
      'http://localhost:3000/*',
    ])
  })

  it('keeps a path pattern as written', () => {
    expect(patterns('https://example.com/docs/*')).toEqual(['https://example.com/docs/*'])
  })

  it('rejects what is not a web address', () => {
    for (const bad of [
      '',
      'ftp://x.com',
      'javascript:alert(1)',
      'a b.com',
      'user@x.com',
      'https://a@b.com/',
      'exa*mple.com',
      '/etc/passwd',
    ]) {
      expect(siteOptions(bad)).toBeNull()
    }
  })
})

describe('describeSite', () => {
  it('says what a stored pattern covers', () => {
    expect(describeSite('https://docs.example.com/*')).toBe('Whole site docs.example.com')
    expect(describeSite('https://*.example.com/*')).toBe('Subdomains of example.com')
    expect(describeSite('https://example.com/docs/*')).toBe('example.com/docs/*')
    expect(describeSite('http://localhost:3000/*')).toBe('Whole site localhost:3000 (plain http)')
    for (const any of ['*', 'https://*', '*://*', 'https*']) expect(describeSite(any)).toBe('Any website')
  })
})
