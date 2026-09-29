import { describe, expect, it } from 'vitest'
import { PolicySigner } from './policy.js'
import { seededState } from './seed.js'

describe('PolicySigner', () => {
  it('verifies a fresh signed policy bundle', () => {
    const signer = new PolicySigner()
    const profile = seededState().profile
    expect(signer.verify(signer.publish(profile), profile)).toBe(true)
  })

  it('rejects a bundle when authority changes after signing', () => {
    const signer = new PolicySigner()
    const profile = seededState().profile
    const bundle = signer.publish(profile)
    profile.editPaths = ['src/**']
    expect(signer.verify(bundle, profile)).toBe(false)
  })
})
