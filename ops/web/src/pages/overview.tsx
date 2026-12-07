import { useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { toast } from "sonner"

import { LoadError, PageHeader, PageSkeleton, Stat } from "@/components/console/page"
import { StatusBadge } from "@/components/console/status"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Progress, ProgressLabel, ProgressValue } from "@/components/ui/progress"
import { Spinner } from "@/components/ui/spinner"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useConsole } from "@/hooks/use-console"
import { useNow, useResource } from "@/hooks/use-resource"
import { api, type Overview, type SentinelCheck, type SentinelEvent } from "@/lib/api"
import { ageSeconds, formatAge, formatBytes, formatDateTime, formatDuration, formatElapsed, formatPercent } from "@/lib/format"
import { Notification01Icon, RefreshIcon } from "@/lib/icons"
import { navigate } from "@/lib/router"

const SERVICES = ["ponder-chat", "postgresql", "caddy", "jaeger"]

export function OverviewPage() {
  const { overview } = useConsole()
  const events = useResource(api.sentinelEvents, 30_000)
  const now = useNow()

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Overview"
        description="Health of this Ponder Chat instance, refreshed every 15 seconds."
        actions={
          <Button variant="outline" size="sm" onClick={() => void Promise.all([overview.refresh(), events.refresh()])}>
            <HugeiconsIcon icon={RefreshIcon} strokeWidth={2} data-icon="inline-start" />
            Refresh
          </Button>
        }
      />
      {overview.error ? <LoadError error={overview.error} onRetry={() => void overview.refresh()} /> : null}
      {overview.data ? (
        <>
          <SummaryStrip data={overview.data} now={now} />
          <ServiceCards data={overview.data} />
          <ResourceGauges data={overview.data} />
          <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <SentinelChecks checks={events.data?.checks ?? overview.data.checks ?? []} now={now} onAlertSent={() => void events.refresh()} />
            <SentinelTimeline events={events.data?.events ?? []} loading={events.loading} now={now} />
          </div>
        </>
      ) : overview.loading ? (
        <PageSkeleton />
      ) : null}
    </div>
  )
}

function SummaryStrip({ data, now }: { data: Overview; now: number }) {
  const backupAt = data.latestBackup?.finishedAt ?? data.latestBackup?.startedAt
  const backupAge = ageSeconds(backupAt, now)
  const restoreAt = data.latestRestoreTest?.finishedAt ?? data.latestRestoreTest?.startedAt
  return (
    <Card size="sm">
      <CardContent className="grid grid-cols-2 gap-4 md:grid-cols-5">
        <Stat label="Instance" value={data.instance.id || "—"} hint={`ponder-ops ${data.versions.ponderOps || "dev"}`} />
        <Stat
          label="Ponder Chat"
          value={
            <span className="flex items-center gap-2">
              {data.versions.ponderChat || "unknown"}
              {data.versions.ponderChatUpdateAvailable ? (
                <Badge variant="warning" render={<button type="button" onClick={() => navigate("/releases")} />} className="cursor-pointer">
                  Update available
                </Badge>
              ) : null}
            </span>
          }
          hint={data.versions.ponderChatUpdateAvailable ? `${data.versions.ponderChatUpdateAvailable} is out` : "Up to date"}
        />
        <Stat
          label="Active replies"
          value={
            <span className="flex items-center gap-2">
              {data.ponder.activeRuns ?? "Unknown"}
              {data.ponder.draining ? <Badge variant="warning">Draining</Badge> : null}
            </span>
          }
          hint={data.ponder.activeRuns === null ? "Ponder Chat could not count its runs" : "Unfinished thread_runs"}
        />
        <Stat
          label="Last backup"
          value={<span className={backupAge === null || backupAge > 26 * 3600 ? "text-destructive" : undefined}>{formatAge(backupAt, now)}</span>}
          hint={data.latestBackup ? formatDateTime(backupAt) : "No successful backup yet"}
        />
        <Stat
          label="Last restore test"
          value={data.latestRestoreTest ? <StatusBadge status={data.latestRestoreTest.status} /> : "—"}
          hint={restoreAt ? formatAge(restoreAt, now) : "Never run"}
        />
      </CardContent>
    </Card>
  )
}

function ServiceCards({ data }: { data: Overview }) {
  const byName = new Map(data.services.map((service) => [service.name, service]))
  const names = [...SERVICES, ...data.services.map((service) => service.name).filter((name) => !SERVICES.includes(name))]
  const ponderChecks: [string, boolean][] = [
    ["reachable", data.ponder.reachable],
    ["db", data.ponder.dbOk],
    ["worker lock", data.ponder.workerLockHeld],
    ["python", data.ponder.pythonReady],
    ["web build", data.ponder.webBuildPresent],
  ]
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {names.map((name) => {
        const service = byName.get(name)
        return (
          <Card key={name} size="sm">
            <CardHeader>
              <CardTitle className="font-mono">{name}</CardTitle>
              <CardDescription>{service ? service.state : "not reported"}</CardDescription>
              <CardAction>
                {service ? <StatusBadge status={service.active ? "active" : "inactive"} /> : <Badge variant="outline">unknown</Badge>}
              </CardAction>
            </CardHeader>
            {name === "ponder-chat" ? (
              <CardContent className="flex flex-wrap gap-1">
                {ponderChecks.map(([label, ok]) => (
                  <Badge key={label} variant={ok ? "success" : "destructive"}>
                    {label}
                  </Badge>
                ))}
                {data.ponder.uptimeSeconds > 0 ? <Badge variant="outline">up {formatDuration(data.ponder.uptimeSeconds)}</Badge> : null}
              </CardContent>
            ) : null}
            {name === "postgresql" ? (
              <CardContent className="flex flex-wrap gap-1">
                <Badge variant={data.database.ok ? "success" : "destructive"}>{data.database.ok ? "queries ok" : "query failed"}</Badge>
                <Badge variant="outline">{formatBytes(data.database.sizeBytes)}</Badge>
              </CardContent>
            ) : null}
          </Card>
        )
      })}
    </div>
  )
}

function Gauge({ label, percent, detail, warnAt }: { label: string; percent: number; detail: string; warnAt: number }) {
  const value = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0))
  return (
    <div className="flex flex-col gap-1.5">
      <Progress value={value} className={value >= warnAt ? "[&_[data-slot=progress-indicator]]:bg-destructive" : undefined}>
        <ProgressLabel>{label}</ProgressLabel>
        <ProgressValue>{() => formatPercent(percent)}</ProgressValue>
      </Progress>
      <span className="text-xs text-muted-foreground">{detail}</span>
    </div>
  )
}

function ResourceGauges({ data }: { data: Overview }) {
  const { host, database } = data
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>Resources</CardTitle>
        <CardDescription>Host and database usage.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6 md:grid-cols-2 xl:grid-cols-[1fr_1fr_auto_auto_auto]">
        <Gauge
          label="Disk"
          percent={host.diskUsedPercent}
          warnAt={85}
          detail={`${formatBytes(host.diskFreeBytes)} free of ${formatBytes(host.diskTotalBytes)}`}
        />
        <Gauge
          label="Memory"
          percent={host.memUsedPercent}
          warnAt={90}
          detail={`${formatBytes(host.memAvailableBytes)} available of ${formatBytes(host.memTotalBytes)}`}
        />
        <Stat label="Database size" value={formatBytes(database.sizeBytes)} hint={`${database.activeRuns} active runs`} />
        <Stat label="Load (1 min)" value={Number.isFinite(host.loadAvg1) ? host.loadAvg1.toFixed(2) : "—"} />
        <Stat label="Host uptime" value={formatDuration(host.uptimeSeconds)} />
      </CardContent>
    </Card>
  )
}

function SentinelChecks({ checks, now, onAlertSent }: { checks: SentinelCheck[]; now: number; onAlertSent: () => void }) {
  const [sending, setSending] = useState(false)
  const sorted = [...checks].sort((a, b) => Number(b.status === "failing") - Number(a.status === "failing") || a.checkKey.localeCompare(b.checkKey))

  const sendTestAlert = async () => {
    setSending(true)
    try {
      const result = await api.testAlert()
      if (result.notified) toast.success("Test alert sent", { description: result.message })
      else toast.warning("Test alert not delivered", { description: result.message })
      onAlertSent()
    } catch (error) {
      toast.error("Could not send test alert", { description: error instanceof Error ? error.message : String(error) })
    } finally {
      setSending(false)
    }
  }

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>Sentinel checks</CardTitle>
        <CardDescription>
          {checks.length === 0
            ? "No checks have run yet."
            : `${checks.filter((check) => check.status === "failing").length} failing of ${checks.length}`}
        </CardDescription>
        <CardAction>
          <Button size="sm" variant="outline" disabled={sending} onClick={() => void sendTestAlert()}>
            {sending ? <Spinner data-icon="inline-start" /> : <HugeiconsIcon icon={Notification01Icon} strokeWidth={2} data-icon="inline-start" />}
            Send test alert
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="px-0">
        {sorted.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>No sentinel checks</EmptyTitle>
              <EmptyDescription>Checks run every few minutes once the sentinel starts.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Check</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Message</TableHead>
                <TableHead>Failing for</TableHead>
                <TableHead className="pr-4">Last alert</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sorted.map((check) => (
                <TableRow key={check.checkKey}>
                  <TableCell className="pl-4 font-medium">{check.checkKey}</TableCell>
                  <TableCell>
                    <StatusBadge status={check.status} />
                  </TableCell>
                  <TableCell className="max-w-80 truncate text-muted-foreground" title={check.message}>
                    {check.message || "—"}
                  </TableCell>
                  <TableCell className="tabular-nums">{check.failingSince ? formatElapsed(check.failingSince, null, now) : "—"}</TableCell>
                  <TableCell className="pr-4 tabular-nums">{formatAge(check.lastAlertedAt, now)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  )
}

const EVENT_TONE: Record<string, "destructive" | "success" | "secondary" | "outline" | "warning"> = {
  alert: "destructive",
  repeat: "destructive",
  resolved: "success",
  resolve: "success",
  daily_summary: "secondary",
  test: "warning",
}

function SentinelTimeline({ events, loading, now }: { events: SentinelEvent[]; loading: boolean; now: number }) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>Recent sentinel events</CardTitle>
        <CardDescription>Alerts, resolutions and daily summaries.</CardDescription>
      </CardHeader>
      <CardContent>
        {events.length === 0 ? (
          <p className="text-sm text-muted-foreground">{loading ? "Loading…" : "No events yet."}</p>
        ) : (
          <div className="max-h-80 overflow-y-auto pr-3">
            <ol className="flex flex-col gap-3 border-l pl-4">
              {events.map((event) => (
                <li key={event.id} className="flex flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <Badge variant={EVENT_TONE[event.eventType] ?? "outline"}>{event.eventType}</Badge>
                    <span className="font-medium">{event.checkKey}</span>
                    <span className="text-muted-foreground" title={formatDateTime(event.createdAt)}>
                      {formatAge(event.createdAt, now)}
                    </span>
                  </div>
                  <p className="text-xs break-words whitespace-pre-wrap text-muted-foreground">{event.message}</p>
                </li>
              ))}
            </ol>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
