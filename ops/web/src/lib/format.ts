/** Formatting helpers for the console: sizes, ages, durations. */

const UNITS = ["B", "KB", "MB", "GB", "TB"] as const

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return "—"
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024
    unit += 1
  }
  const digits = value >= 100 || unit === 0 ? 0 : 1
  return `${value.toFixed(digits)} ${UNITS[unit]}`
}

export function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—"
  return `${value.toFixed(value >= 10 ? 0 : 1)}%`
}

/** "3d 4h", "12m 5s": the largest two units. */
export function formatDuration(totalSeconds: number | null | undefined): string {
  if (totalSeconds === null || totalSeconds === undefined || !Number.isFinite(totalSeconds)) return "—"
  const s = Math.max(0, Math.floor(totalSeconds))
  const days = Math.floor(s / 86_400)
  const hours = Math.floor((s % 86_400) / 3_600)
  const minutes = Math.floor((s % 3_600) / 60)
  const seconds = s % 60
  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${minutes}m`
  if (minutes > 0) return `${minutes}m ${seconds}s`
  return `${seconds}s`
}

export function parseTime(value: string | null | undefined): number | null {
  if (!value) return null
  const time = Date.parse(value)
  return Number.isNaN(time) ? null : time
}

/** "5m ago", "in 2h", or "—". */
export function formatAge(value: string | null | undefined, now = Date.now()): string {
  const time = parseTime(value)
  if (time === null) return "—"
  const diff = Math.round((now - time) / 1000)
  if (Math.abs(diff) < 10) return "just now"
  return diff >= 0 ? `${formatDuration(diff)} ago` : `in ${formatDuration(-diff)}`
}

export function ageSeconds(value: string | null | undefined, now = Date.now()): number | null {
  const time = parseTime(value)
  return time === null ? null : Math.max(0, (now - time) / 1000)
}

const dateTime = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
})

export function formatDateTime(value: string | null | undefined): string {
  const time = parseTime(value)
  return time === null ? "—" : dateTime.format(time)
}

const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })

export function formatClock(value: string | null | undefined): string {
  const time = parseTime(value)
  return time === null ? (value ?? "") : clock.format(time)
}

/** Elapsed time between two stamps, or until now when `end` is missing. */
export function formatElapsed(start: string | null | undefined, end?: string | null, now = Date.now()): string {
  const from = parseTime(start)
  if (from === null) return ""
  const to = parseTime(end) ?? now
  return formatDuration((to - from) / 1000)
}

export function shortHash(hash: string | null | undefined, size = 12): string {
  if (!hash) return "—"
  return hash.length > size ? `${hash.slice(0, size)}…` : hash
}

export function formatNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—"
  return new Intl.NumberFormat().format(value)
}

/**
 * "3 active replies". Ponder Chat reports null when it could not count its runs (its
 * database did not answer): that is unknown, not 0.
 */
export function activeRepliesLabel(count: number | null | undefined): string {
  if (count === null || count === undefined) return "Active replies unknown"
  return `${count} active ${count === 1 ? "reply" : "replies"}`
}
