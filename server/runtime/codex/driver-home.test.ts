// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { codexSignIn, loginCommand, towerCodexHome } from './driver-home.js'

describe('the Tower Codex home', () => {
  it('is CT_CODEX_HOME, else codex-home next to the database, never ~/.codex', () => {
    expect(towerCodexHome({ CT_CODEX_HOME: '/srv/ct/codex' }, '/app')).toBe('/srv/ct/codex')
    expect(towerCodexHome({ CT_DATA_FILE: '/srv/ct/db/tower.db' }, '/app')).toBe('/srv/ct/db/codex-home')
    expect(towerCodexHome({ HOME: '/Users/p' }, '/app')).toBe('/app/data/codex-home')
  })

  it('gives the exact login command, quoted for a shell', () => {
    expect(loginCommand("/a b/it's")).toBe(
      `mkdir -p '/a b/it'\\''s' && CODEX_HOME='/a b/it'\\''s' codex login`,
    )
  })
})

describe('sign-in readiness', () => {
  const status = (code: number | null, output: string) => () => ({ status: code, output })

  it('is ready with a ChatGPT login', () => {
    expect(codexSignIn('/h', status(0, 'Logged in using ChatGPT'))).toEqual({
      signedIn: true,
      message: null,
      command: "mkdir -p '/h' && CODEX_HOME='/h' codex login",
    })
  })

  it('says "not signed in to Codex for the Tower" with the command when logged out', () => {
    const result = codexSignIn('/h', status(1, 'Not logged in'))
    expect(result.signedIn).toBe(false)
    expect(result.message).toBe(
      "Not signed in to Codex for the Tower. Run this once, in a terminal, and sign in with your ChatGPT account: mkdir -p '/h' && CODEX_HOME='/h' codex login",
    )
  })

  it('does not accept an API-key login', () => {
    const result = codexSignIn('/h', status(0, 'Logged in using an API key - sk-***'))
    expect(result.signedIn).toBe(false)
    expect(result.message).toMatch(/ChatGPT subscriptions only, never an API key/)
  })

  it('reports a Codex that cannot be asked', () => {
    expect(codexSignIn('/h', status(null, 'spawn codex ENOENT')).message).toMatch(
      /could not be asked.*ENOENT/,
    )
  })

  it('reads a real, empty home as not signed in', () => {
    const result = codexSignIn('/nonexistent/ct-codex-home-test')
    expect(result.signedIn).toBe(false)
  })
})
