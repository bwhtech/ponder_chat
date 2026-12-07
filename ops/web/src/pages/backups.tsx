import { useMemo, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { toast } from "sonner"

import { CopyText } from "@/components/console/copy"
import { LoadError, PageHeader, PageSkeleton } from "@/components/console/page"
import { StatusBadge } from "@/components/console/status"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useNow, useResource } from "@/hooks/use-resource"
import { api, TIERS, type Backups, type BackupRun, type RestoreTest, type Tier } from "@/lib/api"
import { formatAge, formatBytes, formatDateTime, formatElapsed, formatNumber, parseTime, shortHash } from "@/lib/format"
import { CloudUploadIcon, DatabaseRestoreIcon, Download04Icon, Search01Icon } from "@/lib/icons"

type Source = "all" | "s3" | "local"

type BackupRow = {
  id: string
  source: "s3" | "local"
  filename: string
  tier: string
  sizeBytes: number
  releaseVersion?: string
  sha256?: string
  timestamp: string
  encrypted: boolean
  target: { key: string } | { localFilename: string }
}

const TIER_LABEL: Record<Tier, string> = {
  daily: "Daily",
  weekly: "Weekly",
  monthly: "Monthly",
  yearly: "Yearly",
  manual: "Manual",
}

export function BackupsPage() {
  const [boost, setBoost] = useState(false)
  const backups = useResource(api.backups, (data) => (boost || (data !== null && isRunning(data)) ? 3_000 : 30_000))
  const now = useNow()
  const running = backups.data !== null && isRunning(backups.data)

  const onStarted = () => {
    // Poll fast until the new run shows up as running (then `running` keeps it fast).
    setBoost(true)
    window.setTimeout(() => setBoost(false), 15_000)
    void backups.refresh()
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Backups"
        description="Encrypted pg_dump backups, rotated grandfather-father-son in S3, plus local dumps."
        actions={<BackupActions running={running} onStarted={onStarted} />}
      />
      {backups.error ? <LoadError error={backups.error} onRetry={() => void backups.refresh()} /> : null}
      {backups.data ? (
        <>
          <TierStrip data={backups.data} now={now} />
          <BackupTable data={backups.data} now={now} />
          <History runs={backups.data.runs ?? []} tests={backups.data.restoreTests ?? []} now={now} />
        </>
      ) : backups.loading ? (
        <PageSkeleton />
      ) : null}
    </div>
  )
}

function isRunning(data: Backups): boolean {
  return (data.runs ?? []).some((run) => run.status === "running") || (data.restoreTests ?? []).some((test) => test.status === "running")
}

function BackupActions({ running, onStarted }: { running: boolean; onStarted: () => void }) {
  const [busy, setBusy] = useState<"backup" | "restore" | null>(null)

  const run = async (kind: "backup" | "restore") => {
    setBusy(kind)
    try {
      if (kind === "backup") {
        const { run } = await api.runBackup()
        toast.success("Backup started", { description: `Run ${run.id}. Progress shows under Backup runs.` })
      } else {
        const { test } = await api.runRestoreTest()
        toast.success("Restore test started", { description: `Test ${test.id} restores into a scratch database.` })
      }
      onStarted()
    } catch (error) {
      toast.error(kind === "backup" ? "Could not start backup" : "Could not start restore test", {
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      <Button variant="outline" size="sm" disabled={busy !== null || running} onClick={() => void run("restore")}>
        {busy === "restore" ? <Spinner data-icon="inline-start" /> : <HugeiconsIcon icon={DatabaseRestoreIcon} strokeWidth={2} data-icon="inline-start" />}
        Run restore test
      </Button>
      <Button size="sm" disabled={busy !== null || running} onClick={() => void run("backup")}>
        {busy === "backup" || running ? <Spinner data-icon="inline-start" /> : <HugeiconsIcon icon={CloudUploadIcon} strokeWidth={2} data-icon="inline-start" />}
        {running ? "Running…" : "Backup now"}
      </Button>
    </>
  )
}

function tierSummary(data: Backups, tier: Tier): { count: number; latest: string | null } {
  const objects = (data.s3Objects ?? []).filter((object) => object.tier === tier)
  let latest: string | null = null
  for (const object of objects) {
    if (latest === null || (parseTime(object.lastModified) ?? 0) > (parseTime(latest) ?? 0)) latest = object.lastModified
  }
  const summary = data.tiers[tier]
  if (summary) return { count: summary.count, latest: summary.latest ?? latest }
  return { count: objects.length, latest }
}

function TierStrip({ data, now }: { data: Backups; now: number }) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {TIERS.map((tier) => {
        const { count, latest } = tierSummary(data, tier)
        return (
          <Card key={tier} size="sm">
            <CardHeader>
              <CardDescription>{TIER_LABEL[tier]}</CardDescription>
              <CardTitle className="text-2xl tabular-nums">{count}</CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground" title={formatDateTime(latest)}>
              {latest ? `Latest ${formatAge(latest, now)}` : count > 0 ? "—" : "None yet"}
            </CardContent>
          </Card>
        )
      })}
    </div>
  )
}

function rowsOf(data: Backups): BackupRow[] {
  const s3: BackupRow[] = (data.s3Objects ?? []).map((object) => ({
    id: `s3:${object.key}`,
    source: "s3",
    filename: object.filename || object.key.split("/").pop() || object.key,
    tier: object.tier,
    sizeBytes: object.sizeBytes,
    releaseVersion: object.releaseVersion,
    sha256: object.sha256,
    timestamp: object.lastModified,
    encrypted: object.key.endsWith(".age"),
    target: { key: object.key },
  }))
  const local: BackupRow[] = (data.localDumps ?? []).map((dump) => ({
    id: `local:${dump.filename}`,
    source: "local",
    filename: dump.filename,
    tier: "local",
    sizeBytes: dump.sizeBytes,
    timestamp: dump.modifiedAt,
    encrypted: dump.encrypted,
    target: { localFilename: dump.filename },
  }))
  return [...s3, ...local].sort((a, b) => (parseTime(b.timestamp) ?? 0) - (parseTime(a.timestamp) ?? 0))
}

const TIER_ITEMS = [{ value: "all", label: "All tiers" }, ...TIERS.map((tier) => ({ value: tier, label: TIER_LABEL[tier] })), { value: "local", label: "Local" }]

function BackupTable({ data, now }: { data: Backups; now: number }) {
  const [source, setSource] = useState<Source>("all")
  const [tier, setTier] = useState("all")
  const [query, setQuery] = useState("")
  const [downloading, setDownloading] = useState<string | null>(null)
  const rows = useMemo(() => rowsOf(data), [data])

  const filtered = rows.filter((row) => {
    if (source !== "all" && row.source !== source) return false
    if (tier !== "all" && row.tier !== tier) return false
    if (query) {
      const needle = query.toLowerCase()
      return [row.filename, row.releaseVersion ?? "", row.sha256 ?? "", row.tier].some((field) => field.toLowerCase().includes(needle))
    }
    return true
  })

  const download = async (row: BackupRow) => {
    setDownloading(row.id)
    try {
      const { url, expiresAt } = await api.downloadBackup(row.target)
      const link = document.createElement("a")
      link.href = url
      link.download = row.filename
      link.rel = "noopener"
      document.body.appendChild(link)
      link.click()
      link.remove()
      toast.success("Download started", {
        description: expiresAt ? `The link expires ${formatAge(expiresAt)}.` : row.filename,
      })
    } catch (error) {
      toast.error("Could not get a download link", { description: error instanceof Error ? error.message : String(error) })
    } finally {
      setDownloading(null)
    }
  }

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>Backup files</CardTitle>
        <CardDescription>
          {filtered.length} of {rows.length} files. S3 downloads use a 5-minute presigned link.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 px-0">
        <div className="flex flex-wrap items-center gap-2 px-4">
          <ToggleGroup
            variant="outline"
            size="sm"
            spacing={0}
            value={[source]}
            onValueChange={(value) => {
              const next = value[0]
              if (next === "all" || next === "s3" || next === "local") setSource(next)
            }}
          >
            <ToggleGroupItem value="all">All</ToggleGroupItem>
            <ToggleGroupItem value="s3">S3</ToggleGroupItem>
            <ToggleGroupItem value="local">Local</ToggleGroupItem>
          </ToggleGroup>
          <Select items={TIER_ITEMS} value={tier} onValueChange={(value) => setTier(value ?? "all")}>
            <SelectTrigger size="sm" className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {TIER_ITEMS.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <div className="relative min-w-48 flex-1 sm:max-w-72">
            <HugeiconsIcon
              icon={Search01Icon}
              strokeWidth={2}
              className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Filename, version, sha256…"
              className="h-8 pl-8"
              aria-label="Search backups"
            />
          </div>
        </div>
        {filtered.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>No backups match</EmptyTitle>
              <EmptyDescription>{rows.length === 0 ? "Run a backup to create the first one." : "Change the filters to see more."}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">File</TableHead>
                <TableHead>Tier</TableHead>
                <TableHead className="text-right">Size</TableHead>
                <TableHead>Release</TableHead>
                <TableHead>sha256</TableHead>
                <TableHead>Created</TableHead>
                <TableHead className="pr-4 text-right">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="max-w-72 pl-4">
                    <div className="flex items-center gap-2">
                      <Badge variant="outline">{row.source === "s3" ? "S3" : "Local"}</Badge>
                      <span className="truncate font-mono text-xs" title={row.filename}>
                        {row.filename}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge variant={row.tier === "manual" ? "warning" : row.tier === "local" ? "outline" : "secondary"}>{row.tier}</Badge>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{formatBytes(row.sizeBytes)}</TableCell>
                  <TableCell className="font-mono text-xs">{row.releaseVersion ?? "—"}</TableCell>
                  <TableCell>{row.sha256 ? <CopyText value={row.sha256} display={shortHash(row.sha256)} label="Copied sha256" /> : "—"}</TableCell>
                  <TableCell className="tabular-nums" title={formatDateTime(row.timestamp)}>
                    {formatAge(row.timestamp, now)}
                  </TableCell>
                  <TableCell className="pr-4 text-right">
                    <Button size="xs" variant="outline" disabled={downloading !== null} onClick={() => void download(row)}>
                      {downloading === row.id ? <Spinner data-icon="inline-start" /> : <HugeiconsIcon icon={Download04Icon} strokeWidth={2} data-icon="inline-start" />}
                      {row.encrypted ? "Download .dump.age" : "Download"}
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

function History({ runs, tests, now }: { runs: BackupRun[]; tests: RestoreTest[]; now: number }) {
  return (
    <Tabs defaultValue="runs">
      <TabsList>
        <TabsTrigger value="runs">Backup runs</TabsTrigger>
        <TabsTrigger value="restore">Restore test history</TabsTrigger>
      </TabsList>
      <TabsContent value="runs">
        <Card size="sm">
          <CardContent className="px-0">
            {runs.length === 0 ? (
              <p className="px-4 text-sm text-muted-foreground">No backup runs yet.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-4">Started</TableHead>
                    <TableHead>Trigger</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Tiers</TableHead>
                    <TableHead className="text-right">Dump / encrypted</TableHead>
                    <TableHead>Release</TableHead>
                    <TableHead>sha256</TableHead>
                    <TableHead className="pr-4">Took</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {runs.map((run) => (
                    <TableRow key={run.id}>
                      <TableCell className="pl-4 tabular-nums" title={formatDateTime(run.startedAt)}>
                        {formatAge(run.startedAt, now)}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline">{run.trigger}</Badge>
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-col gap-1">
                          <StatusBadge status={run.status} />
                          {run.error ? (
                            <span className="max-w-64 truncate text-xs text-destructive" title={run.error}>
                              {run.error}
                            </span>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {(run.tiers ?? []).map((tier) => (
                            <Badge key={tier} variant="secondary">
                              {tier}
                            </Badge>
                          ))}
                        </div>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatBytes(run.unencryptedBytes)} / {formatBytes(run.encryptedBytes)}
                      </TableCell>
                      <TableCell className="font-mono text-xs">{run.releaseVersion ?? "—"}</TableCell>
                      <TableCell>{run.sha256 ? <CopyText value={run.sha256} display={shortHash(run.sha256)} label="Copied sha256" /> : "—"}</TableCell>
                      <TableCell className="pr-4 tabular-nums">{formatElapsed(run.startedAt, run.finishedAt, now)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </TabsContent>
      <TabsContent value="restore">
        <Card size="sm">
          <CardContent className="px-0">
            {tests.length === 0 ? (
              <p className="px-4 text-sm text-muted-foreground">No restore tests yet. They run weekly, or now with "Run restore test".</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-4">Started</TableHead>
                    <TableHead>Source</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Threads</TableHead>
                    <TableHead className="text-right">Users</TableHead>
                    <TableHead className="text-right">Workspaces</TableHead>
                    <TableHead className="text-right">Memories</TableHead>
                    <TableHead className="pr-4">Took</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {tests.map((test) => (
                    <TableRow key={test.id}>
                      <TableCell className="pl-4 tabular-nums" title={formatDateTime(test.startedAt)}>
                        {formatAge(test.startedAt, now)}
                      </TableCell>
                      <TableCell className="max-w-64 truncate font-mono text-xs" title={test.backupSource}>
                        {test.backupSource || "latest"}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-col gap-1">
                          <StatusBadge status={test.status} />
                          {test.error ? (
                            <span className="max-w-64 truncate text-xs text-destructive" title={test.error}>
                              {test.error}
                            </span>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{formatNumber(test.threadsCount)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatNumber(test.usersCount)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatNumber(test.workspacesCount)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatNumber(test.memoriesCount)}</TableCell>
                      <TableCell className="pr-4 tabular-nums">{formatElapsed(test.startedAt, test.finishedAt, now)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </TabsContent>
    </Tabs>
  )
}
