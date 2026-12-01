/** "12 min ago", "2 h ago", "3 days ago": short, for lists where the exact time is in the tooltip. */
export function relativeTime(iso: string, now = Date.now()): string {
  const ms = now - Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  const minutes = Math.round(Math.max(0, ms) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  const days = Math.round(hours / 24)
  return days === 1 ? 'yesterday' : `${days} days ago`
}

/** The same span without "ago", for a wait: "2 h", "48 min". */
export function elapsed(iso: string, now = Date.now()): string {
  return relativeTime(iso, now).replace(/ ago$/, '').replace('just now', '<1 min')
}
