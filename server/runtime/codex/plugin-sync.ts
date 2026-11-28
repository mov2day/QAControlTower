import { mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { towerCodexHome } from './driver-home.js'
import { readJsonFile } from '../../plugin-contents.js'
import { queryCodex, type CodexQueryOptions } from './readback.js'
import { parseToml } from './toml.js'

/** A plugin ready to be enabled in the Tower's Codex home: where its marketplace is, and its own marketplace file. */
export interface TowerPlugin {
  id: string
  marketplace: string
  /** The marketplace folder as Codex was told about it. */
  source: string
}

async function marketplaceName(root: string): Promise<string | null> {
  const file = await readJsonFile(join(root, '.agents', 'plugins', 'marketplace.json'))
  return typeof file.name === 'string' ? file.name : null
}

async function subfolders(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => join(dir, e.name))
  } catch {
    return []
  }
}

/**
 * The folder of a marketplace the person has, by name: the ones their `config.toml` points at, then the ones
 * the Codex app keeps under `.tmp` (the curated and bundled sets). Read-only.
 */
export async function findCodexMarketplace(userHome: string, name: string): Promise<string | null> {
  try {
    const { data } = parseToml(await readFile(join(userHome, 'config.toml'), 'utf8'))
    const table = (data.marketplaces ?? {}) as Record<string, { source_type?: unknown; source?: unknown }>
    const entry = table[name]
    if (entry && entry.source_type === 'local' && typeof entry.source === 'string') return entry.source
  } catch {
    // no readable config
  }
  const candidates = [
    join(userHome, '.tmp', 'plugins'),
    ...(await subfolders(join(userHome, '.tmp', 'marketplaces'))),
    ...(await subfolders(join(userHome, '.tmp', 'bundled-marketplaces'))),
  ]
  for (const root of candidates) if ((await marketplaceName(root)) === name) return root
  return null
}

export interface TowerPluginResult {
  plugins: TowerPlugin[]
  notes: string[]
}

/**
 * Codex reserves the names of its own marketplaces (`openai-curated` and others), which cannot be added from a
 * path. So each plugin is offered to the Tower's home through a small marketplace the Tower owns, `ct-<name>`,
 * under `tower-marketplaces` in that home. It holds a link to the plugin's folder, which Codex copies when it
 * installs. Plugin names, and so skill names (`plugin:skill`), are unchanged.
 */
async function wrapperFor(
  userHome: string,
  codexHome: string,
  name: string,
  marketplace: string,
  source: string,
): Promise<{ root: string; wrapperName: string } | string> {
  const file = await readJsonFile(join(source, '.agents', 'plugins', 'marketplace.json'))
  const listed = Array.isArray(file.plugins) ? file.plugins : []
  const found = listed.find(
    (entry): entry is { name: string; source: { source?: string; path?: string } } =>
      typeof entry === 'object' && entry !== null && (entry as { name?: unknown }).name === name,
  )
  if (!found) return `it is not listed in the "${marketplace}" marketplace`
  if (found.source?.source !== 'local' || typeof found.source.path !== 'string')
    return 'it is not a local plugin, so it cannot be copied from your Codex folder'
  const wrapperName = `ct-${marketplace}`
  const root = join(codexHome, 'tower-marketplaces', marketplace)
  await mkdir(join(root, '.agents', 'plugins'), { recursive: true })
  await mkdir(join(root, 'plugins'), { recursive: true })
  const link = join(root, 'plugins', name)
  await rm(link, { force: true, recursive: true })
  await symlink(resolve(source, found.source.path), link, 'dir')
  const manifest = join(root, '.agents', 'plugins', 'marketplace.json')
  const existing = await readJsonFile(manifest)
  const plugins = (Array.isArray(existing.plugins) ? existing.plugins : []).filter(
    (entry) => (entry as { name?: unknown }).name !== name,
  )
  plugins.push({
    name,
    source: { source: 'local', path: `./plugins/${name}` },
    policy: { installation: 'AVAILABLE', authentication: 'ON_USE' },
  })
  await writeFile(manifest, JSON.stringify({ name: wrapperName, plugins }, null, 2))
  void userHome
  return { root, wrapperName }
}

/**
 * Makes each wanted plugin available in the Tower's own Codex home: installs it there through a Tower-owned
 * marketplace, so Codex keeps its own copy. The person's `~/.codex` is only read to find the plugin. A plugin that
 * cannot be found or whose install Codex refuses is left out, with a note saying why.
 */
export async function installTowerPlugins(input: {
  ids: string[]
  userHome: string
  query: CodexQueryOptions
  cwd: string
}): Promise<TowerPluginResult> {
  const plugins: TowerPlugin[] = []
  const notes: string[] = []
  const codexHome = input.query.codexHome ?? towerCodexHome()
  for (const id of input.ids) {
    const at = id.lastIndexOf('@')
    const [name, marketplace] = at > 0 ? [id.slice(0, at), id.slice(at + 1)] : [id, '']
    const source = marketplace ? await findCodexMarketplace(input.userHome, marketplace) : null
    if (!source && marketplace.includes('remote')) {
      // Delivered from the account catalog: ask Codex to install it into the Tower's home from there.
      await mkdir(codexHome, { recursive: true })
      const [reply] = await queryCodex(
        input.cwd,
        [{ method: 'plugin/install', params: { pluginName: name, remoteMarketplaceName: marketplace } }],
        input.query,
      ).catch((error: Error) => [{ error: { message: error.message } }] as const)
      if (reply?.error) {
        notes.push(`Plugin "${id}" could not be installed into the Tower's Codex home from the account catalog: ${reply.error.message}`)
      } else {
        plugins.push({ id, marketplace, source: '' })
      }
      continue
    }
    if (!source) {
      notes.push(`Plugin "${id}": its marketplace "${marketplace}" was not found in your Codex folder, so it is not loaded.`)
      continue
    }
    await mkdir(codexHome, { recursive: true })
    const wrapper = await wrapperFor(input.userHome, codexHome, name, marketplace, source)
    if (typeof wrapper === 'string') {
      notes.push(`Plugin "${id}" is not loaded: ${wrapper}.`)
      continue
    }
    const [added, installed] = await queryCodex(
      input.cwd,
      [
        { method: 'marketplace/add', params: { source: wrapper.root } },
        {
          method: 'plugin/install',
          params: { pluginName: name, marketplacePath: join(wrapper.root, '.agents', 'plugins', 'marketplace.json') },
        },
      ],
      input.query,
    ).catch((error: Error) => [{ error: { message: error.message } }, undefined] as const)
    const failure = added?.error ?? installed?.error
    if (failure) {
      notes.push(`Plugin "${id}" could not be installed into the Tower's Codex home: ${failure.message}`)
      continue
    }
    plugins.push({ id: `${name}@${wrapper.wrapperName}`, marketplace: wrapper.wrapperName, source: wrapper.root })
  }
  return { plugins, notes }
}
