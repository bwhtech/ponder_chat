import { useEffect, useRef, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"

import { CopyText } from "@/components/console/copy"
import { Dot, RunStatus, StepIcon } from "@/components/console/status"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Separator } from "@/components/ui/separator"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { useNow } from "@/hooks/use-resource"
import {
  asRecord,
  deployStreamUrl,
  subscribe,
  type DeployRun,
  type DeployStep,
  type StreamState,
} from "@/lib/api"
import { formatDateTime, formatElapsed } from "@/lib/format"
import { Alert02Icon } from "@/lib/icons"

/** The Ponder Chat update pipeline (docs/ops-console-plan.md, "Step-by-step update flow"). */
export const DEPLOY_STEPS = [
  "preflight",
  "download",
  "prepare",
  "pre-backup",
  "drain",
  "migrate-and-config",
  "swap-and-verify",
  "prune",
] as const

const STEP_LABEL: Record<string, string> = {
  preflight: "Preflight checks",
  download: "Download & verify SHA-256",
  prepare: "Prepare release",
  "pre-backup": "Pre-update backup",
  drain: "Drain in-flight replies",
  "migrate-and-config": "Migrate & install config",
  "swap-and-verify": "Swap symlink & health-check",
  prune: "Prune old releases",
}

const SELF_UPDATE_STEP_LABEL: Record<string, string> = {
  download: "Download archive",
  verify: "Verify SHA-256",
  swap: "Replace binary",
  restart: "Restart console",
}

function stepLabel(run: DeployRun | null, name: string): string {
  if (run?.target === "ponder-ops") {
    const label = SELF_UPDATE_STEP_LABEL[name]
    if (label) return label
  }
  return STEP_LABEL[name] ?? name
}

/** The run's own steps, with the pipeline's not-yet-started steps shown as pending. */
export function pipelineSteps(run: DeployRun): DeployStep[] {
  const steps = run.steps ?? []
  if (run.target !== "ponder-chat" && steps.length > 0) return steps
  const seen = new Set(steps.map((step) => step.name))
  const pending = DEPLOY_STEPS.filter((name) => !seen.has(name)).map(
    (name): DeployStep => ({
      name,
      status: run.status === "running" ? "pending" : "skipped",
    })
  )
  return [...steps, ...pending]
}

export function isRolledBack(run: DeployRun): boolean {
  return (
    run.status === "rolled_back" ||
    (run.steps ?? []).some(
      (step) => step.name === "rollback" || step.status === "rolled_back"
    )
  )
}

/** Did the failure happen after migrations may have run? Then the DB may be ahead of the code. */
function migrationsMayHaveRun(run: DeployRun): boolean {
  const migrate = (run.steps ?? []).find(
    (step) => step.name === "migrate-and-config"
  )
  return (
    migrate !== undefined &&
    migrate.status !== "pending" &&
    migrate.status !== "skipped"
  )
}

/**
 * Live deploy progress in a side sheet. Subscribes to
 * GET /api/deploys/:id/stream (events "step" and "done", each a DeployRun
 * snapshot) while open, and reconnects if the stream drops.
 */
export function DeployProgressSheet({
  run: initial,
  open,
  onOpenChange,
  onFinished,
  migrationWarning,
}: {
  run: DeployRun | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onFinished?: (run: DeployRun) => void
  migrationWarning?: string
}) {
  const [run, setRun] = useState<DeployRun | null>(initial)
  const [stream, setStream] = useState<StreamState>("connecting")
  const now = useNow(1_000)
  const id = initial?.id
  const finished = useRef(onFinished)

  useEffect(() => {
    finished.current = onFinished
  }, [onFinished])

  useEffect(() => {
    setRun(initial)
  }, [initial])

  useEffect(() => {
    if (!open || !id) return undefined
    return subscribe<DeployRun>(deployStreamUrl(id), {
      events: ["step", "done", "message"],
      terminalEvents: ["done"],
      decode: (data) => asRecord<DeployRun>(data),
      onEvent: (next, event) => {
        setRun(next)
        if (event === "done") finished.current?.(next)
      },
      onState: setStream,
    })
  }, [open, id])

  const steps = run ? pipelineSteps(run) : []
  const done = run !== null && run.status !== "running"
  const rolledBack = run !== null && isRolledBack(run)

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full gap-0 sm:max-w-lg">
        <SheetHeader className="border-b">
          <SheetTitle>
            {run?.target === "ponder-ops" ? "Console self-update" : "Deploy"}{" "}
            {run?.toVersion ?? ""}
          </SheetTitle>
          <SheetDescription className="flex flex-wrap items-center gap-2">
            {run ? (
              <RunStatus status={rolledBack ? "rolled_back" : run.status} />
            ) : null}
            {run?.fromVersion ? (
              <span className="font-mono">
                {run.fromVersion} → {run.toVersion}
              </span>
            ) : null}
            {done ? null : (
              <span className="inline-flex items-center gap-1.5">
                <Dot
                  tone={stream === "open" ? "success" : "muted"}
                  pulse={stream === "open"}
                />
                {stream === "open"
                  ? "Live"
                  : stream === "connecting"
                    ? "Connecting"
                    : "Reconnecting"}
              </span>
            )}
          </SheetDescription>
        </SheetHeader>
        <ScrollArea className="min-h-0 flex-1">
          <div className="flex flex-col gap-4 p-4">
            {run === null ? (
              <p className="text-sm text-muted-foreground">
                Waiting for the deploy to start…
              </p>
            ) : null}
            {run &&
            (rolledBack ||
              (run.status === "failed" && migrationsMayHaveRun(run)) ||
              migrationWarning) ? (
              <Alert variant="destructive">
                <HugeiconsIcon icon={Alert02Icon} strokeWidth={2} />
                <AlertTitle>
                  {rolledBack
                    ? "Rolled back to the previous release"
                    : "Deploy failed after migrations may have run"}
                </AlertTitle>
                <AlertDescription>
                  <p>
                    {migrationWarning ??
                      "Database migrations are forward-only. If the new release migrated the schema before failing, the old code now runs against a newer schema. For a full rollback, restore the pre-update dump."}
                  </p>
                  {run.preBackupId ? (
                    <p className="flex flex-wrap items-center gap-1">
                      Pre-update backup:{" "}
                      <CopyText
                        value={run.preBackupId}
                        label="Copied backup id"
                      />
                    </p>
                  ) : null}
                </AlertDescription>
              </Alert>
            ) : null}
            {run?.error && !rolledBack ? (
              <Alert variant="destructive">
                <HugeiconsIcon icon={Alert02Icon} strokeWidth={2} />
                <AlertTitle>Error</AlertTitle>
                <AlertDescription className="font-mono text-xs break-words">
                  {run.error}
                </AlertDescription>
              </Alert>
            ) : null}
            <ol className="flex flex-col">
              {steps.map((step, index) => (
                <li key={`${step.name}-${index}`} className="flex gap-3">
                  <div className="flex flex-col items-center">
                    <div className="flex size-6 items-center justify-center">
                      <StepIcon status={step.status} />
                    </div>
                    {index < steps.length - 1 ? (
                      <Separator
                        orientation="vertical"
                        className="min-h-4 flex-1"
                      />
                    ) : null}
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5 pb-4">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={
                          step.status === "pending"
                            ? "text-sm text-muted-foreground"
                            : "text-sm font-medium"
                        }
                      >
                        {stepLabel(run, step.name)}
                      </span>
                      {step.startedAt ? (
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {formatElapsed(
                            step.startedAt,
                            step.finishedAt,
                            now,
                            true
                          )}
                        </span>
                      ) : null}
                    </div>
                    {step.name === "pre-backup" && step.status === "pending" ? (
                      <span className="text-xs text-muted-foreground">
                        An automatic database backup runs before anything
                        changes.
                      </span>
                    ) : null}
                    {step.message ? (
                      <span className="text-xs break-words whitespace-pre-wrap text-muted-foreground">
                        {step.message}
                      </span>
                    ) : null}
                  </div>
                </li>
              ))}
            </ol>
            {run ? (
              <p className="text-[13px] text-muted-foreground">
                {[
                  `By ${run.actor || "unknown"}`,
                  `Started ${formatDateTime(run.startedAt)}`,
                  run.finishedAt
                    ? `Took ${formatElapsed(run.startedAt, run.finishedAt, now, true)}`
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            ) : null}
          </div>
        </ScrollArea>
      </SheetContent>
    </Sheet>
  )
}
