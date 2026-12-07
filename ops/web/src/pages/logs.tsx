import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"

import { PageHeader } from "@/components/console/page"
import { LiveDot } from "@/components/console/status"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useCopy } from "@/hooks/use-copy"
import { asRecord, logStreamUrl, subscribe, type LogLine, type StreamState } from "@/lib/api"
import { formatClock } from "@/lib/format"
import { Delete02Icon, PauseIcon, PlayIcon, Search01Icon } from "@/lib/icons"
import { extractTraceId, priorityOf, type Priority } from "@/lib/logs"

const UNITS = ["ponder-chat", "ponder-ops", "caddy", "postgresql"] as const
const UNIT_ITEMS = UNITS.map((unit) => ({ value: unit, label: unit }))
const PRIORITIES = ["all", "err", "warning", "info"] as const
type PriorityFilter = (typeof PRIORITIES)[number]

/** Lines kept in memory. Older lines drop off the top. */
const MAX_LINES = 2_000

type Entry = LogLine & { seq: number; level: Priority; traceId: string | null }

const LEVEL_VARIANT: Record<Priority, "destructive" | "warning" | "secondary" | "outline"> = {
  emerg: "destructive",
  alert: "destructive",
  crit: "destructive",
  err: "destructive",
  warning: "warning",
  notice: "secondary",
  info: "outline",
  debug: "outline",
}

export function LogsPage() {
  const [unit, setUnit] = useState<string>("ponder-chat")
  const [priority, setPriority] = useState<PriorityFilter>("all")
  const [query, setQuery] = useState("")
  const [paused, setPaused] = useState(false)
  const [follow, setFollow] = useState(true)
  const [entries, setEntries] = useState<Entry[]>([])
  const [buffered, setBuffered] = useState(0)
  const [stream, setStream] = useState<StreamState>("connecting")

  const pausedRef = useRef(paused)
  const buffer = useRef<Entry[]>([])
  const seq = useRef(0)
  const viewport = useRef<HTMLDivElement>(null)

  useEffect(() => {
    pausedRef.current = paused
    if (!paused && buffer.current.length > 0) {
      const pending = buffer.current
      buffer.current = []
      setBuffered(0)
      setEntries((current) => [...current, ...pending].slice(-MAX_LINES))
    }
  }, [paused])

  useEffect(() => {
    setEntries([])
    buffer.current = []
    setBuffered(0)
    // Batch lines per animation frame: journalctl can send hundreds at once.
    let pending: Entry[] = []
    let frame = 0
    const flush = () => {
      frame = 0
      const batch = pending
      pending = []
      setEntries((current) => [...current, ...batch].slice(-MAX_LINES))
    }
    const stop = subscribe<LogLine>(logStreamUrl(unit, priority), {
      events: ["log", "message"],
      decode: (data) => {
        const line = asRecord<LogLine>(data)
        return line && typeof line.message === "string" ? line : null
      },
      onEvent: (line) => {
        seq.current += 1
        const entry: Entry = { ...line, seq: seq.current, level: priorityOf(line.priority), traceId: extractTraceId(line.message) }
        if (pausedRef.current) {
          buffer.current = [...buffer.current, entry].slice(-MAX_LINES)
          setBuffered(buffer.current.length)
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
  }, [unit, priority])

  const visible = useMemo(() => {
    if (!query) return entries
    const needle = query.toLowerCase()
    return entries.filter((entry) => entry.message.toLowerCase().includes(needle) || (entry.traceId ?? "").includes(needle))
  }, [entries, query])

  useLayoutEffect(() => {
    const element = viewport.current
    if (follow && element) element.scrollTop = element.scrollHeight
  }, [visible, follow])

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <PageHeader
        title="Logs"
        description={
          <span className="flex items-center gap-2">
            <LiveDot on={stream === "open" && !paused} pulse={stream === "open" && !paused} />
            journalctl -u {unit} · {paused ? "paused" : stream}
          </span>
        }
      />
      <div className="flex flex-wrap items-center gap-2">
        <Select items={UNIT_ITEMS} value={unit} onValueChange={(value) => setUnit(value ?? "ponder-chat")}>
          <SelectTrigger size="sm" className="w-40" aria-label="Unit">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {UNIT_ITEMS.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        <ToggleGroup
          variant="outline"
          size="sm"
          spacing={0}
          value={[priority]}
          onValueChange={(value) => {
            const next = PRIORITIES.find((item) => item === value[0])
            if (next) setPriority(next)
          }}
          aria-label="Priority"
        >
          {PRIORITIES.map((item) => (
            <ToggleGroupItem key={item} value={item}>
              {item}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <div className="relative min-w-48 flex-1 sm:max-w-80">
          <HugeiconsIcon
            icon={Search01Icon}
            strokeWidth={2}
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Filter lines or trace id…" className="h-8 pl-8" aria-label="Filter logs" />
        </div>
        <div className="ml-auto flex items-center gap-3">
          <Field orientation="horizontal" className="w-auto">
            <Switch id="follow" checked={follow} onCheckedChange={setFollow} />
            <FieldLabel htmlFor="follow">Auto-scroll</FieldLabel>
          </Field>
          <Button size="sm" variant={paused ? "default" : "outline"} onClick={() => setPaused((value) => !value)}>
            <HugeiconsIcon icon={paused ? PlayIcon : PauseIcon} strokeWidth={2} data-icon="inline-start" />
            {paused ? `Resume${buffered > 0 ? ` (${buffered} new)` : ""}` : "Pause"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setEntries([])
              buffer.current = []
              setBuffered(0)
            }}
          >
            <HugeiconsIcon icon={Delete02Icon} strokeWidth={2} data-icon="inline-start" />
            Clear
          </Button>
        </div>
      </div>
      <Card size="sm" className="min-h-0 flex-1 py-0">
        <CardContent className="min-h-0 flex-1 px-0">
          <div
            ref={viewport}
            onWheel={(event) => {
              if (event.deltaY < 0 && follow) setFollow(false)
            }}
            className="h-[calc(100svh-15rem)] min-h-80 overflow-auto font-mono text-xs leading-5"
          >
            {visible.length === 0 ? (
              <p className="p-4 text-muted-foreground">{entries.length === 0 ? "Waiting for log lines…" : "No lines match the filter."}</p>
            ) : (
              <ol className="py-2">
                {visible.map((entry) => (
                  <LogRow key={entry.seq} entry={entry} />
                ))}
              </ol>
            )}
          </div>
        </CardContent>
      </Card>
      <p className="text-xs text-muted-foreground">
        Showing {visible.length} of {entries.length} lines (last {MAX_LINES} kept). Click a line to copy it; click a trace id to copy it for Jaeger.
      </p>
    </div>
  )
}

function LogRow({ entry }: { entry: Entry }) {
  const copy = useCopy()
  return (
    <li
      className="group flex cursor-pointer items-start gap-2 px-3 hover:bg-muted/60"
      onClick={() => void copy(entry.message, "Copied log line")}
    >
      <span className="shrink-0 text-muted-foreground tabular-nums">{formatClock(entry.timestamp)}</span>
      <Badge variant={LEVEL_VARIANT[entry.level]} className="mt-0.5 h-4 w-14 shrink-0 px-1 text-[10px]">
        {entry.level}
      </Badge>
      <span className="min-w-0 flex-1 break-all whitespace-pre-wrap">{entry.message}</span>
      {entry.traceId ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="xs"
                variant="outline"
                className="h-5 shrink-0 font-mono opacity-70 group-hover:opacity-100"
                onClick={(event) => {
                  event.stopPropagation()
                  void copy(entry.traceId ?? "", "Copied trace id")
                }}
              >
                trace {entry.traceId.slice(0, 8)}
              </Button>
            }
          />
          <TooltipContent>Copy trace id {entry.traceId}</TooltipContent>
        </Tooltip>
      ) : null}
    </li>
  )
}
