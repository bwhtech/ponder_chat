/**
 * Formatting helpers for the console: sizes, ages, durations, labels. Every
 * date, time and number a component shows comes from here, so the console
 * reads the same everywhere ("3m ago", "21d 7h", "5 Nov").
 */

const UNITS = ["B", "KB", "MB", "GB", "TB"] as const

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes))
    return "—"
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
  if (value === null || value === undefined || !Number.isFinite(value))
    return "—"
  return `${value.toFixed(value >= 10 || value === 0 ? 0 : 1)}%`
}

/**
 * A calm, compact duration: "18s", "5m", "1h", "6h 30m", "21d 7h". A zero
 * second unit is dropped ("1h", never "1h 0m"), and minutes never carry
 * seconds unless `precise` is set (a live step timer).
 */
export function formatDuration(
  totalSeconds: number | null | undefined,
  precise = false
): string {
  if (
    totalSeconds === null ||
    totalSeconds === undefined ||
    !Number.isFinite(totalSeconds)
  )
    return "—"
  const s = Math.max(0, Math.floor(totalSeconds))
  const days = Math.floor(s / 86_400)
  const hours = Math.floor((s % 86_400) / 3_600)
  const minutes = Math.floor((s % 3_600) / 60)
  const seconds = s % 60
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`
  if (minutes > 0)
    return precise && seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`
  return `${seconds}s`
}

export function parseTime(value: string | null | undefined): number | null {
  if (!value) return null
  const time = Date.parse(value)
  return Number.isNaN(time) ? null : time
}

const shortDate = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
})
const shortDateYear = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
})

/** "5 Nov", or "5 Nov 2025" outside the current year. */
export function formatShortDate(
  value: string | number | null | undefined,
  now = Date.now()
): string {
  const time = typeof value === "number" ? value : parseTime(value)
  if (time === null) return "—"
  return new Date(time).getFullYear() === new Date(now).getFullYear()
    ? shortDate.format(time)
    : shortDateYear.format(time)
}

/**
 * A relative time with calm granularity: "Just now", "3m ago", "16h ago",
 * "2d ago", then "5 Nov" after two weeks. Never ticking seconds.
 */
export function formatAge(
  value: string | null | undefined,
  now = Date.now()
): string {
  const time = parseTime(value)
  if (time === null) return "—"
  const diff = Math.round((now - time) / 1000)
  const future = diff < 0
  const span = Math.abs(diff)
  if (span < 60) return future ? "In a moment" : "Just now"
  let label: string
  if (span < 3_600) label = `${Math.floor(span / 60)}m`
  else if (span < 86_400) label = `${Math.floor(span / 3_600)}h`
  else if (span <= 14 * 86_400) label = `${Math.floor(span / 86_400)}d`
  else return formatShortDate(time, now)
  return future ? `in ${label}` : `${label} ago`
}

/** formatAge for use mid-sentence: "just now", "3m ago". */
export function formatAgeLower(
  value: string | null | undefined,
  now = Date.now()
): string {
  const age = formatAge(value, now)
  return age === "Just now"
    ? "just now"
    : age === "In a moment"
      ? "in a moment"
      : age
}

export function ageSeconds(
  value: string | null | undefined,
  now = Date.now()
): number | null {
  const time = parseTime(value)
  return time === null ? null : Math.max(0, (now - time) / 1000)
}

const dateTime = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
})

/** "5 Nov 2026, 14:30": for tooltips behind relative times. */
export function formatDateTime(value: string | null | undefined): string {
  const time = parseTime(value)
  return time === null ? "—" : dateTime.format(time)
}

const dayTime = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
})

/** "6 Dec, 14:25": a compact absolute stamp for lists. */
export function formatDayTime(
  value: string | number | null | undefined
): string {
  const time = typeof value === "number" ? value : parseTime(value)
  return time === null ? "—" : dayTime.format(time)
}

/**
 * Reads the UTC stamp at the start of a release directory or dump name:
 * "20261206-143000-0.4.0" or "ponder_chat-20261206-142500-pre-update.dump".
 */
export function stampOf(name: string): number | null {
  const match = /(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(name)
  if (!match) return null
  const [, year, month, day, hour, minute, second] = match.map(Number)
  if (
    year === undefined ||
    month === undefined ||
    day === undefined ||
    hour === undefined ||
    minute === undefined ||
    second === undefined
  )
    return null
  const time = Date.UTC(year, month - 1, day, hour, minute, second)
  return Number.isNaN(time) ? null : time
}

/** The trigger in a dump name ("…-142500-pre-update.dump" -> "pre-update"), if any. */
export function dumpTrigger(filename: string): string | null {
  const match = /\d{8}-\d{6}-([a-z][a-z_-]*?)\.dump/i.exec(filename)
  return match?.[1] ?? null
}

/** A release tag as a version: "v0.4.0" -> "0.4.0", "ops/v0.1.1" -> "0.1.1". Other text is returned unchanged. */
export function bareVersion(tag: string | null | undefined): string {
  return (tag ?? "")
    .trim()
    .replace(/^ops\//i, "")
    .replace(/^v(?=\d)/i, "")
}

/** True when two tags name the same release, with or without a leading "v". */
export function sameVersion(
  a: string | null | undefined,
  b: string | null | undefined
): boolean {
  const left = bareVersion(a)
  return left !== "" && left === bareVersion(b)
}

/** Keeps the start and the end of a long name: "ponder_chat-2026…update.dump". */
export function middleTruncate(value: string, max = 32): string {
  if (value.length <= max) return value
  const keep = max - 1
  const head = Math.ceil(keep / 2)
  return `${value.slice(0, head)}…${value.slice(value.length - (keep - head))}`
}

const clock = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
})

export function formatClock(value: string | null | undefined): string {
  const time = parseTime(value)
  return time === null ? (value ?? "") : clock.format(time)
}

/** Elapsed time between two stamps, or until now when `end` is missing. */
export function formatElapsed(
  start: string | null | undefined,
  end?: string | null,
  now = Date.now(),
  precise = false
): string {
  const from = parseTime(start)
  if (from === null) return "—"
  const to = parseTime(end) ?? now
  return formatDuration((to - from) / 1000, precise)
}

export function shortHash(hash: string | null | undefined, size = 12): string {
  if (!hash) return "—"
  return hash.length > size ? `${hash.slice(0, size)}…` : hash
}

const numbers = new Intl.NumberFormat("en-US")

export function formatNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value))
    return "—"
  return numbers.format(value)
}

/** "1 thread", "418 threads". */
export function plural(
  count: number,
  singular: string,
  pluralForm = `${singular}s`
): string {
  return `${formatNumber(count)} ${count === 1 ? singular : pluralForm}`
}

/** "sunday" -> "Sunday". */
export function capitalize(value: string | null | undefined): string {
  if (!value) return ""
  return value.charAt(0).toUpperCase() + value.slice(1).toLowerCase()
}

/** "sunday" -> "Sundays": a weekly schedule. */
export function weekdayPlural(value: string | null | undefined): string {
  const day = capitalize(value)
  return day ? `${day}s` : "—"
}

/** "Every 1 hour", "Every 5 minutes", "Every 30 seconds". */
export function formatEvery(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return "—"
  if (totalSeconds % 3_600 === 0)
    return `Every ${plural(totalSeconds / 3_600, "hour")}`
  if (totalSeconds % 60 === 0)
    return `Every ${plural(totalSeconds / 60, "minute")}`
  return `Every ${plural(Math.round(totalSeconds), "second")}`
}

/** "$10/day", "$2.50/day". */
export function formatDollars(value: number): string {
  if (!Number.isFinite(value)) return "—"
  return Number.isInteger(value) ? `$${value}` : `$${value.toFixed(2)}`
}

/** The last path segment: "/srv/backups/a.dump" -> "a.dump". */
export function baseName(path: string | null | undefined): string {
  if (!path) return ""
  return path.split("/").filter(Boolean).pop() ?? path
}

/** "pre-update" / "pre_update" -> "Pre-update"; "scheduled" -> "Scheduled". */
export function triggerLabel(trigger: string | null | undefined): string {
  if (!trigger) return "—"
  return capitalize(trigger.replace(/_/g, "-"))
}

/** Human names for the sentinel's check keys (ops/internal/sentinel/checks.go). */
const CHECK_LABELS: Record<string, string> = {
  health: "Ponder Chat health",
  public: "Public site",
  disk: "Disk space",
  memory: "Memory",
  backup: "Backup freshness",
  "backup-run": "Backup run",
  "restore-test": "Restore test",
  "failed-replies": "Failed replies",
  "stuck-replies": "Stuck replies",
  "degraded-replies": "Degraded replies",
  "queue-errors": "Job queue errors",
  spend: "Daily spend",
  "github-token": "GitHub token",
  "daily-summary": "Daily summary",
  test: "Test alert",
}

/**
 * A sentinel message as calm prose: shell hints ("sudo journalctl …") are
 * dropped (the UI links to Logs instead) and terse causes become a sentence.
 */
export function cleanCheckMessage(message: string): string {
  let text = message
    .replace(/\s*(?:Run:?\s*)?sudo\s+(?:journalctl|systemctl)\b.*$/i, "")
    .trim()
  text = text.replace(
    /\bdoes not answer:\s*Caddy, DNS or the certificate\.?$/i,
    "did not answer. Check Caddy, DNS, and the TLS certificate."
  )
  text = text.replace(/\bdoes not answer\b/i, "did not answer")
  if (text && !/[.!?]$/.test(text)) text += "."
  return text
}

/** The journal unit a check points at: its "journalctl -u <unit>" hint, else its key ("service-caddy" -> "caddy"). */
export function checkUnit(key: string, message = ""): string | null {
  const hinted = /journalctl\s+-u\s+([\w@.-]+)/.exec(message)?.[1]
  if (hinted) return hinted
  if (key.startsWith("service-")) return key.slice("service-".length)
  if (key === "health") return "ponder-chat"
  if (key === "public") return "caddy"
  return null
}

export function checkLabel(key: string): string {
  if (key.startsWith("service-"))
    return `${key.slice("service-".length)} service`
  return CHECK_LABELS[key] ?? capitalize(key.replace(/[-_]/g, " "))
}

/** Human names for the auth modes in config.toml. */
export function authModeLabel(mode: string): string {
  switch (mode) {
    case "token":
      return "Password and API tokens"
    case "cloudflare_access":
      return "Cloudflare Access"
    case "tailscale":
      return "Tailscale"
    default:
      return capitalize(mode.replace(/_/g, " ")) || "—"
  }
}
