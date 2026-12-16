import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { cn } from "cn"

import { EmptyState, PageHeader } from "@/components/console/page"
import { Dot, type Tone } from "@/components/console/status"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useConsole } from "@/hooks/use-console"
import { useCopy } from "@/hooks/use-copy"
import {
  asRecord,
  logStreamUrl,
  subscribe,
  type LogLine,
  type Overview,
  type StreamState,
} from "@/lib/api"
import { formatClock, formatDateTime, formatNumber } from "@/lib/format"
import { OPTIONAL_SERVICES, serviceNamed } from "@/lib/health"
import {
  AlertCircleIcon,
  ArrowDownDoubleIcon,
  Copy01Icon,
  Download04Icon,
  InformationCircleIcon,
  PauseIcon,
  PlayIcon,
  ScrollIcon,
  Search01Icon,
} from "@/lib/icons"
import {
  extractTraceId,
  LOG_UNITS,
  priorityOf,
  PRIORITY_NAMES,
  type LogUnit,
  type Priority,
} from "@/lib/logs"
import { useQueryChoice, useQueryParam } from "@/lib/router"

const UNIT_NAME: Record<LogUnit, string> = {
  "ponder-chat": "Ponder Chat",
  "ponder-ops": "ponder-ops (this console)",
  caddy: "Caddy",
  postgresql: "PostgreSQL",
}

/**
 * Severity filters, applied in the browser: the stream always carries every
 * priority, so switching a filter never throws away lines already received.
 * `max` is the highest syslog priority number shown (0 emerg … 7 debug).
 */
const LEVELS = [
  { value: "all", label: "All", title: "All levels, including debug", max: 7 },
  { value: "err", label: "Errors", title: "Errors only", max: 3 },
  { value: "warning", label: "Warnings", title: "Warnings and errors", max: 4 },
  { value: "info", label: "Info", title: "Info and above", max: 6 },
] as const
type Level = (typeof LEVELS)[number]["value"]
const LEVEL_VALUES = LEVELS.map((level) => level.value)

/** Lines kept in memory. Older lines drop off the top. */
const MAX_LINES = 2_000

type Entry = LogLine & { seq: number; level: Priority; traceId: string | null }

const LEVEL_TAG: Record<Priority, { label: string; className: string }> = {
  emerg: { label: "ERR", className: "text-destructive" },
  alert: { label: "ERR", className: "text-destructive" },
  crit: { label: "ERR", className: "text-destructive" },
  err: { label: "ERR", className: "text-destructive" },
  warning: { label: "WRN", className: "text-warning" },
  notice: { label: "INF", className: "text-muted-foreground" },
  info: { label: "INF", className: "text-muted-foreground" },
  debug: { label: "DBG", className: "text-muted-foreground" },
}

type UnitStatus = { tone: Tone; label: string; stopped: boolean }

function unitStatus(overview: Overview | null, unit: LogUnit): UnitStatus {
  if (unit === "ponder-ops")
    return { tone: "success", label: "Running", stopped: false }
  const service = overview ? serviceNamed(overview, unit) : undefined
  if (!service) return { tone: "muted", label: "Unknown", stopped: false }
  if (service.active)
    return { tone: "success", label: "Running", stopped: false }
  if (OPTIONAL_SERVICES.has(unit))
    return { tone: "muted", label: "Off", stopped: true }
  return { tone: "destructive", label: "Stopped", stopped: true }
}

function rank(level: Priority): number {
  return PRIORITY_NAMES.indexOf(level)
}

function exportLog(unit: LogUnit, entries: Entry[]) {
  const text = entries
    .map(
      (entry) =>
        `${entry.timestamp} ${LEVEL_TAG[entry.level].label} ${entry.message}`
    )
    .join("\n")
  const url = URL.createObjectURL(
    new Blob([`${text}\n`], { type: "text/plain" })
  )
  const link = document.createElement("a")
  link.href = url
  link.download = `${unit}-${new Date().toISOString().replace(/[:.]/g, "-")}.log`
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000)
}

export function LogsPage() {
  const { overview } = useConsole()
  const [unit, setUnit] = useQueryChoice<LogUnit>(
    "unit",
    LOG_UNITS,
    "ponder-chat"
  )
  const [level, setLevel] = useQueryChoice<Level>("level", LEVEL_VALUES, "all")
  const [query, setQuery] = useQueryParam("q", "")
  const [paused, setPaused] = useState(false)
  const [follow, setFollow] = useState(true)
  const [entries, setEntries] = useState<Entry[]>([])
  const [buffered, setBuffered] = useState(0)
  const [stream, setStream] = useState<StreamState>("connecting")
  // "Clear" empties the view on purpose: say so, instead of "no entries found".
  const [clearedByUser, setClearedByUser] = useState(false)

  const pausedRef = useRef(paused)
  const buffer = useRef<Entry[]>([])
  const seq = useRef(0)
  const viewport = useRef<HTMLDivElement>(null)

  const status = unitStatus(overview.data, unit)
  const unitItems = useMemo(
    () =>
      LOG_UNITS.map((value) => {
        const itemStatus = unitStatus(overview.data, value)
        return {
          value,
          label: (
            <span className="flex min-w-0 items-center gap-2">
              <Dot tone={itemStatus.tone} />
              <span className="truncate">{value}</span>
              <span className="sr-only">({itemStatus.label})</span>
            </span>
          ),
          status: itemStatus,
        }
      }),
    [overview.data]
  )

  useEffect(() => {
    pausedRef.current = paused
    if (!paused && buffer.current.length > 0) {
      const pending = buffer.current
      buffer.current = []
      setBuffered(0)
      setClearedByUser(false)
      setEntries((current) => [...current, ...pending].slice(-MAX_LINES))
    }
  }, [paused])

  useEffect(() => {
    setEntries([])
    setFollow(true)
    setClearedByUser(false)
    buffer.current = []
    setBuffered(0)
    // Batch lines per animation frame: journalctl can send hundreds at once.
    let pending: Entry[] = []
    let frame = 0
    const flush = () => {
      frame = 0
      const batch = pending
      pending = []
      setClearedByUser(false)
      setEntries((current) => [...current, ...batch].slice(-MAX_LINES))
    }
    const stop = subscribe<LogLine>(logStreamUrl(unit, "all"), {
      events: ["log", "message"],
      decode: (data) => {
        const line = asRecord<LogLine>(data)
        return line && typeof line.message === "string" ? line : null
      },
      onEvent: (line) => {
        seq.current += 1
        const entry: Entry = {
          ...line,
          seq: seq.current,
          level: priorityOf(line.priority),
          traceId: extractTraceId(line.message),
        }
        if (pausedRef.current) {
          buffer.current = [...buffer.current, entry].slice(-MAX_LINES)
          setBuffered(buffer.current.length)
          setClearedByUser(false)
          return
        }
        pending.push(entry)
        if (frame === 0) frame = window.requestAnimationFrame(flush)
      },
      onState: setStream,
    })
    return () => {
      stop()
      if (frame !== 0) window.cancelAnimationFrame(frame)
    }
  }, [unit])

  const maxRank = LEVELS.find((item) => item.value === level)?.max ?? 7
  const visible = useMemo(() => {
    const needle = query.toLowerCase()
    return entries.filter((entry) => {
      if (rank(entry.level) > maxRank) return false
      if (!needle) return true
      return (
        entry.message.toLowerCase().includes(needle) ||
        (entry.traceId ?? "").includes(needle)
      )
    })
  }, [entries, query, maxRank])

  useLayoutEffect(() => {
    const element = viewport.current
    if (follow && element) element.scrollTop = element.scrollHeight
  }, [visible, follow])

  const jumpToLatest = () => {
    const element = viewport.current
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    if (element)
      element.scrollTo({
        top: element.scrollHeight,
        behavior: reduce ? "auto" : "smooth",
      })
    setFollow(true)
  }

  const resetFilters = () => {
    setQuery(null)
    setLevel("all")
  }

  const streamState: { label: string; tone: Tone; pulse: boolean } = paused
    ? { label: "Paused", tone: "muted", pulse: false }
    : stream === "open"
      ? { label: "Live", tone: "success", pulse: true }
      : stream === "connecting"
        ? { label: "Connecting", tone: "muted", pulse: false }
        : { label: "Reconnecting", tone: "warning", pulse: false }

  const populated = visible.length > 0
  const capped = entries.length >= MAX_LINES

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5">
      <PageHeader
        title="Logs"
        description={
          <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="inline-flex items-center gap-1.5">
              <Dot tone={status.tone} />
              {UNIT_NAME[unit]} · {status.label}
            </span>
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    className="touch-target inline-flex items-center rounded-sm text-muted-foreground/80 transition-colors duration-150 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none"
                    aria-label={`Source: journalctl -u ${unit} -f`}
                  />
                }
              >
                <HugeiconsIcon
                  icon={InformationCircleIcon}
                  strokeWidth={2}
                  className="size-3.5"
                />
              </TooltipTrigger>
              <TooltipContent>
                <span className="font-mono">journalctl -u {unit} -f</span>
              </TooltipContent>
            </Tooltip>
          </span>
        }
        actions={
          <span
            className="inline-flex min-h-7 items-center gap-1.5 text-[13px] text-muted-foreground"
            role="status"
          >
            {stream === "connecting" && !paused ? (
              <Spinner className="size-3" />
            ) : (
              <Dot tone={streamState.tone} pulse={streamState.pulse} />
            )}
            {streamState.label}
          </span>
        }
      />

      <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <Select
            items={unitItems}
            value={unit}
            onValueChange={(value) => {
              const next = LOG_UNITS.find((item) => item === value)
              if (next) setUnit(next)
            }}
          >
            <SelectTrigger
              size="sm"
              className="w-full text-xs max-sm:text-sm max-sm:data-[size=sm]:h-10 sm:w-44"
              aria-label="Unit"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {unitItems.map((item) => (
                  <SelectItem
                    key={item.value}
                    value={item.value}
                    className="text-xs"
                  >
                    {item.label}
                    <span
                      className="ml-auto pl-3 text-muted-foreground"
                      aria-hidden
                    >
                      {item.status.label}
                    </span>
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <div className="relative w-full sm:w-56 lg:w-60">
            <HugeiconsIcon
              icon={Search01Icon}
              strokeWidth={2}
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Filter…"
              className="h-8 pl-8 text-xs max-sm:h-10 max-sm:text-base"
              aria-label="Filter log lines or trace ID"
            />
          </div>
        </div>
        <div className="flex items-center gap-2 lg:flex-1">
          <ToggleGroup
            variant="outline"
            size="sm"
            spacing={0}
            value={[level]}
            onValueChange={(value) => {
              const next = LEVELS.find((item) => item.value === value[0])
              if (next) setLevel(next.value)
            }}
            aria-label="Severity"
          >
            {LEVELS.map((item) => (
              <ToggleGroupItem
                key={item.value}
                value={item.value}
                title={item.title}
                aria-label={item.title}
                className="px-2.5 text-xs max-sm:h-10"
              >
                {item.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <div className="ml-auto flex items-center gap-1">
            <Button
              size="sm"
              variant="outline"
              // No data-icon: on phones the icon sits alone (or beside the count) and must stay centred.
              className={cn(
                "text-xs max-sm:h-10 sm:pl-1.5",
                paused && buffered > 0
                  ? "max-sm:px-2.5"
                  : "max-sm:w-10 max-sm:px-0"
              )}
              disabled={!paused && status.stopped && entries.length === 0}
              aria-label={
                paused
                  ? buffered > 0
                    ? `Resume (${formatNumber(buffered)} new ${buffered === 1 ? "line" : "lines"})`
                    : "Resume"
                  : "Pause"
              }
              onClick={() => setPaused((value) => !value)}
            >
              <HugeiconsIcon
                icon={paused ? PlayIcon : PauseIcon}
                strokeWidth={2}
              />
              {paused && buffered > 0 ? (
                <span className="tabular-nums sm:hidden">
                  {formatNumber(buffered)}
                </span>
              ) : null}
              <span className="max-sm:hidden">
                {paused
                  ? buffered > 0
                    ? `Resume (${formatNumber(buffered)} new)`
                    : "Resume"
                  : "Pause"}
              </span>
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="text-xs max-sm:h-10"
              disabled={entries.length === 0}
              onClick={() => {
                setEntries([])
                buffer.current = []
                setBuffered(0)
                setClearedByUser(true)
              }}
            >
              Clear
            </Button>
          </div>
        </div>
      </div>

      <div
        className={cn("relative flex min-h-0 flex-col", populated && "flex-1")}
      >
        <div
          ref={viewport}
          onScroll={(event) => {
            const element = event.currentTarget
            const atBottom =
              element.scrollHeight - element.scrollTop - element.clientHeight <
              24
            if (atBottom !== follow) setFollow(atBottom)
          }}
          className={cn(
            "overflow-auto overscroll-contain rounded-lg border bg-muted/30 dark:bg-card",
            populated
              ? "min-h-[26rem] flex-1 basis-0"
              : "flex min-h-64 items-center justify-center"
          )}
          role="log"
          aria-live="off"
          aria-label={`${UNIT_NAME[unit]} log`}
          tabIndex={populated ? 0 : undefined}
        >
          {populated ? (
            <ol className="py-2 font-mono text-xs leading-5">
              {visible.map((entry) => (
                <LogRow key={entry.seq} entry={entry} />
              ))}
            </ol>
          ) : (
            <ViewportEmpty
              unit={unit}
              stopped={status.stopped}
              stream={stream}
              hasLines={entries.length > 0}
              cleared={clearedByUser}
              onSwitch={() => setUnit("ponder-ops")}
              onReset={resetFilters}
              filtered={level !== "all"}
            />
          )}
        </div>
        {!follow && populated ? (
          <Button
            size="sm"
            variant="outline"
            className="absolute bottom-4 left-1/2 -translate-x-1/2 bg-background shadow-sm"
            onClick={jumpToLatest}
          >
            <HugeiconsIcon
              icon={ArrowDownDoubleIcon}
              strokeWidth={2}
              data-icon="inline-start"
            />
            Jump to latest
          </Button>
        ) : null}
      </div>

      {entries.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-[13px] text-muted-foreground">
          <p className="tabular-nums">
            {visible.length === entries.length
              ? capped
                ? `Showing last ${formatNumber(MAX_LINES)} lines`
                : plural(entries.length)
              : `${formatNumber(visible.length)} of ${formatNumber(entries.length)} lines${capped ? ` (last ${formatNumber(MAX_LINES)} kept)` : ""}`}
            <span className="hidden sm:inline">
              {" "}
              · Select text or copy a line · Click a trace ID to copy
            </span>
          </p>
          {visible.length > 0 ? (
            <Button
              size="sm"
              variant="ghost"
              className="text-xs"
              onClick={() => exportLog(unit, visible)}
            >
              <HugeiconsIcon
                icon={Download04Icon}
                strokeWidth={2}
                data-icon="inline-start"
              />
              Export
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function plural(count: number): string {
  return `${formatNumber(count)} ${count === 1 ? "line" : "lines"}`
}

function ViewportEmpty({
  unit,
  stopped,
  stream,
  hasLines,
  cleared,
  filtered,
  onSwitch,
  onReset,
}: {
  unit: LogUnit
  stopped: boolean
  stream: StreamState
  hasLines: boolean
  /** The operator pressed Clear and nothing new has arrived since. */
  cleared: boolean
  filtered: boolean
  onSwitch: () => void
  onReset: () => void
}) {
  if (hasLines) {
    return (
      <EmptyState
        icon={Search01Icon}
        title="No matching log lines"
        body="Try clearing the search or severity filter."
        action={
          <Button size="sm" variant="outline" onClick={onReset}>
            Reset filters
          </Button>
        }
      />
    )
  }
  if (cleared && stream === "open") {
    return (
      <p
        className="flex items-center gap-2 px-6 text-center text-sm text-muted-foreground"
        role="status"
      >
        <Dot tone={stopped ? "muted" : "success"} pulse={!stopped} />
        View cleared · waiting for new entries
      </p>
    )
  }
  if (stopped && stream === "open") {
    return (
      <EmptyState
        icon={AlertCircleIcon}
        title={`No journal entries for ${unit}`}
        body={`${UNIT_NAME[unit]} is stopped. New lines appear here when it starts.`}
        action={
          unit === "ponder-ops" ? null : (
            <Button size="sm" variant="secondary" onClick={onSwitch}>
              View ponder-ops logs
            </Button>
          )
        }
      />
    )
  }
  if (stream === "reconnecting" || stream === "closed") {
    return (
      <EmptyState
        icon={ScrollIcon}
        title="Log stream disconnected"
        body="Reconnecting to the journal stream. Lines already shown stay on the page."
      />
    )
  }
  return (
    <p
      className="flex items-center gap-2 px-6 text-center text-sm text-muted-foreground"
      role="status"
    >
      {stream === "connecting" ? (
        <Spinner className="size-3.5" />
      ) : (
        <Dot tone="success" pulse />
      )}
      {stream === "connecting"
        ? "Connecting to the journal…"
        : filtered
          ? "Connected · waiting for matching log entries…"
          : "Connected · waiting for new log entries…"}
    </p>
  )
}

function LogRow({ entry }: { entry: Entry }) {
  const copy = useCopy()
  const tag = LEVEL_TAG[entry.level]
  return (
    <li className="group/line relative flex items-start gap-x-3 gap-y-0.5 py-1 pr-10 pl-4 transition-colors duration-100 hover:bg-foreground/[0.04] motion-reduce:transition-none max-sm:flex-wrap">
      <span
        className="w-16 shrink-0 text-muted-foreground tabular-nums select-none"
        title={formatDateTime(entry.timestamp)}
      >
        {formatClock(entry.timestamp)}
      </span>
      <span
        className={cn("w-7 shrink-0 font-medium select-none", tag.className)}
      >
        {tag.label}
      </span>
      <span className="min-w-0 flex-1 break-words whitespace-pre-wrap text-foreground max-sm:order-last max-sm:basis-full">
        {entry.message}
      </span>
      {entry.traceId ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label={`Copy trace ID ${entry.traceId}`}
                className="touch-target inline-flex h-5 shrink-0 items-center self-start rounded-sm border px-1.5 text-[11px] leading-none text-muted-foreground transition-colors duration-150 outline-none select-none group-hover/line:text-foreground hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none"
                onClick={() =>
                  void copy(entry.traceId ?? "", "Copied trace ID")
                }
              >
                {entry.traceId.slice(0, 8)}
              </button>
            }
          />
          <TooltipContent>Copy trace ID</TooltipContent>
        </Tooltip>
      ) : null}
      <button
        type="button"
        aria-label="Copy line"
        onClick={() => void copy(entry.message, "Copied log line")}
        className="touch-target absolute top-0.5 right-2 inline-flex size-6 items-center justify-center rounded-sm text-muted-foreground opacity-0 transition-opacity duration-150 outline-none group-hover/line:opacity-100 hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none [@media(pointer:coarse)]:opacity-100"
      >
        <HugeiconsIcon icon={Copy01Icon} strokeWidth={2} className="size-3.5" />
      </button>
    </li>
  )
}
