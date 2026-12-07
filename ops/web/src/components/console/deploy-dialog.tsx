import { useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { toast } from "sonner"

import { LiveDot } from "@/components/console/status"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel, FieldTitle } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { api, type DeployRun, type GitHubRelease } from "@/lib/api"
import { DatabaseIcon, Rocket01Icon } from "@/lib/icons"

type DrainMode = "safe" | "force"

const DEFAULT_TIMEOUT = 120

/**
 * Confirms a Ponder Chat update. Shows the live count of in-flight replies
 * (the page polls /api/releases while this is open) and lets the operator
 * pick a safe drain or a forced update.
 */
export function DeployDialog({
  release,
  currentVersion,
  activeRuns,
  draining,
  onClose,
  onStarted,
}: {
  release: GitHubRelease | null
  currentVersion: string
  /** null: Ponder Chat could not count its runs, so a safe drain cannot finish until it can. */
  activeRuns: number | null
  draining: boolean
  onClose: () => void
  onStarted: (run: DeployRun) => void
}) {
  const [mode, setMode] = useState<DrainMode>("safe")
  const [timeout, setTimeoutSeconds] = useState(String(DEFAULT_TIMEOUT))
  const [forceAfter, setForceAfter] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  const timeoutValue = Number.parseInt(timeout, 10)
  const timeoutValid = Number.isInteger(timeoutValue) && timeoutValue >= 10 && timeoutValue <= 3600

  const submit = async () => {
    if (!release) return
    setSubmitting(true)
    try {
      const { deployRun } = await api.deploy({
        version: release.tag,
        drainMode: mode,
        ...(mode === "safe" ? { timeoutSeconds: timeoutValue, forceAfterTimeout: forceAfter } : {}),
      })
      toast.success(`Deploying ${release.tag}`, { description: "Follow the steps in the progress panel." })
      onStarted(deployRun)
    } catch (error) {
      toast.error("Could not start the deploy", { description: error instanceof Error ? error.message : String(error) })
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={release !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Deploy {release?.tag}</DialogTitle>
          <DialogDescription>
            {currentVersion ? `${currentVersion} → ${release?.tag ?? ""}` : `Install ${release?.tag ?? ""}`}. Only one deploy runs at a time.
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center justify-between rounded-lg border px-3 py-2 text-sm">
          <span className="flex items-center gap-2">
            <LiveDot on={(activeRuns ?? 0) > 0} pulse={(activeRuns ?? 0) > 0} />
            Active replies right now
          </span>
          <span className="flex items-center gap-2">
            {draining ? <Badge variant="warning">Draining</Badge> : null}
            <Badge variant={activeRuns === null || activeRuns > 0 ? "warning" : "success"} className="tabular-nums">
              {activeRuns ?? "Unknown"}
            </Badge>
          </span>
        </div>

        <FieldGroup>
          <RadioGroup
            value={mode}
            onValueChange={(value: unknown) => {
              if (value === "safe" || value === "force") setMode(value)
            }}
          >
            <FieldLabel htmlFor="drain-safe">
              <Field orientation="horizontal">
                <FieldContent>
                  <FieldTitle>
                    Safe drain <Badge variant="secondary">Recommended</Badge>
                  </FieldTitle>
                  <FieldDescription>Stop new replies, wait for in-flight ones to finish, then switch.</FieldDescription>
                </FieldContent>
                <RadioGroupItem value="safe" id="drain-safe" />
              </Field>
            </FieldLabel>
            <FieldLabel htmlFor="drain-force">
              <Field orientation="horizontal">
                <FieldContent>
                  <FieldTitle>Force now</FieldTitle>
                  <FieldDescription>Restart without waiting. In-flight replies are interrupted.</FieldDescription>
                </FieldContent>
                <RadioGroupItem value="force" id="drain-force" />
              </Field>
            </FieldLabel>
          </RadioGroup>

          {mode === "safe" ? (
            <>
              <Field data-invalid={!timeoutValid || undefined}>
                <FieldLabel htmlFor="drain-timeout">Drain timeout (seconds)</FieldLabel>
                <Input
                  id="drain-timeout"
                  type="number"
                  inputMode="numeric"
                  min={10}
                  max={3600}
                  value={timeout}
                  aria-invalid={!timeoutValid || undefined}
                  onChange={(event) => setTimeoutSeconds(event.target.value)}
                />
                <FieldDescription>Between 10 and 3600. Without "force after timeout", the deploy aborts cleanly if replies are still running.</FieldDescription>
              </Field>
              <Field orientation="horizontal">
                <Switch id="force-after" checked={forceAfter} onCheckedChange={setForceAfter} />
                <FieldLabel htmlFor="force-after">Force after timeout</FieldLabel>
              </Field>
            </>
          ) : null}
        </FieldGroup>

        <Alert>
          <HugeiconsIcon icon={DatabaseIcon} strokeWidth={2} />
          <AlertTitle>Automatic pre-update backup</AlertTitle>
          <AlertDescription>
            A local pg_dump (tagged pre-update) runs before the swap. If the new release fails its health check, ponder-ops flips back to the current
            release automatically.
          </AlertDescription>
        </Alert>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={submitting || (mode === "safe" && !timeoutValid)} onClick={() => void submit()}>
            {submitting ? <Spinner data-icon="inline-start" /> : <HugeiconsIcon icon={Rocket01Icon} strokeWidth={2} data-icon="inline-start" />}
            {mode === "force" ? "Force deploy" : "Deploy"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
