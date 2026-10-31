import { sha256 } from '../../hash.js'
import { renderCodexConfig, type CodexSetting } from './compile.js'
import { editToml, getPath, parseToml, renderKey, renderValue, TomlError, type TomlValue } from './toml.js'

/**
 * Writes the Tower's keys into `.codex/config.toml` and its section into `AGENTS.md`, files people also edit.
 * Everything the Tower owns is recorded in a manifest, so a later deploy restores exactly that, drops what is no
 * longer wanted, and leaves the person's own keys, comments and text alone.
 */

export interface CodexManifest {
  schema: 1
  /** Each Tower key in `config.toml`, with a hash of the value written. */
  settings: Array<{ path: string[]; hash: string }>
  /** Files the Tower wrote, relative to the repository: agents, skills. */
  files: string[]
}

export class InvalidCodexFileError extends Error {}

export const AGENTS_BEGIN =
  '<!-- control-tower:begin (written by the Control Tower; republishing replaces this section) -->'
export const AGENTS_END = '<!-- control-tower:end -->'

const pathKey = (path: string[]) => JSON.stringify(path)
export const valueHash = (value: TomlValue | undefined) => sha256(JSON.stringify(value ?? null))
const show = (path: string[], value: TomlValue) => `${renderKey(path)} = ${renderValue(value)}`

export function mergeCodexConfig(
  existing: string | null,
  settings: CodexSetting[],
  previous: CodexManifest | null,
): { text: string; settings: CodexManifest['settings']; changes: string[] } {
  const manifest = settings.map((setting) => ({ path: setting.path, hash: valueHash(setting.value) }))
  if (existing === null || existing.trim() === '') {
    return { text: renderCodexConfig(settings), settings: manifest, changes: [] }
  }
  let data
  try {
    data = parseToml(existing).data
  } catch (error) {
    throw new InvalidCodexFileError(
      `.codex/config.toml could not be read (${(error as Error).message}), so it was left as it is.`,
    )
  }
  const before = new Map((previous?.settings ?? []).map((entry) => [pathKey(entry.path), entry.hash]))
  const wanted = new Set(settings.map((setting) => pathKey(setting.path)))
  const changes: string[] = []
  const set: CodexSetting[] = []
  for (const setting of settings) {
    const current = getPath(data, setting.path)
    if (current !== undefined && valueHash(current) === valueHash(setting.value)) continue
    set.push(setting)
    if (current === undefined) continue
    const owned = before.get(pathKey(setting.path))
    if (owned !== undefined && owned !== valueHash(current)) {
      changes.push(
        `${show(setting.path, current)} was edited in .codex/config.toml; the Tower restored ${show(setting.path, setting.value)}.`,
      )
    } else if (owned === undefined) {
      changes.push(
        `The person's ${show(setting.path, current)} in .codex/config.toml was replaced by ${show(setting.path, setting.value)}.`,
      )
    }
  }
  const remove = (previous?.settings ?? [])
    .filter((entry) => !wanted.has(pathKey(entry.path)) && getPath(data, entry.path) !== undefined)
    .map((entry) => entry.path)
  for (const path of remove) changes.push(`${renderKey(path)} is no longer set by the Tower and was removed.`)
  try {
    return { text: editToml(existing, { set, remove }), settings: manifest, changes }
  } catch (error) {
    if (error instanceof TomlError) {
      throw new InvalidCodexFileError(`.codex/config.toml could not be merged: ${error.message}`)
    }
    throw error
  }
}

/** Replaces the Tower's section of `AGENTS.md`, or appends it; the person's text around it is untouched. */
export function mergeAgentsMd(existing: string | null, section: string): string {
  const block = `${AGENTS_BEGIN}\n${section.trimEnd()}\n${AGENTS_END}\n`
  if (existing === null || existing.trim() === '') return block
  const begin = existing.indexOf(AGENTS_BEGIN)
  const end = existing.indexOf(AGENTS_END)
  if (begin < 0 && end < 0) return `${existing.replace(/\n*$/, '')}\n\n${block}`
  if (begin < 0 || end < begin || existing.indexOf(AGENTS_BEGIN, begin + 1) >= 0) {
    throw new InvalidCodexFileError(
      'AGENTS.md has a damaged Control Tower section (its markers are missing or repeated), so it was left as it is.',
    )
  }
  const after = existing.slice(end + AGENTS_END.length).replace(/^\n/, '')
  return `${existing.slice(0, begin)}${block}${after}`
}
