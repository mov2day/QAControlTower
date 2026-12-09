export interface UploadedFile {
  name: string
  artifactId: string
}

const basename = (path: string) => path.split(/[\\/]/).pop() ?? path

/**
 * Finds every file path a report mentions and matches it, by file name, to something already
 * uploaded. Paths with no upload are returned too, so the person sees what is still missing.
 */
export function buildManifest(report: unknown, uploads: UploadedFile[]) {
  const paths = new Set<string>()
  const walk = (value: unknown, depth: number) => {
    if (depth > 12 || value === null || typeof value !== 'object') return
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 20_000)) walk(item, depth + 1)
      return
    }
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (key === 'path' && typeof item === 'string' && item.length < 1000) paths.add(item)
      else walk(item, depth + 1)
    }
  }
  walk(report, 0)

  const byName = new Map(uploads.map((upload) => [upload.name, upload]))
  const manifest: { path: string; artifactId: string }[] = []
  const unmatched: string[] = []
  for (const path of paths) {
    const hit = byName.get(basename(path))
    if (hit) manifest.push({ path, artifactId: hit.artifactId })
    else unmatched.push(path)
  }
  return { manifest, unmatched }
}

export const formatBytes = (size: number) =>
  size < 1024
    ? `${size} B`
    : size < 1024 * 1024
      ? `${(size / 1024).toFixed(1)} KB`
      : `${(size / 1024 / 1024).toFixed(1)} MB`
