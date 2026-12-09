/**
 * Network rules as people think of them: a site, a section of a site, or one page. The stored form stays a
 * destination pattern (`https://host/path/*`) that the Tower's matcher reads, so nothing here changes what is signed.
 */

export interface SiteOption {
  /** What the person picks: "Whole site", "This section", "This page". */
  label: string
  /** The pattern that is stored. */
  pattern: string
}

const HOST = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i

/** Splits `host[:port]`, returning null when it is not a plain DNS name or localhost/IP with an optional port. */
function readHost(authority: string): string | null {
  const match = /^([^:]+)(:(\d+|\*))?$/.exec(authority.trim().toLowerCase())
  if (!match) return null
  const host = match[1].replace(/\.$/, '')
  if (!HOST.test(host)) return null
  return match[2] ? `${host}${match[2]}` : host
}

/**
 * Ways to allow what the person typed or pasted. Null when it is not a web address. A full URL offers the page,
 * its section and the whole site; a bare host or `*.domain` offers just the site.
 */
export function siteOptions(input: string): SiteOption[] | null {
  const text = input.trim()
  if (!text || /\s/.test(text) || text.includes('@')) return null
  const scheme = /^(https?):\/\//i.exec(text)?.[1].toLowerCase() ?? 'https'
  const rest = text.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^https?:\/\//i.test(text)) return null
  const slash = rest.search(/[/?#]/)
  const authority = slash === -1 ? rest : rest.slice(0, slash)
  const host = readHost(authority)
  if (!host) return null
  const site: SiteOption = {
    label: host.startsWith('*.') ? 'All subdomains' : 'Whole site',
    pattern: `${scheme}://${host}/*`,
  }
  if (slash === -1 || host.includes('*')) return [site]

  const path = rest.slice(slash).replace(/#.*$/, '')
  if (path === '' || path === '/') return [site]
  const options: SiteOption[] = []
  const bare = path.replace(/\?.*$/, '')
  if (!path.includes('*')) options.push({ label: 'This page', pattern: `${scheme}://${host}${path}` })
  else return [{ label: 'As written', pattern: `${scheme}://${host}${path}` }]
  const dir = bare.endsWith('/') ? bare : bare.slice(0, bare.lastIndexOf('/') + 1)
  if (dir !== '/' && dir !== '')
    options.push({ label: 'This section', pattern: `${scheme}://${host}${dir}*` })
  options.push(site)
  return options
}

/** A stored network pattern as a phrase: "Whole site docs.example.com", "Any website". */
export function describeSite(pattern: string): string {
  const text = pattern.trim()
  if (/^(\*+|https?\*+)$/i.test(text) || /^(\*|https?):\/\/\*\/?\*?$/i.test(text)) return 'Any website'
  const match = /^(?:(\*|https?):\/\/)?([^/?#]*)(.*)$/i.exec(text)
  if (!match) return text
  const [, scheme, authority, path] = match
  const host = authority.toLowerCase()
  const secure = scheme?.toLowerCase() === 'http' ? ' (plain http)' : ''
  const where = host.startsWith('*.') ? `Subdomains of ${host.slice(2)}` : host
  if (path === '' || path === '/*' || path === '*') {
    return host.startsWith('*.') ? `${where}${secure}` : `Whole site ${where}${secure}`
  }
  return `${where}${path}${secure}`
}

/** Site packs a person can add with one click; each only adds, never replaces what is there. */
export const SITE_PACKS: { label: string; hint: string; allow: string[]; merge: true }[] = [
  {
    label: 'Playwright docs',
    hint: 'playwright.dev',
    allow: ['https://playwright.dev/*'],
    merge: true,
  },
  {
    label: 'Web standards',
    hint: 'developer.mozilla.org, www.w3.org',
    allow: ['https://developer.mozilla.org/*', 'https://www.w3.org/*'],
    merge: true,
  },
]
