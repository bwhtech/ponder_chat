import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { cn } from "cn"
import { toast } from "sonner"

import { DeployDialog } from "@/components/console/deploy-dialog"
import {
  DeployProgressSheet,
  isRolledBack,
} from "@/components/console/deploy-progress"
import {
  Banner,
  DisclosureButton,
  EmptyState,
  InlineNotice,
  LoadError,
  PageHeader,
  PageSkeleton,
  SectionHeading,
  StaleNotice,
  Surface,
} from "@/components/console/page"
import { ReleaseNotes } from "@/components/console/release-notes"
import { Chip, RunStatus, StatusText } from "@/components/console/status"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useConsole } from "@/hooks/use-console"
import { useNow, useResource } from "@/hooks/use-resource"
import {
  api,
  type DeployRun,
  type GitHubRelease,
  type InstalledRelease,
  type Overview,
  type Releases,
} from "@/lib/api"
import {
  bareVersion,
  formatAge,
  formatAgeLower,
  formatDateTime,
  formatDayTime,
  formatShortDate,
  plural,
  sameVersion,
  stampOf,
} from "@/lib/format"
import { serviceNamed } from "@/lib/health"
import {
  AlertCircleIcon,
  Alert02Icon,
  ArrowRight01Icon,
  LinkSquare02Icon,
  RefreshIcon,
  Rocket01Icon,
  ServerStack01Icon,
} from "@/lib/icons"
import { useQueryParam } from "@/lib/router"

const HEAD = "text-[13px] font-medium text-muted-foreground"

export function ReleasesPage() {
  const [deployTarget, setDeployTarget] = useState<GitHubRelease | null>(null)
  const releases = useResource(api.releases, () =>
    deployTarget ? 3_000 : 20_000
  )
  const deploys = useResource(api.deploys, (data) =>
    (data?.deploys ?? []).some((run) => run.status === "running")
      ? 4_000
      : 30_000
  )
  const { overview, instance } = useConsole()
  const now = useNow()
  const [refreshing, setRefreshing] = useState(false)

  // The opened deploy lives in the URL (?deploy=<id>), so a refresh or a shared link reopens it.
  const [deployId, setDeployId] = useQueryParam("deploy", "")
  const [openedRun, setOpenedRun] = useState<DeployRun | null>(null)
  const [migrationWarning, setMigrationWarning] = useState<string | undefined>(
    undefined
  )

  const showProgress = useCallback(
    (run: DeployRun, warning?: string) => {
      setOpenedRun(run)
      setMigrationWarning(warning)
      setDeployId(run.id)
    },
    [setDeployId]
  )

  const refreshAll = useCallback(async () => {
    setRefreshing(true)
    try {
      await Promise.all([
        releases.refresh(),
        deploys.refresh(),
        overview.refresh(),
      ])
    } finally {
      setRefreshing(false)
    }
  }, [releases, deploys, overview])

  const onDeployFinished = useCallback(
    (run: DeployRun) => {
      if (run.status === "ok") {
        // Self-update restarts the console right after finishing; waitForRestart owns its toast.
        if (run.target !== "ponder-ops")
          toast.success(`${bareVersion(run.toVersion)} is live`)
      } else if (isRolledBack(run)) {
        toast.error(`Deploy of ${bareVersion(run.toVersion)} rolled back`, {
          description: run.error,
        })
      } else {
        toast.error(
          `${run.target === "ponder-ops" ? "Console update" : `Deploy of ${bareVersion(run.toVersion)}`} failed`,
          {
            description: run.error,
          }
        )
      }
      void refreshAll()
    },
    [refreshAll]
  )

  const runs = deploys.data?.deploys ?? []
  const runningDeploy = runs.find((run) => run.status === "running")
  // Until the deploy list loads, ponder-ops may be mid-deploy: keep Deploy and Roll back off.
  const concurrencyUnknown = deploys.data === null
  const busy = concurrencyUnknown || runningDeploy !== undefined
  const data = releases.data
  const progressRun = deployId
    ? openedRun?.id === deployId
      ? openedRun
      : (runs.find((run) => run.id === deployId) ?? openedRun)
    : openedRun
  const chatStopped = overview.data ? chatServiceStopped(overview.data) : null

  return (
    <div className="space-y-8">
      <PageHeader
        title="Releases"
        description="Deploy GitHub releases with drain, pre-update backup, and rollback."
        actions={
          runningDeploy ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => showProgress(runningDeploy)}
            >
              <Spinner data-icon="inline-start" />
              Deploy in progress
            </Button>
          ) : null
        }
      />
      {data ? (
        <>
          <StaleNotice resource={releases} />
          <section className="space-y-4">
            <LiveRelease
              data={data}
              runs={runs}
              chatStopped={chatStopped}
              now={now}
            />
            <SelfUpdate
              data={data}
              currentOpsVersion={overview.data?.versions.ponderOps ?? ""}
              busy={busy}
              onStarted={(run) => showProgress(run)}
            />
          </section>
          <AvailableReleases
            data={data}
            repo={instance.data?.config.github.repo ?? ""}
            now={now}
            busy={busy}
            busyReason={
              concurrencyUnknown
                ? "Waiting for the deploy history to load"
                : runningDeploy
                  ? "A deploy is running"
                  : undefined
            }
            refreshing={refreshing}
            onRefresh={() => void refreshAll()}
            onDeploy={setDeployTarget}
          />
          <InstalledReleases data={data} busy={busy} onStarted={showProgress} />
        </>
      ) : releases.error ? (
        <LoadError
          thing="Releases"
          error={releases.error}
          onRetry={() => void releases.refresh()}
        />
      ) : (
        <PageSkeleton blocks={2} strip={0} />
      )}
      {data || deploys.data || deploys.error ? (
        <DeployHistory
          runs={runs}
          error={deploys.data === null ? deploys.error : null}
          onRetry={() => deploys.refresh()}
          now={now}
          onOpen={(run) => showProgress(run)}
        />
      ) : null}

      <DeployDialog
        release={deployTarget}
        currentVersion={data?.currentVersion ?? ""}
        activeRuns={data && data.ponderReachable ? data.activeRuns : null}
        reachable={data?.ponderReachable ?? false}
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
        open={deployId !== "" && progressRun !== null}
        onOpenChange={(open) => {
          if (!open) setDeployId(null)
        }}
        onFinished={onDeployFinished}
        migrationWarning={migrationWarning}
      />
    </div>
  )
}

/** true when systemd reports ponder-chat inactive; null when the service state is unknown. */
function chatServiceStopped(overview: Overview): boolean | null {
  const service = serviceNamed(overview, "ponder-chat")
  return service ? !service.active : null
}

/** The tag for the installed release: green "Live" only while Ponder Chat answers. */
function CurrentTag({ reachable }: { reachable: boolean }) {
  return reachable ? <Chip tone="success">Live</Chip> : <Chip>Current</Chip>
}

/** One compact row: the live version and the state of in-flight replies. */
function LiveRelease({
  data,
  runs,
  chatStopped,
  now,
}: {
  data: Releases
  runs: DeployRun[]
  chatStopped: boolean | null
  now: number
}) {
  const kept = (data.installed ?? []).length
  const deployed = runs.find(
    (run) =>
      run.status === "ok" &&
      run.target !== "ponder-ops" &&
      sameVersion(run.toVersion, data.currentVersion)
  )
  const meta = [
    deployed
      ? `Deployed ${formatAgeLower(deployed.finishedAt ?? deployed.startedAt, now)}`
      : null,
    kept > 0 ? `${kept} kept on disk` : null,
  ]
    .filter(Boolean)
    .join(" · ")

  let replies: ReactNode
  if (!data.ponderReachable)
    replies = (
      <span className="text-muted-foreground">Active replies unavailable</span>
    )
  else if (data.draining)
    replies = (
      <StatusText tone="warning" pulse>
        Draining
      </StatusText>
    )
  else if (data.activeRuns === null)
    replies = (
      <span className="text-muted-foreground">Active replies unavailable</span>
    )
  else
    replies = (
      <span className="text-muted-foreground tabular-nums">
        {plural(data.activeRuns, "active reply", "active replies")}
      </span>
    )

  return (
    <Surface className="flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        {data.currentVersion ? (
          <>
            <span className="font-mono text-base font-semibold">
              {data.currentVersion}
            </span>
            <CurrentTag reachable={data.ponderReachable} />
            {data.ponderReachable ? null : (
              <StatusText
                tone={chatStopped === null ? "warning" : "destructive"}
                className="text-[13px]"
              >
                {chatStopped === true
                  ? "Stopped"
                  : chatStopped === false
                    ? "Not responding"
                    : "Status unknown"}
              </StatusText>
            )}
          </>
        ) : (
          <span className="text-sm font-medium">No release is live yet</span>
        )}
        {meta ? (
          <span className="text-[13px] text-muted-foreground">{meta}</span>
        ) : null}
      </div>
      <div className="shrink-0 text-[13px]">{replies}</div>
    </Surface>
  )
}

/** A quiet banner for a newer ponder-ops (ops/v*) release, with a confirm dialog and restart detection. */
function SelfUpdate({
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
  const [notes, setNotes] = useState(false)
  const [phase, setPhase] = useState<"idle" | "starting" | "restarting">("idle")
  const cancelled = useRef(false)

  useEffect(() => {
    cancelled.current = false
    return () => {
      cancelled.current = true
    }
  }, [])

  if (!latest || !currentOpsVersion || !latest.hasAsset) return null
  const currentVersion = bareVersion(currentOpsVersion)
  const latestVersion = bareVersion(latest.version || latest.tag)
  if (!latestVersion || sameVersion(latestVersion, currentVersion)) return null

  const waitForRestart = async () => {
    setPhase("restarting")
    const toastId = toast.loading("The console is restarting…", {
      description: "This page reconnects when the new binary is up.",
    })
    const deadline = Date.now() + 120_000
    while (!cancelled.current && Date.now() < deadline) {
      await new Promise((resolve) => window.setTimeout(resolve, 2_000))
      try {
        const health = await api.healthz()
        if (
          health.ok &&
          health.version &&
          !sameVersion(health.version, currentVersion)
        ) {
          toast.success(`Console updated to ${bareVersion(health.version)}`, {
            id: toastId,
            description: "Reloading…",
          })
          window.setTimeout(() => window.location.reload(), 1_000)
          return
        }
      } catch {
        // Expected while the process restarts.
      }
    }
    toast.error("The console did not come back with a new version", {
      id: toastId,
      description:
        "Check the ponder-ops unit in Logs. systemd keeps the previous binary as ponder-ops.prev.",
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
      toast.error("Could not start the console update", {
        description: error instanceof Error ? error.message : String(error),
      })
      setPhase("idle")
    }
  }

  return (
    <div className="space-y-3">
      <Banner
        tone="neutral"
        icon={ServerStack01Icon}
        title="Console update available"
        body={
          <span>
            ponder-ops <span className="font-mono">{currentVersion}</span> →{" "}
            <span className="font-mono">{latestVersion}</span>. The console
            restarts for a moment; Ponder Chat is not touched.
            {latest.body ? (
              <>
                {" "}
                <DisclosureButton
                  open={notes}
                  onToggle={() => setNotes((value) => !value)}
                  className="align-middle"
                >
                  Release notes
                </DisclosureButton>
              </>
            ) : null}
          </span>
        }
        action={
          <Button
            size="sm"
            disabled={busy || phase !== "idle"}
            onClick={() => setConfirming(true)}
          >
            {phase === "idle" ? null : <Spinner data-icon="inline-start" />}
            {phase === "restarting" ? "Reconnecting…" : "Update console"}
          </Button>
        }
      />
      {notes && latest.body ? (
        <Surface className="px-4 py-3">
          <ReleaseNotes body={latest.body} />
        </Surface>
      ) : null}
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Update the console to {latestVersion}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              ponder-ops downloads and verifies the new binary, keeps the
              current one as ponder-ops.prev, and exits so systemd starts the
              new one. This page reconnects by itself.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button disabled={phase !== "idle"} onClick={() => void start()}>
              {phase === "starting" ? (
                <Spinner data-icon="inline-start" />
              ) : null}
              Update console
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function AvailableReleases({
  data,
  repo,
  now,
  busy,
  busyReason,
  refreshing,
  onRefresh,
  onDeploy,
}: {
  data: Releases
  repo: string
  now: number
  busy: boolean
  busyReason?: string
  refreshing: boolean
  onRefresh: () => void
  onDeploy: (release: GitHubRelease) => void
}) {
  const releases = data.ponderReleases ?? []
  const [expanded, setExpanded] = useState<string | null>(null)
  const notesId = useId()
  const failed = data.githubAuthFailed || Boolean(data.githubError)
  const showingCached = failed && releases.length > 0
  const syncedLabel = data.githubSyncedAt
    ? formatAgeLower(data.githubSyncedAt, now)
    : null
  const liveIndex = releases.findIndex((release) =>
    sameVersion(release.tag, data.currentVersion)
  )
  const newest = releases.find(
    (release) =>
      !sameVersion(release.tag, data.currentVersion) && release.hasAsset
  )

  return (
    <section>
      <SectionHeading
        title="Available"
        subtitle={
          showingCached
            ? syncedLabel
              ? `Showing releases synced ${syncedLabel}`
              : "Showing previously synced releases"
            : releases.length > 0
              ? "Ponder Chat releases on GitHub"
              : undefined
        }
        action={
          // The failed and empty states carry their own "Try again" / "Check again".
          !failed && releases.length > 0 ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={refreshing}
              onClick={onRefresh}
              className="text-muted-foreground hover:text-foreground"
            >
              <HugeiconsIcon
                icon={RefreshIcon}
                strokeWidth={2}
                data-icon="inline-start"
                className={cn(
                  refreshing && "animate-spin motion-reduce:animate-none"
                )}
              />
              {refreshing ? "Checking…" : "Check GitHub"}
            </Button>
          ) : null
        }
      />
      <div className="space-y-3">
        {failed ? (
          <InlineNotice
            icon={Alert02Icon}
            tone="warning"
            title={
              showingCached
                ? "Could not refresh GitHub releases"
                : "Could not check GitHub releases"
            }
            body={
              <>
                {data.githubAuthFailed
                  ? "GitHub rejected the token. Update github.token in config.toml, then try again."
                  : (data.githubError ?? "GitHub did not answer.")}
                {showingCached ? (
                  <>
                    {" "}
                    Showing previously synced releases
                    {syncedLabel ? (
                      <>
                        {" "}
                        from{" "}
                        <span
                          title={formatDateTime(data.githubSyncedAt)}
                          className="tabular-nums"
                        >
                          {syncedLabel}
                        </span>
                      </>
                    ) : null}
                    . You can still deploy from this list.
                  </>
                ) : null}
              </>
            }
            action={
              <Button
                size="sm"
                variant="outline"
                disabled={refreshing}
                onClick={onRefresh}
              >
                {refreshing ? <Spinner data-icon="inline-start" /> : null}
                Try again
              </Button>
            }
          />
        ) : null}
        {releases.length > 0 ? (
          <Surface className="divide-y">
            {releases.map((release, index) => {
              const current = sameVersion(release.tag, data.currentVersion)
              const olderThanLive = liveIndex !== -1 && index > liveIndex
              const open = expanded === release.tag
              const id = `${notesId}-${release.tag}`
              return (
                <div key={release.tag}>
                  <div className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-4">
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="font-mono text-sm font-semibold">
                        {release.tag}
                      </span>
                      {current ? (
                        <CurrentTag reachable={data.ponderReachable} />
                      ) : null}
                      {release.prerelease ? (
                        <span className="text-[13px] text-muted-foreground">
                          Pre-release
                        </span>
                      ) : null}
                      {release.name && release.name !== release.tag ? (
                        <span className="min-w-0 truncate text-[13px] text-muted-foreground">
                          {release.name}
                        </span>
                      ) : null}
                      <span
                        className="text-[13px] text-muted-foreground tabular-nums"
                        title={formatDateTime(release.publishedAt)}
                      >
                        {formatShortDate(release.publishedAt)}
                      </span>
                      {!release.hasAsset ? (
                        <StatusText tone="warning" className="text-[13px]">
                          No tarball
                        </StatusText>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {release.body ? (
                        <DisclosureButton
                          open={open}
                          onToggle={() =>
                            setExpanded(open ? null : release.tag)
                          }
                          controls={id}
                          className="mr-1"
                        >
                          Release notes
                        </DisclosureButton>
                      ) : null}
                      {release.url ? (
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                aria-label={`Open ${release.tag} on GitHub`}
                                nativeButton={false}
                                render={
                                  <a
                                    href={release.url}
                                    target="_blank"
                                    rel="noreferrer"
                                  />
                                }
                              >
                                <HugeiconsIcon
                                  icon={LinkSquare02Icon}
                                  strokeWidth={2}
                                />
                              </Button>
                            }
                          />
                          <TooltipContent>Open on GitHub</TooltipContent>
                        </Tooltip>
                      ) : null}
                      {current || olderThanLive
                        ? null
                        : (() => {
                            const disabledReason = busy
                              ? busyReason
                              : !release.hasAsset
                                ? "This release has no tarball asset"
                                : undefined
                            const deployButton = (
                              <Button
                                size="sm"
                                variant={
                                  release === newest ? "default" : "outline"
                                }
                                disabled={disabledReason !== undefined}
                                onClick={() => onDeploy(release)}
                              >
                                Deploy
                              </Button>
                            )
                            return disabledReason ? (
                              <Tooltip>
                                <TooltipTrigger
                                  render={
                                    <span
                                      tabIndex={0}
                                      className="inline-flex rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                                    />
                                  }
                                >
                                  {deployButton}
                                  <span className="sr-only">
                                    {" "}
                                    (disabled: {disabledReason})
                                  </span>
                                </TooltipTrigger>
                                <TooltipContent>
                                  {disabledReason}
                                </TooltipContent>
                              </Tooltip>
                            ) : (
                              deployButton
                            )
                          })()}
                    </div>
                  </div>
                  {open ? (
                    <div id={id} className="border-t bg-muted/30 px-4 py-3">
                      <ReleaseNotes body={release.body} />
                    </div>
                  ) : null}
                </div>
              )
            })}
          </Surface>
        ) : !failed ? (
          <InlineNotice
            icon={Rocket01Icon}
            title="No releases found on GitHub"
            body={
              <>
                A release needs a <span className="font-mono">v*</span> tag with
                a packaged tarball asset. Private repositories also need{" "}
                <span className="font-mono">github.token</span> in config.toml.
              </>
            }
            action={
              <div className="flex flex-wrap items-center gap-2">
                {repo ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="max-sm:-ml-2.5"
                    nativeButton={false}
                    render={
                      <a
                        href={`https://github.com/${repo}/releases`}
                        target="_blank"
                        rel="noreferrer"
                      />
                    }
                  >
                    Open on GitHub
                    <HugeiconsIcon
                      icon={LinkSquare02Icon}
                      strokeWidth={2}
                      data-icon="inline-end"
                    />
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={refreshing}
                  onClick={onRefresh}
                >
                  {refreshing ? <Spinner data-icon="inline-start" /> : null}
                  Check again
                </Button>
              </div>
            }
          />
        ) : null}
      </div>
    </section>
  )
}

function InstalledReleases({
  data,
  busy,
  onStarted,
}: {
  data: Releases
  busy: boolean
  onStarted: (run: DeployRun, warning?: string) => void
}) {
  const installed = data.installed ?? []
  const [target, setTarget] = useState<InstalledRelease | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const rollback = async () => {
    if (!target) return
    setSubmitting(true)
    try {
      const { deployRun, migrationWarning } = await api.rollback(target.name)
      toast.warning(`Rolling back to ${target.version}`, {
        description: migrationWarning,
      })
      setTarget(null)
      onStarted(deployRun, migrationWarning)
    } catch (error) {
      toast.error("Could not start the rollback", {
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <section>
      <SectionHeading
        title="Installed"
        subtitle="Last 5 releases are kept on disk"
      />
      <Surface>
        {installed.length === 0 ? (
          <EmptyState
            icon={ServerStack01Icon}
            title="No releases installed yet"
            body="Deploy a release to install it here."
            className="py-8"
          />
        ) : (
          <Table>
            <TableHeader className="hidden sm:table-header-group">
              <TableRow className="hover:bg-transparent">
                <TableHead className={cn(HEAD, "pl-4 sm:w-64")}>
                  Version
                </TableHead>
                <TableHead className={cn(HEAD, "hidden sm:table-cell")}>
                  Installed
                </TableHead>
                <TableHead className="pr-4 text-right">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {installed.map((release) => (
                <TableRow key={release.name}>
                  <TableCell className="py-2 pl-4">
                    <div className="flex items-center gap-2.5">
                      <span className="font-mono text-[13px] font-medium">
                        {release.version}
                      </span>
                      {release.current ? (
                        <CurrentTag reachable={data.ponderReachable} />
                      ) : null}
                      {release.previous ? (
                        <span className="text-[13px] text-muted-foreground">
                          Previous
                        </span>
                      ) : null}
                    </div>
                    <BuildStamp
                      release={release}
                      prefix="Installed "
                      className="mt-0.5 text-xs sm:hidden"
                    />
                  </TableCell>
                  <TableCell className="hidden sm:table-cell">
                    <BuildStamp release={release} className="text-[13px]" />
                  </TableCell>
                  <TableCell className="pr-4 text-right">
                    {release.current ? null : busy ? (
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <span
                              tabIndex={0}
                              className="inline-flex rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                            />
                          }
                        >
                          <Button size="xs" variant="outline" disabled>
                            Roll back
                          </Button>
                          <span className="sr-only">
                            {" "}
                            (disabled: Wait for the running deploy to finish)
                          </span>
                        </TooltipTrigger>
                        <TooltipContent>
                          Wait for the running deploy to finish
                        </TooltipContent>
                      </Tooltip>
                    ) : (
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => setTarget(release)}
                      >
                        Roll back
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Surface>
      <p className="mt-3 text-[13px] text-muted-foreground">
        Rolling back switches the active release and service config without
        altering the database.
      </p>
      <AlertDialog
        open={target !== null}
        onOpenChange={(open) => (open ? undefined : setTarget(null))}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Roll back to {target?.version}?</AlertDialogTitle>
            <AlertDialogDescription>
              This switches the live code from{" "}
              {data.currentVersion ? (
                <span className="font-mono">
                  {bareVersion(data.currentVersion)}
                </span>
              ) : (
                "the current release"
              )}{" "}
              to <span className="font-mono">{target?.version}</span>. In-flight
              replies are drained first.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="rounded-lg border border-warning/30 bg-warning/[0.05] px-3 py-2.5 text-[13px]">
            <p className="font-medium text-foreground">
              Database migrations are forward-only
            </p>
            <p className="mt-0.5 text-muted-foreground">
              If a newer release migrated the schema, the old code runs against
              the newer schema. For a full rollback, restore the pre-update
              backup listed under Backups.
            </p>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={submitting}
              onClick={() => void rollback()}
            >
              {submitting ? <Spinner data-icon="inline-start" /> : null}
              Roll back
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}

function targetLabel(target: string): string {
  return target === "ponder-ops"
    ? "Console"
    : target === "ponder-chat"
      ? "Ponder Chat"
      : target
}

/**
 * "6 Dec, 14:30", read from the release directory's UTC stamp; the full name and path on hover.
 * Phones have no "Installed" column header, so they pass the prefix.
 */
function BuildStamp({
  release,
  prefix = "",
  className,
}: {
  release: InstalledRelease
  prefix?: string
  className?: string
}) {
  const stamp = stampOf(release.name)
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            tabIndex={0}
            className={cn(
              "block w-fit rounded-sm text-muted-foreground tabular-nums outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
              className
            )}
          />
        }
      >
        {stamp !== null ? `${prefix}${formatDayTime(stamp)}` : release.name}
      </TooltipTrigger>
      <TooltipContent className="flex-col items-start gap-0.5 font-mono">
        <span>{release.name}</span>
        <span className="opacity-70">{release.path}</span>
      </TooltipContent>
    </Tooltip>
  )
}

function DeployHistory({
  runs,
  error,
  onRetry,
  now,
  onOpen,
}: {
  runs: DeployRun[]
  error: Error | null
  onRetry: () => Promise<void>
  now: number
  onOpen: (run: DeployRun) => void
}) {
  const [retrying, setRetrying] = useState(false)
  const retry = async () => {
    setRetrying(true)
    try {
      await onRetry()
    } finally {
      setRetrying(false)
    }
  }
  return (
    <section>
      <SectionHeading title="Deploy history" />
      <Surface>
        {error ? (
          <EmptyState
            alert
            icon={AlertCircleIcon}
            title="Deploy history could not load"
            body={`${error.message}. Deploy and Roll back stay off until ponder-ops confirms no deploy is running.`}
            className="py-8"
            action={
              <Button
                size="sm"
                variant="outline"
                disabled={retrying}
                onClick={() => void retry()}
              >
                {retrying ? <Spinner data-icon="inline-start" /> : null}
                Try again
              </Button>
            }
          />
        ) : runs.length === 0 ? (
          <EmptyState
            title="No deploys yet"
            body="Deploys, rollbacks and console updates appear here."
            className="py-8"
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className={cn(HEAD, "pl-4")}>When</TableHead>
                <TableHead className={HEAD}>Change</TableHead>
                <TableHead className={cn(HEAD, "hidden sm:table-cell")}>
                  Target
                </TableHead>
                <TableHead className={HEAD}>Status</TableHead>
                <TableHead className={cn(HEAD, "hidden md:table-cell")}>
                  Actor
                </TableHead>
                <TableHead className="w-8 pr-3">
                  <span className="sr-only">Open</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {runs.map((run) => {
                const status = isRolledBack(run) ? "rolled_back" : run.status
                return (
                  <TableRow
                    key={run.id}
                    className="cursor-pointer"
                    onClick={() => onOpen(run)}
                  >
                    <TableCell
                      className="pl-4 text-[13px] tabular-nums"
                      title={formatDateTime(run.startedAt)}
                    >
                      {formatAge(run.startedAt, now)}
                    </TableCell>
                    <TableCell className="font-mono text-[13px]">
                      {run.fromVersion ? (
                        <span className="text-muted-foreground">
                          {run.fromVersion} →{" "}
                        </span>
                      ) : null}
                      {run.toVersion}
                    </TableCell>
                    <TableCell className="hidden text-[13px] sm:table-cell">
                      {targetLabel(run.target)}
                    </TableCell>
                    <TableCell className="text-[13px]">
                      <RunStatus status={status} />
                    </TableCell>
                    <TableCell
                      className="hidden max-w-44 truncate text-[13px] text-muted-foreground md:table-cell"
                      title={run.actor}
                    >
                      {run.actor || "—"}
                    </TableCell>
                    <TableCell className="pr-3 text-right">
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`Inspect deploy of ${run.toVersion} (${status.replace("_", " ")}), ${formatDateTime(run.startedAt)}`}
                        onClick={(event) => {
                          event.stopPropagation()
                          onOpen(run)
                        }}
                      >
                        <HugeiconsIcon
                          icon={ArrowRight01Icon}
                          strokeWidth={2}
                          className="size-4 text-muted-foreground"
                        />
                      </Button>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        )}
      </Surface>
    </section>
  )
}
