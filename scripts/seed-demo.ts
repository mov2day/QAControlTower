/**
 * Builds the "storefront-web" demo repository used by docs/demo.md: a small cart module, a
 * requirement, four skills (one deliberately outside the profile) and a test runner that accepts
 * the single approved command.
 *
 *   pnpm demo:seed            # creates ~/ct-demo/storefront-web
 *   CT_DEMO_DIR=/some/dir pnpm demo:seed
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const root = process.env.CT_DEMO_DIR ?? join(homedir(), 'ct-demo')
const repo = join(root, 'storefront-web')

const files: Record<string, string> = {
  'package.json': JSON.stringify(
    {
      name: 'storefront-web',
      version: '1.0.0',
      type: 'module',
      scripts: { 'test:e2e': 'node scripts/run-e2e.mjs' },
    },
    null,
    2,
  ),
  'scripts/run-e2e.mjs': `import { readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

// Usage: npm run test:e2e -- <name-filter>. Runs the generated tests whose file name contains the filter.
const filter = process.argv[2] ?? ''
const files = readdirSync('tests/generated').filter((name) => name.endsWith('.test.js') && name.includes(filter))
if (files.length === 0) {
  console.error('No generated test matches "' + filter + '".')
  process.exit(1)
}
const result = spawnSync(process.execPath, ['--test', ...files.map((name) => 'tests/generated/' + name)], { stdio: 'inherit' })
process.exit(result.status ?? 1)
`,
  'src/cart/cart.js': `export function addItem(cart, item) {
  return { ...cart, items: [...cart.items, item] }
}

export function removeItem(cart, sku) {
  const index = cart.items.findIndex((item) => item.sku === sku)
  if (index === -1) return cart
  return { ...cart, items: cart.items.filter((_, i) => i !== index) }
}

export function total(cart) {
  return cart.items.reduce((sum, item) => sum + item.price, 0)
}
`,
  'src/cart/pricing.js': `// Pricing rules. Changes here are checkout-sensitive and need human review.
export const TAX_RATE = 0.2
export const withTax = (amount) => Math.round(amount * (1 + TAX_RATE) * 100) / 100
`,
  'docs/requirements/cart-remove-item.md': `# Remove an item from the cart

As a signed-in customer I can remove one item from my cart and the order total updates correctly.

- Add two known products, remove one.
- The remaining line item is the product that was not removed.
- The total equals the price of the remaining product.
`,
  'tests/generated/.gitkeep': '',
  '.opencode/skills/playwright-generation/SKILL.md': skill(
    'playwright-generation',
    'How to structure generated browser tests.',
  ),
  '.opencode/skills/checkout-domain/SKILL.md': skill('checkout-domain', 'Cart and checkout business rules.'),
  '.opencode/skills/test-evidence/SKILL.md': skill(
    'test-evidence',
    'What evidence a test run must leave behind.',
  ),
  '.opencode/skills/release-management/SKILL.md': skill(
    'release-management',
    'Cutting releases and pushing tags. NOT part of the test-generation profile.',
  ),
}

function skill(name: string, description: string) {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n${description}\n`
}

rmSync(repo, { recursive: true, force: true })
for (const [path, content] of Object.entries(files)) {
  mkdirSync(dirname(join(repo, path)), { recursive: true })
  writeFileSync(join(repo, path), `${content}\n`.replace(/\n\n$/, '\n'))
}
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' })
git('init', '-q')
git('config', 'user.email', 'demo@example.test')
git('config', 'user.name', 'Demo')
git('add', '-A')
git('commit', '-qm', 'storefront-web baseline')

console.log(`Demo repository ready: ${repo}`)
console.log('')
console.log('Next:')
console.log(`  CT_REPOSITORY_ROOTS=${root} pnpm dev`)
console.log('  Open the UI, sign in with the admin token the Tower prints, and follow docs/demo.md.')
