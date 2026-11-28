// @vitest-environment node
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { codexConfigToml } from './driver-profile.js'
import { findCodexMarketplace } from './plugin-sync.js'
import { parseToml } from './toml.js'

const marketplace = async (root: string, name: string) => {
  await mkdir(join(root, '.agents', 'plugins'), { recursive: true })
  await writeFile(join(root, '.agents', 'plugins', 'marketplace.json'), JSON.stringify({ name, plugins: [] }))
}

describe('finding a Codex marketplace', () => {
  it('uses the folder the config names, then the ones the Codex app keeps', async () => {
    const home = await mkdtemp(join(tmpdir(), 'ct-cxh-'))
    const local = await mkdtemp(join(tmpdir(), 'ct-mk-'))
    await writeFile(join(home, 'config.toml'), `[marketplaces.mine]\nsource_type = "local"\nsource = "${local}"\n`)
    await marketplace(join(home, '.tmp', 'plugins'), 'openai-curated')
    await marketplace(join(home, '.tmp', 'bundled-marketplaces', 'b'), 'openai-bundled')
    expect(await findCodexMarketplace(home, 'mine')).toBe(local)
    expect(await findCodexMarketplace(home, 'openai-curated')).toBe(join(home, '.tmp', 'plugins'))
    expect(await findCodexMarketplace(home, 'openai-bundled')).toBe(join(home, '.tmp', 'bundled-marketplaces', 'b'))
    expect(await findCodexMarketplace(home, 'nope')).toBeNull()
  })
})

describe('the Tower home config with plugins', () => {
  it('enables only the given plugins and names each marketplace once', () => {
    const text = codexConfigToml([], [
      { id: 'a@mk', marketplace: 'mk', source: '/m' },
      { id: 'b@mk', marketplace: 'mk', source: '/m' },
    ])
    const { data } = parseToml(text)
    expect(data.marketplaces).toEqual({ mk: { source_type: 'local', source: '/m' } })
    expect(data.plugins).toEqual({ 'a@mk': { enabled: true }, 'b@mk': { enabled: true } })
    expect(parseToml(codexConfigToml([])).data.plugins).toBeUndefined()
  })
})
