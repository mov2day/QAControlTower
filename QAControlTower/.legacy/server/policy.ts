import { createHash, generateKeyPairSync, sign, verify } from 'node:crypto'
import type { PolicyBundle, Profile } from '../src/types.js'

export class PolicySigner {
  private readonly keys = generateKeyPairSync('ed25519')

  publish(profile: Profile, version = '6.4'): PolicyBundle {
    const issuedAt = new Date().toISOString()
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString()
    const payload = JSON.stringify({ version, issuedAt, expiresAt, profile, failoverMode: 'fail-closed' })
    const hash = createHash('sha256').update(payload).digest('hex')
    const signature = sign(null, Buffer.from(payload), this.keys.privateKey).toString('base64')
    return { version, issuedAt, expiresAt, hash, signature, publicKey: this.keys.publicKey.export({ type: 'spki', format: 'pem' }).toString(), failoverMode: 'fail-closed' }
  }

  verify(bundle: PolicyBundle, profile: Profile): boolean {
    const payload = JSON.stringify({ version: bundle.version, issuedAt: bundle.issuedAt, expiresAt: bundle.expiresAt, profile, failoverMode: bundle.failoverMode })
    return new Date(bundle.expiresAt) > new Date() && createHash('sha256').update(payload).digest('hex') === bundle.hash && verify(null, Buffer.from(payload), this.keys.publicKey, Buffer.from(bundle.signature, 'base64'))
  }
}
