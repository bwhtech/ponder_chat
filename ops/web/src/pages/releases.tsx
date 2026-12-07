import { useCallback, useEffect, useRef, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { toast } from "sonner"

import { CopyText } from "@/components/console/copy"
import { DeployDialog } from "@/components/console/deploy-dialog"
import { DeployProgressSheet, isRolledBack } from "@/components/console/deploy-progress"
import { LoadError, PageHeader, PageSkeleton, Stat } from "@/components/console/page"
import { ReleaseNotes } from "@/components/console/release-notes"
import { LiveDot, StatusBadge } from "@/components/console/status"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Spinner } from "@/components/ui/spinner"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useConsole } from "@/hooks/use-console"
import { useNow, useResource } from "@/hooks/use-resource"
import { api, type DeployRun, type GitHubRelease, type InstalledRelease, type Releases } from "@/lib/api"
import { activeRepliesLabel, formatAge, formatDateTime, formatElapsed } from "@/lib/format"
import { Alert02Icon, ArrowTurnBackwardIcon, LinkSquare02Icon, RefreshIcon, Rocket01Icon } from "@/lib/icons"

export function ReleasesPage() {
  const [deployTarget, setDeployTarget] = useState<GitHubRelease | null>(null)
  const releases = useResource(api.releases, () => (deployTarget ? 3_000 : 20_000))
  const deploys = useResource(api.deploys, (data) => ((data?.deploys ?? []).some((run) => run.status === "running") ? 4_000 : 30_000))
  const { overview } = useConsole()
  const now = useNow()

  const [progressRun, setProgressRun] = useState<DeployRun | null>(null)
  const [progressOpen, setProgressOpen] = useState(false)
  const [migrationWarning, setMigrationWarning] = useState<string | undefined>(undefined)

  const showProgress = useCallback((run: DeployRun, warning?: string) => {
    setProgressRun(run)
    setMigrationWarning(warning)
    setProgressOpen(true)
  }, [])

  const refreshAll = useCallback(() => {
    void releases.refresh()
    void deploys.refresh()
    void overview.refresh()
  }, [releases, deploys, overview])

  const onDeployFinished = useCallback(
    (run: DeployRun) => {
      if (run.status === "ok") toast.success(`${run.toVersion} is live`)
      else if (isRolledBack(run)) toast.error(`Deploy of ${run.toVersion} rolled back`, { description: run.error })
      else toast.error(`Deploy of ${run.toVersion} ${run.status}`, { description: run.error })
      refreshAll()
    },
    [refreshAll],
  )

  const runningDeploy = (deploys.data?.deploys ?? []).find((run) => run.status === "running")
  const data = releases.data

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Releases & updates"
        description="Deploy GitHub releases with a drain, a pre-update backup and an automatic rollback."
        actions={
          <>
            {runningDeploy ? (
              <Button size="sm" variant="secondary" onClick={() => showProgress(runningDeploy)}>
                <Spinner data-icon="inline-start" />
                Deploy in progress
              </Button>
            ) : null}
            <Button variant="outline" size="sm" onClick={refreshAll}>
              <HugeiconsIcon icon={RefreshIcon} strokeWidth={2} data-icon="inline-start" />
              Refresh
            </Button>
          </>
        }
      />
      {releases.error ? <LoadError error={releases.error} onRetry={() => void releases.refresh()} /> : null}
      {data ? (
        <>
          {data.githubError ? (
            <Alert variant="destructive">
              <HugeiconsIcon icon={Alert02Icon} strokeWidth={2} />
              <AlertTitle>GitHub releases unavailable</AlertTitle>
              <AlertDescription>{data.githubError}</AlertDescription>
            </Alert>
          ) : null}
          <SelfUpdateCard data={data} currentOpsVersion={overview.data?.versions.ponderOps ?? ""} busy={runningDeploy !== undefined} onStarted={(run) => showProgress(run)} />
          <CurrentRelease data={data} />
          <AvailableReleases data={data} busy={runningDeploy !== undefined} onDeploy={setDeployTarget} />
          <InstalledReleases data={data} busy={runningDeploy !== undefined} onStarted={showProgress} />
        </>
      ) : releases.loading ? (
        <PageSkeleton rows={2} />
      ) : null}
      <DeployHistory runs={deploys.data?.deploys ?? []} now={now} onOpen={(run) => showProgress(run)} />

      <DeployDialog
        release={deployTarget}
        currentVersion={data?.currentVersion ?? ""}
        activeRuns={data ? data.activeRuns : null}
        draining={data?.draining ?? false}
        onClose={() => setDeployTarget(null)}
        onStarted={(run) => {
          setDeployTarget(null)
          showProgress(run)
          void deploys.refresh()
        }}
      />
      <DeployProgressSheet
        run={progressRun}
        open={progressOpen}
        onOpenChange={setProgressOpen}
        onFinished={onDeployFinished}
        migrationWarning={migrationWarning}
      />
    </div>
  )
}

function CurrentRelease({ data }: { data: Releases }) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>Live release</CardTitle>
        <CardDescription className="truncate font-mono text-xs">{data.currentReleaseDir || "No current symlink"}</CardDescription>
        <CardAction className="flex items-center gap-2">
          {data.draining ? <Badge variant="warning">Draining</Badge> : null}
          <Badge
            variant={data.activeRuns === null ? "warning" : data.activeRuns > 0 ? "secondary" : "outline"}
            className="tabular-nums"
          >
            <LiveDot on={(data.activeRuns ?? 0) > 0} pulse={(data.activeRuns ?? 0) > 0} />
            {activeRepliesLabel(data.activeRuns)}
          </Badge>
        </CardAction>
      </CardHeader>
      <CardContent className="grid grid-cols-2 gap-4 sm:grid-cols-3">
        <Stat label="Version" value={data.currentVersion || "unknown"} />
        <Stat label="Installed on disk" value={(data.installed ?? []).length} />
        <Stat label="Available on GitHub" value={(data.ponderReleases ?? []).length} />
      </CardContent>
    </Card>
  )
}

function AvailableReleases({ data, busy, onDeploy }: { data: Releases; busy: boolean; onDeploy: (release: GitHubRelease) => void }) {
  const releases = data.ponderReleases ?? []
  const [expanded, setExpanded] = useState<string | null>(releases[0]?.tag ?? null)
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>Available Ponder Chat releases</CardTitle>
        <CardDescription>GitHub releases tagged v*. Newest first.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {releases.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>No releases found</EmptyTitle>
              <EmptyDescription>Push a v* tag to publish a release tarball.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          releases.map((release) => {
            const current = release.tag === data.currentVersion
            const open = expanded === release.tag
            return (
              <div key={release.tag} className="flex flex-col gap-3 rounded-lg border p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{release.tag}</span>
                  {release.name && release.name !== release.tag ? <span className="text-sm text-muted-foreground">{release.name}</span> : null}
                  {current ? <Badge variant="success">Live</Badge> : null}
                  {!release.hasAsset ? <Badge variant="destructive">No tarball</Badge> : null}
                  <span className="text-xs text-muted-foreground" title={formatDateTime(release.publishedAt)}>
                    {formatAge(release.publishedAt)}
                  </span>
                  <div className="ml-auto flex items-center gap-1">
                    <Button variant="ghost" size="xs" onClick={() => setExpanded(open ? null : release.tag)}>
                      {open ? "Hide notes" : "Release notes"}
                    </Button>
                    {release.url ? (
                      <Button variant="ghost" size="icon-xs" aria-label="Open on GitHub" render={<a href={release.url} target="_blank" rel="noreferrer" />}>
                        <HugeiconsIcon icon={LinkSquare02Icon} strokeWidth={2} />
                      </Button>
                    ) : null}
                    <Button size="xs" disabled={current || busy || !release.hasAsset} onClick={() => onDeploy(release)}>
                      <HugeiconsIcon icon={Rocket01Icon} strokeWidth={2} data-icon="inline-start" />
                      Deploy
                    </Button>
                  </div>
                </div>
                {open ? <ReleaseNotes body={release.body} /> : null}
              </div>
            )
          })
        )}
      </CardContent>
    </Card>
  )
}

/** Banner for a newer ponder-ops (ops/v*) release, with a confirm dialog and restart detection. */
function SelfUpdateCard({
  data,
  currentOpsVersion,
  busy,
  onStarted,
}: {
  data: Releases
  currentOpsVersion: string
  busy: boolean
  onStarted: (run: DeployRun) => void
}) {
  const latest = (data.opsReleases ?? [])[0]
  const [confirming, setConfirming] = useState(false)
  const [phase, setPhase] = useState<"idle" | "starting" | "restarting">("idle")
  const cancelled = useRef(false)

  useEffect(() => {
    cancelled.current = false
    return () => {
      cancelled.current = true
    }
  }, [])

  if (!latest || !currentOpsVersion) return null
  const latestVersion = latest.tag.replace(/^ops\//, "")
  if (latestVersion === currentOpsVersion || latest.tag === currentOpsVersion) return null

  const waitForRestart = async () => {
    setPhase("restarting")
    const toastId = toast.loading("ponder-ops is restarting…", { description: "The console reconnects when the new binary is up." })
    const deadline = Date.now() + 120_000
    while (!cancelled.current && Date.now() < deadline) {
      await new Promise((resolve) => window.setTimeout(resolve, 2_000))
      try {
        const health = await api.healthz()
        if (health.ok && health.version && health.version !== currentOpsVersion) {
          toast.success(`Console updated to ${health.version}`, { id: toastId, description: "Reloading…" })
          window.setTimeout(() => window.location.reload(), 1_000)
          return
        }
      } catch {
        // Expected while the process restarts.
      }
    }
    toast.error("ponder-ops did not come back with a new version", {
      id: toastId,
      description: "Check the ponder-ops unit in Logs. systemd keeps the previous binary as ponder-ops.prev.",
    })
    setPhase("idle")
  }

  const start = async () => {
    setPhase("starting")
    try {
      const { deployRun } = await api.selfUpdate(latest.tag)
      setConfirming(false)
      onStarted(deployRun)
      void waitForRestart()
    } catch (error) {
      toast.error("Could not start the console update", { description: error instanceof Error ? error.message : String(error) })
      setPhase("idle")
    }
  }

  return (
    <Card size="sm" className="ring-warning/40">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          Console update available <Badge variant="warning">{latest.tag}</Badge>
        </CardTitle>
        <CardDescription>
          ponder-ops {currentOpsVersion} → {latestVersion}. The console restarts for a second or two; Ponder Chat is not touched.
        </CardDescription>
        <CardAction>
          <Button size="sm" disabled={busy || phase !== "idle"} onClick={() => setConfirming(true)}>
            {phase === "idle" ? <HugeiconsIcon icon={Rocket01Icon} strokeWidth={2} data-icon="inline-start" /> : <Spinner data-icon="inline-start" />}
            {phase === "restarting" ? "Reconnecting…" : "Update Console"}
          </Button>
        </CardAction>
      </CardHeader>
      {latest.body ? (
        <CardContent>
          <ReleaseNotes body={latest.body} />
        </CardContent>
      ) : null}
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Update ponder-ops to {latestVersion}?</AlertDialogTitle>
            <AlertDialogDescription>
              ponder-ops downloads and verifies the new binary, keeps the current one as ponder-ops.prev, and exits so systemd starts the new one. This
              page reconnects by itself.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button disabled={phase !== "idle"} onClick={() => void start()}>
              {phase === "starting" ? <Spinner data-icon="inline-start" /> : null}
              Update Console
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  )
}

function InstalledReleases({ data, busy, onStarted }: { data: Releases; busy: boolean; onStarted: (run: DeployRun, warning?: string) => void }) {
  const installed = data.installed ?? []
  const [target, setTarget] = useState<InstalledRelease | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const rollback = async () => {
    if (!target) return
    setSubmitting(true)
    try {
      const { deployRun, migrationWarning } = await api.rollback(target.name)
      toast.warning(`Rolling back to ${target.version}`, { description: migrationWarning })
      setTarget(null)
      onStarted(deployRun, migrationWarning)
    } catch (error) {
      toast.error("Could not start the rollback", { description: error instanceof Error ? error.message : String(error) })
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>Installed releases on disk</CardTitle>
        <CardDescription>The last 5 are kept. current and previous are never pruned.</CardDescription>
      </CardHeader>
      <CardContent className="px-0">
        {installed.length === 0 ? (
          <p className="px-4 text-sm text-muted-foreground">No releases installed under the releases directory.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Release</TableHead>
                <TableHead>Version</TableHead>
                <TableHead>Path</TableHead>
                <TableHead className="pr-4 text-right">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {installed.map((release) => (
                <TableRow key={release.name}>
                  <TableCell className="pl-4">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs">{release.name}</span>
                      {release.current ? <Badge variant="success">current</Badge> : null}
                      {release.previous ? <Badge variant="secondary">previous</Badge> : null}
                    </div>
                  </TableCell>
                  <TableCell className="font-medium">{release.version}</TableCell>
                  <TableCell className="max-w-72 truncate font-mono text-xs text-muted-foreground" title={release.path}>
                    {release.path}
                  </TableCell>
                  <TableCell className="pr-4 text-right">
                    {release.current ? null : (
                      <Button size="xs" variant="outline" disabled={busy} onClick={() => setTarget(release)}>
                        <HugeiconsIcon icon={ArrowTurnBackwardIcon} strokeWidth={2} data-icon="inline-start" />
                        Rollback
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
      <CardFooter className="text-xs text-muted-foreground">Rollback flips the current symlink and restarts ponder-chat. It does not touch the database.</CardFooter>
      <AlertDialog open={target !== null} onOpenChange={(open) => (open ? undefined : setTarget(null))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Roll back to {target?.version}?</AlertDialogTitle>
            <AlertDialogDescription>
              This switches the live code from {data.currentVersion || "the current release"} to {target?.name}. In-flight replies are drained first.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Alert variant="destructive">
            <HugeiconsIcon icon={Alert02Icon} strokeWidth={2} />
            <AlertTitle>Database migrations are forward-only</AlertTitle>
            <AlertDescription>
              If a newer release migrated the schema, the old code will run against the newer schema. For a full rollback, restore the pre-update
              backup (a manual pg_dump tagged pre-update-…) listed under Backups.
            </AlertDescription>
          </Alert>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button variant="destructive" disabled={submitting} onClick={() => void rollback()}>
              {submitting ? <Spinner data-icon="inline-start" /> : <HugeiconsIcon icon={ArrowTurnBackwardIcon} strokeWidth={2} data-icon="inline-start" />}
              Roll back
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  )
}

function DeployHistory({ runs, now, onOpen }: { runs: DeployRun[]; now: number; onOpen: (run: DeployRun) => void }) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>Deploy history</CardTitle>
        <CardDescription>Deploys, rollbacks and console self-updates.</CardDescription>
      </CardHeader>
      <CardContent className="px-0">
        {runs.length === 0 ? (
          <p className="px-4 text-sm text-muted-foreground">No deploys yet.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Started</TableHead>
                <TableHead>Target</TableHead>
                <TableHead>Version</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Actor</TableHead>
                <TableHead>Pre-backup</TableHead>
                <TableHead>Took</TableHead>
                <TableHead className="pr-4 text-right">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {runs.map((run) => (
                <TableRow key={run.id}>
                  <TableCell className="pl-4 tabular-nums" title={formatDateTime(run.startedAt)}>
                    {formatAge(run.startedAt, now)}
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline">{run.target}</Badge>
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {run.fromVersion ? `${run.fromVersion} → ` : ""}
                    {run.toVersion}
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={isRolledBack(run) ? "rolled_back" : run.status} />
                  </TableCell>
                  <TableCell className="max-w-40 truncate text-xs" title={run.actor}>
                    {run.actor || "—"}
                  </TableCell>
                  <TableCell>{run.preBackupId ? <CopyText value={run.preBackupId} display={run.preBackupId.slice(0, 10)} label="Copied backup id" /> : "—"}</TableCell>
                  <TableCell className="tabular-nums">{formatElapsed(run.startedAt, run.finishedAt, now)}</TableCell>
                  <TableCell className="pr-4 text-right">
                    <Button size="xs" variant="ghost" onClick={() => onOpen(run)}>
                      Steps
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  )
}
