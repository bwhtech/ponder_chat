import type { ReactNode } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { cn } from "cn"

import { Spinner } from "@/components/ui/spinner"
import {
  AlertCircleIcon,
  ArrowTurnBackwardIcon,
  CancelCircleIcon,
  CheckmarkCircle02Icon,
  Clock01Icon,
  MinusSignCircleIcon,
} from "@/lib/icons"

export type Tone = "success" | "destructive" | "warning" | "muted"

const DOT: Record<Tone, string> = {
  success: "bg-success",
  destructive: "bg-destructive",
  warning: "bg-warning",
  muted: "bg-muted-foreground/45",
}

/** Text colour per tone: colour only where it carries meaning (failure, caution). */
const TEXT: Record<Tone, string> = {
  success: "text-foreground",
  destructive: "text-destructive",
  warning: "text-warning",
  muted: "text-muted-foreground",
}

/** A 6px status dot. */
export function Dot({
  tone,
  pulse = false,
  className,
}: {
  tone: Tone
  pulse?: boolean
  className?: string
}) {
  return (
    <span
      aria-hidden
      className={cn("relative inline-flex size-1.5 shrink-0", className)}
    >
      {pulse ? (
        <span
          className={cn(
            "absolute inline-flex size-full animate-ping rounded-full opacity-60 motion-reduce:hidden",
            DOT[tone]
          )}
        />
      ) : null}
      <span
        className={cn("relative inline-flex size-1.5 rounded-full", DOT[tone])}
      />
    </span>
  )
}

/**
 * The normal way to show a state: a small dot and plain text, with no
 * capsule. "Running", "Stopped", "OK", "Failing", "Configured", "Off".
 */
export function StatusText({
  tone,
  children,
  pulse = false,
  spinning = false,
  className,
}: {
  tone: Tone
  children: ReactNode
  pulse?: boolean
  /** A running job: a small spinner replaces the dot. */
  spinning?: boolean
  className?: string
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap",
        TEXT[tone],
        className
      )}
    >
      {spinning ? (
        <Spinner className="size-3 text-muted-foreground" />
      ) : (
        <Dot tone={tone} pulse={pulse} />
      )}
      {children}
    </span>
  )
}

const RUN_STATUS: Record<string, { tone: Tone; label: string }> = {
  ok: { tone: "success", label: "OK" },
  success: { tone: "success", label: "OK" },
  failed: { tone: "destructive", label: "Failed" },
  failing: { tone: "destructive", label: "Failing" },
  error: { tone: "destructive", label: "Error" },
  running: { tone: "muted", label: "Running" },
  pending: { tone: "muted", label: "Pending" },
  skipped: { tone: "muted", label: "Skipped" },
  rolled_back: { tone: "warning", label: "Rolled back" },
}

/** A run's status (backups, restore tests, deploys) as StatusText. */
export function RunStatus({
  status,
  className,
}: {
  status: string
  className?: string
}) {
  const known = RUN_STATUS[status]
  return (
    <StatusText
      tone={known?.tone ?? "muted"}
      spinning={status === "running"}
      className={className}
    >
      {known?.label ?? status}
    </StatusText>
  )
}

/** A rare emphasis tag ("Current", "Live", "Critical"): a quiet bordered chip, not a pill. */
export function Chip({
  children,
  tone = "neutral",
  className,
}: {
  children: ReactNode
  tone?: "neutral" | "success" | "warning" | "destructive"
  className?: string
}) {
  return (
    <span
      className={cn(
        "inline-flex h-5 shrink-0 items-center rounded-md border px-1.5 text-xs font-medium whitespace-nowrap",
        tone === "neutral" && "border-border bg-muted/60 text-foreground",
        tone === "success" && "border-success/30 bg-success/8 text-success",
        tone === "warning" && "border-warning/30 bg-warning/8 text-warning",
        tone === "destructive" &&
          "border-destructive/30 bg-destructive/8 text-destructive",
        className
      )}
    >
      {children}
    </span>
  )
}

/** The icon for one deploy pipeline step. */
export function StepIcon({ status }: { status: string }) {
  switch (status) {
    case "running":
      return <Spinner className="text-muted-foreground" />
    case "ok":
      return (
        <HugeiconsIcon
          icon={CheckmarkCircle02Icon}
          strokeWidth={2}
          className="size-4 text-success"
        />
      )
    case "failed":
      return (
        <HugeiconsIcon
          icon={CancelCircleIcon}
          strokeWidth={2}
          className="size-4 text-destructive"
        />
      )
    case "skipped":
      return (
        <HugeiconsIcon
          icon={MinusSignCircleIcon}
          strokeWidth={2}
          className="size-4 text-muted-foreground"
        />
      )
    case "rolled_back":
      return (
        <HugeiconsIcon
          icon={ArrowTurnBackwardIcon}
          strokeWidth={2}
          className="size-4 text-warning"
        />
      )
    case "pending":
      return (
        <HugeiconsIcon
          icon={Clock01Icon}
          strokeWidth={2}
          className="size-4 text-muted-foreground"
        />
      )
    default:
      return (
        <HugeiconsIcon
          icon={AlertCircleIcon}
          strokeWidth={2}
          className="size-4 text-muted-foreground"
        />
      )
  }
}
