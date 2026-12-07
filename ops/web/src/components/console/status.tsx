import { HugeiconsIcon } from "@hugeicons/react"

import { Badge } from "@/components/ui/badge"
import { Spinner } from "@/components/ui/spinner"
import {
  AlertCircleIcon,
  CheckmarkCircle02Icon,
  CancelCircleIcon,
  Clock01Icon,
  MinusSignCircleIcon,
  ArrowTurnBackwardIcon,
} from "@/lib/icons"

type Tone = "success" | "destructive" | "warning" | "secondary" | "outline"

const STATUS: Record<string, { tone: Tone; label: string }> = {
  ok: { tone: "success", label: "OK" },
  success: { tone: "success", label: "OK" },
  active: { tone: "success", label: "Active" },
  failing: { tone: "destructive", label: "Failing" },
  failed: { tone: "destructive", label: "Failed" },
  error: { tone: "destructive", label: "Error" },
  inactive: { tone: "destructive", label: "Inactive" },
  running: { tone: "warning", label: "Running" },
  pending: { tone: "outline", label: "Pending" },
  skipped: { tone: "secondary", label: "Skipped" },
  rolled_back: { tone: "warning", label: "Rolled back" },
}

/** A status pill: green for ok/active, red for failures, amber while running. */
export function StatusBadge({ status, label }: { status: string; label?: string }) {
  const known = STATUS[status]
  const tone = known?.tone ?? "outline"
  return (
    <Badge variant={tone}>
      {tone === "warning" && status === "running" ? <Spinner data-icon="inline-start" /> : null}
      {label ?? known?.label ?? status}
    </Badge>
  )
}

/** The icon for one deploy pipeline step. */
export function StepIcon({ status }: { status: string }) {
  switch (status) {
    case "running":
      return <Spinner className="text-warning" />
    case "ok":
      return <HugeiconsIcon icon={CheckmarkCircle02Icon} strokeWidth={2} className="size-4 text-success" />
    case "failed":
      return <HugeiconsIcon icon={CancelCircleIcon} strokeWidth={2} className="size-4 text-destructive" />
    case "skipped":
      return <HugeiconsIcon icon={MinusSignCircleIcon} strokeWidth={2} className="size-4 text-muted-foreground" />
    case "rolled_back":
      return <HugeiconsIcon icon={ArrowTurnBackwardIcon} strokeWidth={2} className="size-4 text-warning" />
    case "pending":
      return <HugeiconsIcon icon={Clock01Icon} strokeWidth={2} className="size-4 text-muted-foreground" />
    default:
      return <HugeiconsIcon icon={AlertCircleIcon} strokeWidth={2} className="size-4 text-muted-foreground" />
  }
}

/** A small dot for "live" indicators (green when on, muted when off). */
export function LiveDot({ on, pulse = false }: { on: boolean; pulse?: boolean }) {
  return (
    <span className="relative flex size-2">
      {on && pulse ? <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-60" /> : null}
      <span className={on ? "relative inline-flex size-2 rounded-full bg-success" : "relative inline-flex size-2 rounded-full bg-muted-foreground/40"} />
    </span>
  )
}
