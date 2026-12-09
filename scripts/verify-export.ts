import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { verifyBundleV2, type EvidenceBundleV2 } from '../server/export-v2.js'

/**
 * Checks an evidence export on its own, without the Tower.
 *   tsx scripts/verify-export.ts bundle.json [artifacts-folder] [trusted-head-seq:trusted-head-hash]
 * The artifacts folder is the Tower’s data/artifacts (files are named by SHA-256).
 */
const [file, folder, trusted] = process.argv.slice(2)
if (!file) {
  console.error('Usage: tsx scripts/verify-export.ts bundle.json [artifacts-folder] [seq:hash]')
  process.exit(2)
}
const bundle = JSON.parse(await readFile(file, 'utf8')) as EvidenceBundleV2
const [seq, hash] = (trusted ?? '').split(':')
const result = await verifyBundleV2(bundle, {
  trustedHead: seq && hash ? { seq: Number(seq), hash } : null,
  artifactHash: folder
    ? async (artifact) => {
        try {
          const bytes = await readFile(
            join(folder, artifact.sha256.slice(0, 2), artifact.sha256.slice(2, 4), artifact.sha256),
          )
          return createHash('sha256').update(bytes).digest('hex')
        } catch {
          return null
        }
      }
    : undefined,
})
console.log(`File digest:         ${result.digest.ok ? 'matches' : 'DOES NOT MATCH — the file was altered'}`)
console.log(
  `Audit chain:         ${result.chain.ok ? 'valid' : `PROBLEMS: ${result.chain.problems.join('; ')}`}${result.chain.matchesTrustedHead === null ? '' : result.chain.matchesTrustedHead ? ' (continues from your trusted head)' : ''}`,
)
console.log(
  `Artifacts:           ${folder ? (result.artifacts.ok ? `${result.artifacts.checked} checked, all match` : `MISMATCH ${result.artifacts.mismatched.join(', ')} MISSING ${result.artifacts.missing.join(', ')}`) : 'bytes not supplied; hashes not re-checked'}`,
)
console.log(
  `Coverage:            ${result.coverage.complete ? 'complete as far as can be told' : 'INCOMPLETE'}`,
)
for (const reason of result.coverage.reasons) console.log(`  - ${reason}`)
process.exit(result.digest.ok && result.chain.ok && result.artifacts.ok ? 0 : 1)
