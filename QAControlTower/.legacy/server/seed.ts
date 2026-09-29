import type { State } from '../src/types.js'

export const seededState = (): State => ({
  repository: { name: 'storefront-web', risk: 'High · checkout', environment: 'isolated staging', policy: 'storefront-test-governance@6.4' },
  profile: {
    id: 'playwright-test-generator', name: 'Playwright test generator', version: '3.2.0', status: 'active', owner: 'quality-platform',
    systemInstruction: 'test-generator-instructions@1.8.0', skills: ['playwright-generation@2.4.0', 'checkout-domain@1.3.0', 'test-evidence@1.1.0'],
    editPaths: ['tests/generated/**'], command: 'npm run test:e2e -- cart-remove-item', network: ['https://staging.example.test'], maxMinutes: 10, maxRepairs: 2, maxDepth: 1,
  },
  policy: { version: '6.4', issuedAt: '', expiresAt: '', hash: '', signature: '', publicKey: '', failoverMode: 'fail-closed' },
  runs: [], audit: [],
})
