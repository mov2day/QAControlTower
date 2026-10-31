import { describe, expect, it } from 'vitest'
import { managedSettingsFor } from './managed-settings.js'

describe('managedSettingsFor', () => {
  it('denies the hard floor and the Tower’s own files, forbids bypass mode and keeps hooks on', () => {
    const { settings, paths } = managedSettingsFor(null)
    expect(settings.permissions.deny).toEqual(expect.arrayContaining(['Read(**/.env)', 'Bash(git push:*)']))
    expect(settings.permissions.deny).toContain('Read(./.claude/control-tower/secret.json)')
    expect(settings.permissions.deny).toContain('Edit(./.claude/control-tower/**)')
    expect(settings.permissions.disableBypassPermissionsMode).toBe('disable')
    expect(settings.disableAllHooks).toBe(false)
    expect(paths.darwin).toBe('/Library/Application Support/ClaudeCode/managed-settings.json')
  })

  it('adds the organisation’s denies once each, and says what it cannot express', () => {
    const { settings, notes } = managedSettingsFor({
      denyRead: ['secrets/**', 'secrets/**'],
      denyEdit: ['infra/**'],
      denyCommands: ['terraform apply*'],
      allowedHosts: ['example.com'],
    })
    expect(settings.permissions.deny.filter((rule) => rule === 'Read(./secrets/**)')).toHaveLength(1)
    expect(settings.permissions.deny).toEqual(
      expect.arrayContaining(['Edit(./infra/**)', 'Bash(terraform apply:*)']),
    )
    expect(notes.join(' ')).toMatch(/allowed hosts are not expressed/)
  })
})
