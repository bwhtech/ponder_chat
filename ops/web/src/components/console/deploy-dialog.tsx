import { useEffect, useState, type ReactNode } from "react"
import { cn } from "cn"
import { toast } from "sonner"

import { StatusText } from "@/components/console/status"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldTitle,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { api, type DeployRun, type GitHubRelease } from "@/lib/api"
import { bareVersion, plural } from "@/lib/format"

type DrainMode = "safe" | "force"

const DEFAULT_TIMEOUT = 120

/**
 * Confirms a Ponder Chat update. Shows the live count of in-flight replies
 * (the page polls /api/releases while this is open) and lets the operator
 * pick a safe drain or a forced update. A forced update needs an explicit
 * acknowledgement, and so does a safe drain that forces after its timeout.
 * Every open starts from the safe defaults.
 */
export function DeployDialog({
  release,
  currentVersion,
  activeRuns,
  reachable,
  draining,
  onClose,
  onStarted,
}: {
  release: GitHubRelease | null
  currentVersion: string
  /** null: Ponder Chat could not count its runs, so a safe drain cannot finish until it can. */
  activeRuns: number | null
  /** false: Ponder Chat did not answer, so the live count is unavailable. */
  reachable: boolean
  draining: boolean
  onClose: () => void
  onStarted: (run: DeployRun) => void
}) {
  const [mode, setMode] = useState<DrainMode>("safe")
  const [timeout, setTimeoutSeconds] = useState(String(DEFAULT_TIMEOUT))
  const [forceAfter, setForceAfter] = useState(false)
  const [confirmForce, setConfirmForce] = useState(false)
  const [confirmDelayed, setConfirmDelayed] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const tag = release?.tag

  // Every open starts from the safe defaults, never from the last dialog's choices.
  useEffect(() => {
    if (!tag) return
    setMode("safe")
    setTimeoutSeconds(String(DEFAULT_TIMEOUT))
    setForceAfter(false)
    setConfirmForce(false)
    setConfirmDelayed(false)
  }, [tag])

  const timeoutValue = Number.parseInt(timeout, 10)
  const timeoutValid =
    Number.isInteger(timeoutValue) && timeoutValue >= 10 && timeoutValue <= 3600
  const delayedForce = mode === "safe" && forceAfter
  const canSubmit =
    !submitting &&
    (mode === "safe"
      ? timeoutValid && (!forceAfter || confirmDelayed)
      : confirmForce)
  const version = bareVersion(release?.tag)
  const current = bareVersion(currentVersion)
  const replyCount =
    reachable && activeRuns !== null && activeRuns > 0
      ? plural(activeRuns, "reply", "replies")
      : null

  const submit = async () => {
    if (!release || !canSubmit) return
    setSubmitting(true)
    try {
      const { deployRun } = await api.deploy({
        version: release.tag,
        drainMode: mode,
        ...(mode === "safe"
          ? { timeoutSeconds: timeoutValue, forceAfterTimeout: forceAfter }
          : {}),
      })
      toast.success(`Deploying ${version}`, {
        description: "Follow the steps in the progress panel.",
      })
      onStarted(deployRun)
    } catch (error) {
      toast.error("Could not start the deploy", {
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog
      open={release !== null}
      onOpenChange={(open) => (open ? undefined : onClose())}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            Deploy <span className="font-mono">{version}</span>
          </DialogTitle>
          <DialogDescription>
            {current ? (
              <>
                <span className="font-mono">{current}</span> →{" "}
                <span className="font-mono">{version}</span>
              </>
            ) : (
              <>
                Install <span className="font-mono">{version}</span>
              </>
            )}
            . Only one deploy runs at a time.
          </DialogDescription>
        </DialogHeader>

        <DialogBody>
          <div className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-sm">
            <span className="text-muted-foreground">
              Active replies right now
            </span>
            {!reachable ? (
              <span className="text-right text-muted-foreground">
                Unavailable · Ponder Chat not answering
              </span>
            ) : draining ? (
              <StatusText tone="warning" pulse>
                Draining · {activeRuns ?? "?"}
              </StatusText>
            ) : activeRuns === null ? (
              <span className="text-muted-foreground">Unavailable</span>
            ) : (
              <span className="font-medium tabular-nums">{activeRuns}</span>
            )}
          </div>

          <FieldGroup>
            <RadioGroup
              value={mode}
              onValueChange={(value: unknown) => {
                if (value === "safe" || value === "force") setMode(value)
                if (value === "safe") setConfirmForce(false)
              }}
            >
              <FieldLabel htmlFor="drain-safe">
                <Field orientation="horizontal">
                  <FieldContent>
                    <FieldTitle>
                      Safe drain{" "}
                      <span className="font-normal text-muted-foreground">
                        · Recommended
                      </span>
                    </FieldTitle>
                    <FieldDescription>
                      Stop new replies, wait for in-flight ones to finish, then
                      switch.
                    </FieldDescription>
                  </FieldContent>
                  <RadioGroupItem value="safe" id="drain-safe" />
                </Field>
              </FieldLabel>
              <FieldLabel htmlFor="drain-force">
                <Field orientation="horizontal">
                  <FieldContent>
                    <FieldTitle>Force now</FieldTitle>
                    <FieldDescription>
                      Restart without waiting. In-flight replies are
                      interrupted.
                    </FieldDescription>
                  </FieldContent>
                  <RadioGroupItem value="force" id="drain-force" />
                </Field>
              </FieldLabel>
            </RadioGroup>

            {mode === "safe" ? (
              <>
                <Field data-invalid={!timeoutValid || undefined}>
                  <FieldLabel htmlFor="drain-timeout">
                    Drain timeout (seconds)
                  </FieldLabel>
                  <Input
                    id="drain-timeout"
                    type="number"
                    inputMode="numeric"
                    min={10}
                    max={3600}
                    value={timeout}
                    aria-invalid={!timeoutValid || undefined}
                    onChange={(event) => setTimeoutSeconds(event.target.value)}
                    className="max-sm:h-10 max-sm:text-base"
                  />
                  <FieldDescription>
                    Between 10 and 3600 seconds.
                  </FieldDescription>
                </Field>
                <Field orientation="horizontal">
                  <Switch
                    id="force-after"
                    checked={forceAfter}
                    onCheckedChange={(checked) => {
                      setForceAfter(checked)
                      if (!checked) setConfirmDelayed(false)
                    }}
                    aria-describedby="force-after-description"
                  />
                  <FieldContent>
                    <FieldLabel htmlFor="force-after">
                      Force after timeout
                    </FieldLabel>
                    <FieldDescription id="force-after-description">
                      Off: the deploy stops cleanly if replies are still
                      running.
                    </FieldDescription>
                  </FieldContent>
                </Field>
                {forceAfter ? (
                  <ConfirmBox
                    id="confirm-delayed"
                    tone="warning"
                    checked={confirmDelayed}
                    onChange={setConfirmDelayed}
                  >
                    I understand active replies may be interrupted if the
                    timeout expires
                    {replyCount ? (
                      <span className="text-muted-foreground">
                        {" "}
                        ({replyCount} in progress now)
                      </span>
                    ) : null}
                  </ConfirmBox>
                ) : null}
              </>
            ) : (
              <ConfirmBox
                id="confirm-force"
                tone="destructive"
                checked={confirmForce}
                onChange={setConfirmForce}
              >
                I understand active replies will be interrupted
                {replyCount ? (
                  <span className="text-muted-foreground">
                    {" "}
                    ({replyCount} in progress now)
                  </span>
                ) : null}
              </ConfirmBox>
            )}
          </FieldGroup>

          <p className="rounded-lg bg-muted/60 px-3 py-2.5 text-[13px] text-muted-foreground">
            <span className="font-medium text-foreground">
              Automatic pre-update backup.
            </span>{" "}
            A local database dump runs before the swap. If the new release fails
            its health check, ponder-ops switches back to the current release
            automatically.
          </p>
        </DialogBody>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant={mode === "force" ? "destructive" : "default"}
            disabled={!canSubmit}
            onClick={() => void submit()}
          >
            {submitting ? <Spinner data-icon="inline-start" /> : null}
            {mode === "force"
              ? "Force deploy"
              : delayedForce
                ? "Deploy with forced timeout"
                : "Deploy"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** A tinted acknowledgement checkbox that gates a deploy which may interrupt replies. */
function ConfirmBox({
  id,
  tone,
  checked,
  onChange,
  children,
}: {
  id: string
  tone: "warning" | "destructive"
  checked: boolean
  onChange: (checked: boolean) => void
  children: ReactNode
}) {
  return (
    <label
      htmlFor={id}
      className={cn(
        "flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 text-[13px]",
        tone === "destructive"
          ? "border-destructive/30 bg-destructive/[0.04] dark:bg-destructive/[0.07]"
          : "border-warning/30 bg-warning/[0.05] dark:bg-warning/[0.07]"
      )}
    >
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className={cn(
          "touch-target mt-0.5 size-4 shrink-0 cursor-pointer",
          tone === "destructive" ? "accent-destructive" : "accent-warning"
        )}
      />
      <span className="text-foreground">{children}</span>
    </label>
  )
}
