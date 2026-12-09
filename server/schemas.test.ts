import { describe, expect, it } from 'vitest'
import { bindingPatch } from './schemas.js'

describe('bindingPatch default model', () => {
  it('takes provider/model for OpenCode and a plain model id for Claude Code and Codex', () => {
    for (const id of ['openai/gpt-6-luna', 'claude-haiku-5-5', 'gpt-6-luna', null]) {
      expect(bindingPatch.safeParse({ defaultModel: id }).success, String(id)).toBe(true)
    }
  })

  it('refuses ids with spaces or a leading slash', () => {
    for (const id of ['claude haiku', '/gpt-6-luna', '']) {
      expect(bindingPatch.safeParse({ defaultModel: id }).success, id).toBe(false)
    }
  })
})
