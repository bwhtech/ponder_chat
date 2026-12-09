import { useEffect, useId, useState, type ReactNode } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { cn } from "cn"

import { AppLink, ButtonLink, TextLink } from "@/components/console/app-link"
import {
  Banner,
  Chevron,
  DisclosureButton,
  EmptyState,
  LoadError,
  OverviewSkeleton,
  PageHeader,
  SectionHeading,
  StaleNotice,
  StatCell,
  StatStrip,
  Surface,
  SurfaceTitle,
} from "@/components/console/page"
import { StatusText, type Tone } from "@/components/console/status"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useConsole } from "@/hooks/use-console"
import { useNow, useResource, type Resource } from "@/hooks/use-resource"
import {
  api,
  type Overview,
  type SentinelCheck,
  type SentinelEvent,
  type ServiceState,
} from "@/lib/api"
import {
  ageSeconds,
  checkLabel,
  checkUnit,
  cleanCheckMessage,
  formatAge,
  formatAgeLower,
  formatBytes,
  formatDateTime,
  formatDuration,
  formatElapsed,
  formatPercent,
  plural,
} from "@/lib/format"
import {
  healthOf,
  OPTIONAL_SERVICES,
  serviceNamed,
  type Health,
} from "@/lib/health"
import {
  AlertCircleIcon,
  Alert02Icon,
  CheckmarkCircle02Icon,
  InformationCircleIcon,
  Notification01Icon,
} from "@/lib/icons"
import { isLogUnit, logsHref, type LogUnit } from "@/lib/logs"

const SERVICES = ["ponder-chat", "postgresql", "caddy", "jaeger"]

/** A restore test runs weekly; past 8 days without a good one, it is overdue (matches the sentinel). */
const RESTORE_OVERDUE_SECONDS = 8 * 86_400

/** How a failing check's row link names its unit ("View Caddy logs"). */
const LOG_LINK_NAME: Record<LogUnit, string> = {
  "ponder-chat": "ponder-chat",
  "ponder-ops": "ponder-ops",
  caddy: "Caddy",
  postgresql: "PostgreSQL",
}

/** The newest checkedAt in a list of checks, as epoch ms (0 when none). */
function newestCheck(checks: SentinelCheck[] | null | undefined): number {
  let newest = 0
  for (const check of checks ?? []) {
    const at = Date.parse(check.checkedAt)
    if (Number.isFinite(at) && at > newest) newest = at
  }
  return newest
}

/**
 * The fresher of the two copies of the sentinel checks. The events feed polls
 * faster, but a failed refresh leaves its old copy cached: it must never
 * override a newer reading that came with the overview.
 */
function freshestChecks(
  overview: SentinelCheck[] | null | undefined,
  events: SentinelCheck[] | null | undefined
): SentinelCheck[] {
  if (!events || events.length === 0) return overview ?? []
  if (!overview || overview.length === 0) return events
  return newestCheck(events) >= newestCheck(overview) ? events : overview
}

type Alerting = {
  /** null while the config has not loaded. */
  notifyConfigured: boolean | null
  backupMaxAgeHours: number
}

export function OverviewPage() {
  const { overview, instance } = useConsole()
  const events = useResource(api.sentinelEvents, 30_000)
  // Only to tell "up to date" from "not checked", and the installed version while the app is down.
  const releases = useResource(api.releases, 300_000)
  const now = useNow()
  const data = overview.data
  const loaded = data !== null

  // Arriving from the status bar's "3 issues" link (/#health-checks).
  useEffect(() => {
    if (!loaded || window.location.hash !== "#health-checks") return
    document.getElementById("health-checks")?.scrollIntoView({ block: "start" })
  }, [loaded])

  const config = instance.data?.config
  const alerting: Alerting = {
    notifyConfigured: config ? config.sentinel.notifyConfigured : null,
    backupMaxAgeHours: config?.sentinel.backupMaxAgeHours || 26,
  }

  return (
    <div className="space-y-8">
      <PageHeader
        title="Overview"
        description={
          data?.instance.domain
            ? `Live health of ${data.instance.domain}`
            : "Live health of this Ponder Chat instance"
        }
      />
      {data ? (
        <>
          <StaleNotice resource={overview} />
          <Content
            data={data}
            health={healthOf(data)}
            checks={freshestChecks(data.checks, events.data?.checks)}
            events={events}
            installedVersion={releases.data?.currentVersion ?? ""}
            githubChecked={
              releases.data !== null &&
              !releases.data.githubError &&
              !releases.data.githubAuthFailed
            }
            alerting={alerting}
            now={now}
          />
        </>
      ) : overview.error ? (
        <LoadError
          thing="Overview"
          error={overview.error}
          onRetry={() => void overview.refresh()}
        />
      ) : (
        <OverviewSkeleton />
      )}
    </div>
  )
}

function Content({
  data,
  health,
  checks,
  events,
  installedVersion,
  githubChecked,
  alerting,
  now,
}: {
  data: Overview
  health: Health
  checks: SentinelCheck[]
  events: Resource<{
    events: SentinelEvent[] | null
    checks: SentinelCheck[] | null
  }>
  installedVersion: string
  githubChecked: boolean
  alerting: Alerting
  now: number
}) {
  return (
    <>
      <IncidentBanner data={data} checks={checks} />
      <SummaryStrip
        data={data}
        health={health}
        checks={checks}
        installedVersion={installedVersion}
        githubChecked={githubChecked}
        alerting={alerting}
        now={now}
      />
      <HealthChecks
        checks={checks}
        notifyConfigured={alerting.notifyConfigured}
        bannerLogsUnit={bannerLogsUnit(data)}
        now={now}
      />
      <RecentAlerts events={events} now={now} />
      <div className="grid items-stretch gap-4 lg:grid-cols-2">
        <Services data={data} health={health} />
        <HostResources data={data} />
      </div>
    </>
  )
}

/** The ponder-chat unit's state as the incident banner and stat strip read it. */
type ChatState = "running" | "stopped" | "unresponsive" | "unknown"

function chatState(data: Overview): ChatState {
  const service = serviceNamed(data, "ponder-chat")
  if (service && !service.active) return "stopped"
  if (data.ponder.reachable) return "running"
  return service?.active ? "unresponsive" : "unknown"
}

/** The unit whose logs the incident banner already links to, if any. */
function bannerLogsUnit(data: Overview): LogUnit | null {
  return chatState(data) === "running" ? null : "ponder-chat"
}

function scrollToChecks() {
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches
  document
    .getElementById("health-checks")
    ?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" })
}

/** One root-cause banner, only when something needs the operator. */
function IncidentBanner({
  data,
  checks,
}: {
  data: Overview
  checks: SentinelCheck[]
}) {
  const state = chatState(data)
  const viewLogs = (
    <ButtonLink href={logsHref("ponder-chat")}>View logs</ButtonLink>
  )

  if (state === "stopped") {
    return (
      <Banner
        icon={AlertCircleIcon}
        title="Ponder Chat is stopped"
        body="Chat replies and app probes are unavailable until the service starts."
        action={viewLogs}
      />
    )
  }
  if (state === "unresponsive") {
    return (
      <Banner
        icon={AlertCircleIcon}
        title="Ponder Chat is not responding"
        body="The service is running, but its internal health endpoint did not answer."
        action={viewLogs}
      />
    )
  }
  if (state === "unknown") {
    return (
      <Banner
        icon={Alert02Icon}
        tone="warning"
        title="Ponder Chat status unknown"
        body="ponder-ops could not read the ponder-chat service, and the app did not answer."
        action={viewLogs}
      />
    )
  }
  const failing = checks.filter((check) => check.status === "failing")
  if (failing.length === 0) return null
  return (
    <Banner
      icon={Alert02Icon}
      tone="warning"
      title={
        failing.length === 1
          ? "1 check needs attention"
          : `${failing.length} checks need attention`
      }
      body={failing.map((check) => checkLabel(check.checkKey)).join(" · ")}
      action={
        <Button size="sm" variant="outline" onClick={scrollToChecks}>
          Review checks
        </Button>
      }
    />
  )
}

function SummaryStrip({
  data,
  health,
  checks,
  installedVersion,
  githubChecked,
  alerting,
  now,
}: {
  data: Overview
  health: Health
  checks: SentinelCheck[]
  installedVersion: string
  githubChecked: boolean
  alerting: Alerting
  now: number
}) {
  const { ponder, versions } = data
  const state = chatState(data)
  const running = state === "running"
  const version = versions.ponderChat || installedVersion

  const backup = data.latestBackup
  const backupAt = backup?.finishedAt ?? backup?.startedAt
  const backupAge = ageSeconds(backupAt, now)
  const maxAge = alerting.backupMaxAgeHours * 3_600
  const backupTone: Tone =
    backupAge === null
      ? "muted"
      : backupAge > 2 * maxAge
        ? "destructive"
        : backupAge > maxAge
          ? "warning"
          : "success"

  const restore = data.latestRestoreTest
  const restoreAt = restore?.finishedAt ?? restore?.startedAt
  const restoreAge = ageSeconds(restoreAt, now)
  const restoreOverdue =
    restoreAge !== null && restoreAge > RESTORE_OVERDUE_SECONDS

  const stoppedCheck = checks.find(
    (check) =>
      check.checkKey === "service-ponder-chat" && check.status === "failing"
  )
  const stoppedFor = stoppedCheck?.failingSince
    ? formatElapsed(stoppedCheck.failingSince, null, now)
    : null

  let chatHint: ReactNode
  if (state === "stopped")
    chatHint = (
      <StatusText tone="destructive">
        {stoppedFor ? `Stopped ${stoppedFor}` : "Stopped"}
      </StatusText>
    )
  else if (state === "unresponsive")
    chatHint = <StatusText tone="destructive">Not responding</StatusText>
  else if (state === "unknown")
    chatHint = <StatusText tone="warning">Status unknown</StatusText>
  else if (health.chatUpdate)
    chatHint = (
      <AppLink
        href="/releases"
        className="touch-target inline-flex items-center gap-1.5 rounded-sm font-medium text-warning underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <span
          aria-hidden
          className="inline-flex size-1.5 rounded-full bg-warning"
        />
        Update <span className="font-mono">{health.chatUpdate}</span>
      </AppLink>
    )
  else if (githubChecked)
    chatHint = <StatusText tone="success">Up to date</StatusText>
  else chatHint = <StatusText tone="success">Running</StatusText>

  let repliesValue: ReactNode = <span className="text-muted-foreground">—</span>
  let repliesHint: ReactNode
  if (state === "stopped") repliesHint = "Service stopped"
  else if (!running) repliesHint = "App not answering"
  else if (ponder.activeRuns === null) repliesHint = "Could not count replies"
  else {
    repliesValue = ponder.activeRuns
    repliesHint = health.draining ? (
      <StatusText tone="warning" pulse>
        Draining
      </StatusText>
    ) : ponder.activeRuns > 0 ? (
      <StatusText tone="success" pulse>
        In progress
      </StatusText>
    ) : (
      "None in progress"
    )
  }

  return (
    <StatStrip>
      <StatCell
        label="Ponder Chat"
        value={
          version ? (
            <span className="font-mono text-[15px]">{version}</span>
          ) : (
            <span className="text-muted-foreground">—</span>
          )
        }
        hint={chatHint}
      />
      <StatCell
        label="Active replies"
        value={repliesValue}
        hint={repliesHint}
      />
      <StatCell
        label="Last backup"
        value={
          backup ? (
            <span title={formatDateTime(backupAt)}>
              {formatAge(backupAt, now)}
            </span>
          ) : (
            <span className="text-muted-foreground">Never</span>
          )
        }
        hint={
          !backup ? (
            <StatusText tone="warning">No successful backup yet</StatusText>
          ) : backupTone === "success" ? (
            <StatusText tone="success">OK</StatusText>
          ) : (
            <StatusText tone={backupTone}>Overdue</StatusText>
          )
        }
      />
      <StatCell
        label="Restore test"
        value={
          restore ? (
            <span title={formatDateTime(restoreAt)}>
              Verified {formatAgeLower(restoreAt, now)}
            </span>
          ) : (
            <span className="text-muted-foreground">Not run yet</span>
          )
        }
        hint={
          !restore ? (
            "Restores a backup to prove it works"
          ) : restoreOverdue ? (
            <StatusText tone="warning">Overdue · weekly test missed</StatusText>
          ) : restore.threadsCount !== undefined ? (
            `${plural(restore.threadsCount, "thread")} restored`
          ) : (
            "Restored into a scratch database"
          )
        }
      />
    </StatStrip>
  )
}

/** When ntfy is set up: when the last alert went out. (Without ntfy the column is hidden.) */
function alertLabel(
  check: SentinelCheck,
  notifyConfigured: boolean | null,
  now: number
): string {
  if (!check.lastAlertedAt) return notifyConfigured ? "Not sent yet" : "—"
  return notifyConfigured
    ? `Sent ${formatAgeLower(check.lastAlertedAt, now)}`
    : formatAge(check.lastAlertedAt, now)
}

/** Check · Failing for · Alert; the Alert column drops when alerts are only logged locally. */
function checkGrid(showAlert: boolean): string {
  return showAlert
    ? "sm:grid sm:grid-cols-[minmax(0,1fr)_7rem_8.5rem] sm:items-start sm:gap-x-6"
    : "sm:grid sm:grid-cols-[minmax(0,1fr)_7rem] sm:items-start sm:gap-x-6"
}

function HealthChecks({
  checks,
  notifyConfigured,
  bannerLogsUnit,
  now,
}: {
  checks: SentinelCheck[]
  notifyConfigured: boolean | null
  /** The unit the incident banner links to: rows for it skip their own logs link. */
  bannerLogsUnit: LogUnit | null
  now: number
}) {
  const [showPassing, setShowPassing] = useState(false)
  const passingId = useId()
  const failing = checks
    .filter((check) => check.status === "failing")
    .sort((a, b) => a.checkKey.localeCompare(b.checkKey))
  const passing = checks
    .filter((check) => check.status !== "failing")
    .sort((a, b) => a.checkKey.localeCompare(b.checkKey))

  const subtitle =
    failing.length > 0
      ? `${failing.length} failing · ${passing.length} passing`
      : undefined
  const toggleClass =
    "flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-[13px] transition-colors duration-150 outline-none hover:bg-muted/40 focus-visible:bg-muted/50 motion-reduce:transition-none max-sm:min-h-11"

  const showAlert = notifyConfigured !== false
  const lastChecked = checks.reduce<string | undefined>(
    (latest, check) =>
      !latest || check.checkedAt > latest ? check.checkedAt : latest,
    undefined
  )

  return (
    <section>
      <SectionHeading
        id="health-checks"
        title="Health checks"
        subtitle={subtitle}
      />
      {checks.length === 0 ? (
        <Surface>
          <EmptyState
            icon={CheckmarkCircle02Icon}
            title="No checks have run yet"
            body="The sentinel runs its first checks shortly after ponder-ops starts."
          />
        </Surface>
      ) : (
        <Surface>
          {failing.length > 0 ? (
            <>
              <div
                className={cn(
                  "hidden border-b px-4 py-2 text-[13px] font-medium text-muted-foreground",
                  checkGrid(showAlert)
                )}
                aria-hidden
              >
                <span>Check</span>
                <span>Failing for</span>
                {showAlert ? <span>Alert</span> : null}
              </div>
              <ul className="divide-y">
                {failing.map((check) => (
                  <FailingRow
                    key={check.checkKey}
                    check={check}
                    notifyConfigured={notifyConfigured}
                    bannerLogsUnit={bannerLogsUnit}
                    now={now}
                  />
                ))}
              </ul>
              {notifyConfigured === false ? (
                <p className="flex items-start gap-2 border-t bg-muted/30 px-4 py-2.5 text-[13px] text-muted-foreground">
                  <HugeiconsIcon
                    icon={InformationCircleIcon}
                    strokeWidth={2}
                    aria-hidden
                    className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                  />
                  <span>
                    Alerts are logged locally. Set{" "}
                    <span className="font-mono text-foreground">
                      sentinel.notify_url
                    </span>{" "}
                    in config.toml to send them to ntfy.
                  </span>
                </p>
              ) : null}
            </>
          ) : (
            <button
              type="button"
              aria-expanded={showPassing}
              aria-controls={passingId}
              onClick={() => setShowPassing((value) => !value)}
              className={cn(toggleClass, "min-h-11")}
            >
              <StatusText tone="success" className="font-medium">
                All {plural(passing.length, "check")} passing
              </StatusText>
              <span className="flex items-center gap-2 text-muted-foreground tabular-nums">
                {lastChecked ? (
                  <span title={formatDateTime(lastChecked)}>
                    Checked {formatAgeLower(lastChecked, now)}
                  </span>
                ) : null}
                <Chevron open={showPassing} />
              </span>
            </button>
          )}

          {failing.length === 0 && showPassing ? (
            <ul id={passingId} className="divide-y border-t">
              {passing.map((check) => (
                <PassingRow key={check.checkKey} check={check} now={now} />
              ))}
            </ul>
          ) : null}

          {failing.length > 0 && passing.length > 0 ? (
            <>
              {showPassing ? (
                <ul id={passingId} className="divide-y border-t">
                  {passing.map((check) => (
                    <PassingRow key={check.checkKey} check={check} now={now} />
                  ))}
                </ul>
              ) : null}
              <button
                type="button"
                aria-expanded={showPassing}
                aria-controls={passingId}
                onClick={() => setShowPassing((value) => !value)}
                className={cn(
                  toggleClass,
                  "border-t font-medium text-muted-foreground hover:text-foreground focus-visible:text-foreground"
                )}
              >
                {showPassing
                  ? "Hide passing checks"
                  : `Show ${plural(passing.length, "passing check")}`}
                <Chevron open={showPassing} className="text-current" />
              </button>
            </>
          ) : null}
        </Surface>
      )}
    </section>
  )
}

function FailingRow({
  check,
  notifyConfigured,
  bannerLogsUnit,
  now,
}: {
  check: SentinelCheck
  notifyConfigured: boolean | null
  bannerLogsUnit: LogUnit | null
  now: number
}) {
  const message = cleanCheckMessage(check.message)
  const unit = checkUnit(check.checkKey, check.message)
  // The banner already links to its unit's logs; a row links only to another unit.
  const logsUnit = isLogUnit(unit) && unit !== bannerLogsUnit ? unit : null
  const failingFor = check.failingSince
    ? formatElapsed(check.failingSince, null, now)
    : "—"
  const showAlert = notifyConfigured !== false
  const alert = alertLabel(check, notifyConfigured, now)
  return (
    <li className={cn("flex flex-col gap-0.5 px-4 py-3", checkGrid(showAlert))}>
      <div className="flex min-w-0 flex-col gap-0.5">
        <StatusText tone="destructive" className="text-sm font-medium">
          <span className="text-foreground">{checkLabel(check.checkKey)}</span>
        </StatusText>
        {message || logsUnit ? (
          <p className="pl-3 text-[13px] text-pretty break-words text-muted-foreground">
            {message}
            {logsUnit ? (
              <>
                {message ? " " : null}
                <TextLink
                  href={logsHref(logsUnit)}
                  className="whitespace-nowrap"
                >
                  View {LOG_LINK_NAME[logsUnit]} logs
                </TextLink>
              </>
            ) : null}
          </p>
        ) : null}
        <p className="pl-3 text-[13px] text-muted-foreground tabular-nums sm:hidden">
          Failing {failingFor}
          {showAlert ? ` · ${alert}` : null}
        </p>
      </div>
      <span
        className="hidden text-[13px] tabular-nums sm:block"
        title={formatDateTime(check.failingSince)}
      >
        {failingFor}
      </span>
      {showAlert ? (
        <span
          className="hidden text-[13px] text-foreground tabular-nums sm:block"
          title={
            check.lastAlertedAt
              ? `Last alert sent ${formatDateTime(check.lastAlertedAt)}`
              : undefined
          }
        >
          {alert}
        </span>
      ) : null}
    </li>
  )
}

function PassingRow({ check, now }: { check: SentinelCheck; now: number }) {
  const message = cleanCheckMessage(check.message)
  return (
    <li className="flex items-start justify-between gap-4 px-4 py-2.5">
      <div className="flex min-w-0 flex-col gap-0.5">
        <StatusText tone="success" className="text-[13px] font-medium">
          {checkLabel(check.checkKey)}
        </StatusText>
        {message ? (
          <p className="pl-3 text-[13px] break-words text-muted-foreground">
            {message}
          </p>
        ) : null}
      </div>
      <span
        className="shrink-0 text-[13px] text-muted-foreground tabular-nums"
        title={formatDateTime(check.checkedAt)}
      >
        {formatAge(check.checkedAt, now)}
      </span>
    </li>
  )
}

const EVENT_TYPE: Record<string, { label: string; tone: Tone }> = {
  alert: { label: "Alert", tone: "destructive" },
  repeat: { label: "Repeat alert", tone: "destructive" },
  resolved: { label: "Resolved", tone: "success" },
  resolve: { label: "Resolved", tone: "success" },
  daily_summary: { label: "Daily summary", tone: "muted" },
  test: { label: "Test alert", tone: "muted" },
}

function RecentAlerts({
  events,
  now,
}: {
  events: Resource<{
    events: SentinelEvent[] | null
    checks: SentinelCheck[] | null
  }>
  now: number
}) {
  const [open, setOpen] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const panelId = useId()
  const list = events.data?.events ?? []
  const failed = events.error !== null && events.data === null
  const stale = events.error !== null && events.data !== null

  const retry = async () => {
    setRetrying(true)
    try {
      await events.refresh()
    } finally {
      setRetrying(false)
    }
  }

  let count: ReactNode = null
  if (failed) count = <StatusText tone="warning">Could not load</StatusText>
  else if (stale)
    count = <StatusText tone="warning">Could not refresh</StatusText>
  else if (events.data)
    count = (
      <span className="tabular-nums">
        {list.length === 0 ? "None yet" : plural(list.length, "event")}
      </span>
    )

  return (
    <section>
      <Surface>
        <div className="flex items-center">
          <h2 className="min-w-0 flex-1">
            <button
              type="button"
              aria-expanded={open}
              aria-controls={panelId}
              onClick={() => setOpen((value) => !value)}
              className="flex min-h-12 w-full items-center gap-3 px-4 py-3 text-left transition-colors duration-150 outline-none hover:bg-muted/40 focus-visible:bg-muted/50 motion-reduce:transition-none"
            >
              <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span className="text-sm font-semibold">
                  Recent alerts & summaries
                </span>
                <span className="text-[13px] font-normal text-muted-foreground">
                  {count}
                </span>
              </span>
              <Chevron open={open} className="size-4" />
            </button>
          </h2>
          {events.error ? (
            <div className="shrink-0 border-l py-2 pr-3 pl-3">
              <Button
                size="sm"
                variant="outline"
                disabled={retrying}
                onClick={() => void retry()}
                title={events.error.message}
              >
                {retrying ? <Spinner data-icon="inline-start" /> : null}
                Try again
              </Button>
            </div>
          ) : null}
        </div>
        {open ? (
          <div id={panelId} className="border-t">
            {failed && events.error ? (
              <EmptyState
                alert
                icon={AlertCircleIcon}
                title="Alerts could not load"
                body={events.error.message}
                className="py-8"
              />
            ) : list.length === 0 ? (
              <EmptyState
                icon={Notification01Icon}
                title="No alerts yet"
                body="Alerts, resolutions and daily summaries appear here."
                className="py-8"
              />
            ) : (
              <>
                {stale && events.error ? (
                  <p
                    className="flex items-start gap-2 border-b bg-muted/30 px-4 py-2.5 text-[13px] text-muted-foreground"
                    role="status"
                  >
                    <HugeiconsIcon
                      icon={Alert02Icon}
                      strokeWidth={2}
                      aria-hidden
                      className="mt-0.5 size-3.5 shrink-0 text-warning"
                    />
                    <span className="min-w-0 break-words">
                      Showing the last events that loaded
                      {events.updatedAt
                        ? ` ${formatAgeLower(new Date(events.updatedAt).toISOString(), now)}`
                        : ""}
                      . {events.error.message}
                    </span>
                  </p>
                ) : null}
                <ol className="max-h-96 divide-y overflow-y-auto overscroll-contain">
                  {list.map((event) => (
                    <EventRow key={event.id} event={event} now={now} />
                  ))}
                </ol>
              </>
            )}
          </div>
        ) : null}
      </Surface>
    </section>
  )
}

function EventRow({ event, now }: { event: SentinelEvent; now: number }) {
  const type = EVENT_TYPE[event.eventType] ?? {
    label: event.eventType,
    tone: "muted",
  }
  const message =
    event.eventType === "daily_summary"
      ? event.message
      : cleanCheckMessage(event.message)
  return (
    <li className="flex flex-col gap-1 px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px]">
        <StatusText tone={type.tone} className="font-medium">
          <span className="text-foreground">{type.label}</span>
        </StatusText>
        {event.checkKey && event.checkKey !== "daily-summary" ? (
          <span className="text-muted-foreground">
            · {checkLabel(event.checkKey)}
          </span>
        ) : null}
        <span
          className="ml-auto text-muted-foreground tabular-nums"
          title={formatDateTime(event.createdAt)}
        >
          {formatAge(event.createdAt, now)}
        </span>
      </div>
      <p className="pl-3 text-[13px] text-pretty break-words whitespace-pre-wrap text-muted-foreground">
        {message}
      </p>
    </li>
  )
}

function serviceStatus(
  service: ServiceState | undefined,
  optional: boolean
): { tone: Tone; label: string } {
  if (!service) return { tone: "muted", label: "Not reported" }
  if (service.active) return { tone: "success", label: "Running" }
  if (optional) return { tone: "muted", label: "Off" }
  if (service.state === "activating" || service.state === "reloading")
    return { tone: "warning", label: "Starting" }
  if (service.state === "failed")
    return { tone: "destructive", label: "Failed" }
  return { tone: "destructive", label: "Stopped" }
}

/** The database size when ponder-ops can query Postgres, else a plain reason. */
function databaseStat(database: Overview["database"]): {
  value: ReactNode
  muted: boolean
} {
  if (database.ok)
    return { value: formatBytes(database.sizeBytes), muted: false }
  if ((database.error ?? "").includes("no database configured")) {
    return {
      value: (
        <TextLink
          href="/instance?tab=config"
          title="Set ponder.db_dsn in config.toml"
          className="font-medium text-muted-foreground hover:text-foreground"
        >
          Not set up
        </TextLink>
      ),
      muted: true,
    }
  }
  if (database.error) {
    return {
      value: (
        <Tooltip>
          <TooltipTrigger
            render={
              <span
                tabIndex={0}
                className="inline-block rounded-sm underline decoration-muted-foreground/40 decoration-dotted underline-offset-2 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              />
            }
          >
            Unavailable
            <span className="sr-only"> ({database.error})</span>
          </TooltipTrigger>
          <TooltipContent className="max-w-xs break-words">
            {database.error}
          </TooltipContent>
        </Tooltip>
      ),
      muted: true,
    }
  }
  return { value: "Unavailable", muted: true }
}

function Services({ data, health }: { data: Overview; health: Health }) {
  const [showProbes, setShowProbes] = useState(false)
  const probesId = useId()
  const names = [
    ...SERVICES,
    ...data.services
      .map((service) => service.name)
      .filter((name) => !SERVICES.includes(name)),
  ]
  const probes: [string, boolean][] = [
    ["Internal API", data.ponder.reachable],
    ["Database", data.ponder.dbOk],
    ["Worker lock", data.ponder.workerLockHeld],
    ["Python sandbox", data.ponder.pythonReady],
    ["Web build", data.ponder.webBuildPresent],
  ]

  return (
    <Surface className="flex flex-col">
      <SurfaceTitle>Services</SurfaceTitle>
      <ul className="flex flex-1 flex-col divide-y border-t">
        {names.map((name) => {
          const optional = OPTIONAL_SERVICES.has(name)
          const service = serviceNamed(data, name)
          const status = serviceStatus(service, optional)
          const chat = name === "ponder-chat"
          const canProbe =
            chat &&
            service?.active === true &&
            data.ponder.reachable &&
            !health.offline
          let detail: string | null = null
          if (chat && canProbe && data.ponder.uptimeSeconds > 0)
            detail = `Up ${formatDuration(data.ponder.uptimeSeconds)}`
          return (
            <li
              key={name}
              className="flex flex-1 flex-col justify-center px-4 py-2.5"
            >
              <div className="flex min-h-7 items-center gap-3">
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="flex min-w-0 items-baseline gap-2">
                    <span className="truncate text-sm font-medium">{name}</span>
                    {optional ? (
                      <span className="text-[13px] text-muted-foreground">
                        Optional
                      </span>
                    ) : null}
                  </span>
                  {detail ? (
                    <span className="text-[13px] text-muted-foreground tabular-nums sm:hidden">
                      {detail}
                    </span>
                  ) : null}
                </div>
                {detail ? (
                  <span className="hidden text-[13px] text-muted-foreground tabular-nums sm:inline">
                    {detail}
                  </span>
                ) : null}
                {canProbe ? (
                  <DisclosureButton
                    open={showProbes}
                    onToggle={() => setShowProbes((value) => !value)}
                    controls={probesId}
                  >
                    Probes
                  </DisclosureButton>
                ) : null}
                <StatusText
                  tone={status.tone}
                  className="min-w-[4.75rem] shrink-0 justify-end text-[13px]"
                >
                  {status.label}
                </StatusText>
              </div>
              {canProbe && showProbes ? (
                <ul
                  id={probesId}
                  className="mt-2 mb-1 grid grid-cols-1 gap-x-6 gap-y-1.5 rounded-md bg-muted/50 px-3 py-2 sm:grid-cols-2"
                >
                  {probes.map(([label, ok]) => (
                    <li
                      key={label}
                      className="flex items-center justify-between gap-3 text-[13px]"
                    >
                      <span className="text-muted-foreground">{label}</span>
                      <StatusText tone={ok ? "success" : "destructive"}>
                        {ok ? "OK" : "Failing"}
                      </StatusText>
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          )
        })}
      </ul>
    </Surface>
  )
}

function Meter({
  label,
  percent,
  detail,
  warnAt,
}: {
  label: string
  percent: number
  detail: string
  warnAt: number
}) {
  const value = Math.max(
    0,
    Math.min(100, Number.isFinite(percent) ? percent : 0)
  )
  const high = value >= warnAt
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="font-medium">{label}</span>
        <span
          className={cn(
            "tabular-nums",
            high ? "font-medium text-destructive" : "text-muted-foreground"
          )}
        >
          {formatPercent(percent)} used
        </span>
      </div>
      <div
        className="h-1.5 overflow-hidden rounded-full bg-muted"
        role="meter"
        aria-label={`${label} used`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(value)}
        aria-valuetext={`${formatPercent(percent)} used, ${detail}`}
      >
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-300 ease-out motion-reduce:transition-none",
            high ? "bg-destructive" : "bg-foreground/70"
          )}
          style={{ width: `${value}%` }}
        />
      </div>
      <span className="text-[13px] text-muted-foreground tabular-nums">
        {detail}
      </span>
    </div>
  )
}

/** Used space from total and free, so the bar, the percentage and the caption agree. */
function usage(
  total: number,
  free: number,
  reported: number
): { used: number; percent: number } {
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(free))
    return { used: Number.NaN, percent: reported }
  const used = Math.max(0, total - free)
  return { used, percent: (used / total) * 100 }
}

function HostResources({ data }: { data: Overview }) {
  const { host, database } = data
  const disk = usage(
    host.diskTotalBytes,
    host.diskFreeBytes,
    host.diskUsedPercent
  )
  const memory = usage(
    host.memTotalBytes,
    host.memAvailableBytes,
    host.memUsedPercent
  )
  const db = databaseStat(database)
  return (
    <Surface className="flex flex-col">
      <SurfaceTitle>Host resources</SurfaceTitle>
      <div className="flex flex-1 flex-col justify-center gap-4 border-t px-4 py-4">
        <Meter
          label="Disk"
          percent={disk.percent}
          warnAt={85}
          detail={`${formatBytes(disk.used)} of ${formatBytes(host.diskTotalBytes)}`}
        />
        <Meter
          label="Memory"
          percent={memory.percent}
          warnAt={90}
          detail={`${formatBytes(memory.used)} of ${formatBytes(host.memTotalBytes)}`}
        />
      </div>
      <dl className="grid grid-cols-3 border-t">
        <SmallStat label="Database" value={db.value} muted={db.muted} />
        <SmallStat
          label="Load (1m)"
          value={
            Number.isFinite(host.loadAvg1) ? host.loadAvg1.toFixed(2) : "—"
          }
        />
        <SmallStat label="Uptime" value={formatDuration(host.uptimeSeconds)} />
      </dl>
    </Surface>
  )
}

function SmallStat({
  label,
  value,
  muted = false,
}: {
  label: string
  value: ReactNode
  muted?: boolean
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 px-4 py-3 not-first:border-l">
      <dt className="truncate text-[13px] text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "truncate text-sm font-medium tabular-nums",
          (muted || value === "—") && "text-muted-foreground"
        )}
      >
        {value}
      </dd>
    </div>
  )
}
