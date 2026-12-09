/** Helpers for journald lines: syslog priority names and trace id extraction. */

export const PRIORITY_NAMES = [
  "emerg",
  "alert",
  "crit",
  "err",
  "warning",
  "notice",
  "info",
  "debug",
] as const
export type Priority = (typeof PRIORITY_NAMES)[number]

const ALIASES: Record<string, Priority> = {
  emergency: "emerg",
  critical: "crit",
  error: "err",
  warn: "warning",
}

/** journald sends PRIORITY as "0".."7"; the API may also send a name. */
export function priorityOf(value: number | string | undefined): Priority {
  if (value === undefined || value === "") return "info"
  const number = typeof value === "number" ? value : Number(value)
  if (Number.isInteger(number) && number >= 0 && number <= 7)
    return PRIORITY_NAMES[number] ?? "info"
  const name = String(value).toLowerCase()
  return PRIORITY_NAMES.find((item) => item === name) ?? ALIASES[name] ?? "info"
}

// OpenTelemetry trace ids are 32 hex characters. Prefer one labelled as a
// trace id ("traceId=…", "trace_id: …", "trace=…"), else any 32-hex token.
const LABELLED = /trace[_-]?id["']?\s*[:=]\s*["']?([0-9a-f]{32})\b/i
const TRACE = /\btrace["']?\s*[:=]\s*["']?([0-9a-f]{32})\b/i
const BARE = /\b([0-9a-f]{32})\b/i

export function extractTraceId(message: string): string | null {
  const match =
    LABELLED.exec(message) ?? TRACE.exec(message) ?? BARE.exec(message)
  return match?.[1]?.toLowerCase() ?? null
}

/** The journal units the Logs page can stream, in menu order. */
export const LOG_UNITS = [
  "ponder-chat",
  "ponder-ops",
  "caddy",
  "postgresql",
] as const
export type LogUnit = (typeof LOG_UNITS)[number]

export function isLogUnit(value: string | null | undefined): value is LogUnit {
  return LOG_UNITS.some((unit) => unit === value)
}

/** The in-app URL of one unit's logs. */
export function logsHref(unit: LogUnit): string {
  return `/logs?unit=${encodeURIComponent(unit)}`
}
