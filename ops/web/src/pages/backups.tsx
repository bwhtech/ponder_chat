import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { cn } from "cn"
import { toast } from "sonner"

import { TextLink } from "@/components/console/app-link"
import { CopyText } from "@/components/console/copy"
import {
  Chevron,
  EmptyState,
  LoadError,
  PageHeader,
  PageSkeleton,
  SectionHeading,
  StaleNotice,
  StatCell,
  StatStrip,
  Surface,
} from "@/components/console/page"
import { RunStatus, StatusText } from "@/components/console/status"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useConsole } from "@/hooks/use-console"
import { useNow, useResource } from "@/hooks/use-resource"
import {
  api,
  TIERS,
  type Backups,
  type BackupRun,
  type RestoreTest,
  type Tier,
} from "@/lib/api"
import {
  ageSeconds,
  baseName,
  capitalize,
  dumpTrigger,
  formatAge,
  formatAgeLower,
  formatBytes,
  formatDateTime,
  formatDayTime,
  formatElapsed,
  formatNumber,
  middleTruncate,
  parseTime,
  plural,
  stampOf,
  triggerLabel,
} from "@/lib/format"
import {
  DatabaseIcon,
  DatabaseRestoreIcon,
  Download04Icon,
  Search01Icon,
} from "@/lib/icons"
import { setQueryParam, useQueryChoice, useQueryParam } from "@/lib/router"

type Op = "backup" | "restore"

type BackupRow = {
  id: string
  source: "s3" | "local"
  filename: string
  tier: string
  sizeBytes: number
  releaseVersion?: string
  sha256?: string
  trigger?: string
  timestamp: string
  encrypted: boolean
  key?: string
  path?: string
  target: { key: string } | { localFilename: string }
}

const TIER_LABEL: Record<Tier, string> = {
  daily: "Daily",
  weekly: "Weekly",
  monthly: "Monthly",
  yearly: "Yearly",
  manual: "Manual",
}

function isTier(value: string): value is Tier {
  return TIERS.some((tier) => tier === value)
}

function tierLabel(tier: string): string {
  return isTier(tier) ? TIER_LABEL[tier] : capitalize(tier)
}

function tiersLabel(tiers: string[] | null | undefined): string {
  const list = tiers ?? []
  return list.length > 0 ? list.map(tierLabel).join(" · ") : "Local only"
}

const HISTORY_TABS = ["runs", "restore"] as const
type HistoryTab = (typeof HISTORY_TABS)[number]

export function BackupsPage() {
  const [boost, setBoost] = useState(false)
  const backups = useResource(api.backups, (data) =>
    boost || (data !== null && runningOf(data) !== null) ? 3_000 : 30_000
  )
  const { instance } = useConsole()
  const now = useNow()
  const [starting, setStarting] = useState<Op | null>(null)
  const watching = useRef<{ kind: Op; id: string } | null>(null)
  const [tab, setTab] = useQueryChoice<HistoryTab>("tab", HISTORY_TABS, "runs")

  const data = backups.data
  const runningOp = starting ?? (data ? runningOf(data) : null)

  // Toast once the run or test this page started has finished.
  useEffect(() => {
    const watched = watching.current
    if (!watched || !data) return
    const item =
      watched.kind === "backup"
        ? (data.runs ?? []).find((run) => run.id === watched.id)
        : (data.restoreTests ?? []).find((test) => test.id === watched.id)
    if (!item || item.status === "running") return
    watching.current = null
    const what = watched.kind === "backup" ? "Backup" : "Restore test"
    if (item.status === "ok") {
      toast.success(`${what} finished`, {
        description:
          watched.kind === "restore" &&
          "threadsCount" in item &&
          item.threadsCount !== undefined
            ? `${plural(item.threadsCount, "thread")} restored.`
            : undefined,
      })
    } else {
      toast.error(`${what} failed`, { description: item.error })
    }
  }, [data])

  const run = async (kind: Op) => {
    setStarting(kind)
    if (kind === "restore") setTab("restore")
    else setTab("runs")
    try {
      if (kind === "backup") {
        const { run: started } = await api.runBackup()
        watching.current = { kind, id: started.id }
        toast.success("Backup started", {
          description: "Follow it under History · Backup runs.",
        })
      } else {
        const { test } = await api.runRestoreTest()
        watching.current = { kind, id: test.id }
        toast.success("Restore test started", {
          description: "The latest backup is restored into a scratch database.",
        })
      }
      setBoost(true)
      window.setTimeout(() => setBoost(false), 15_000)
      await backups.refresh()
    } catch (error) {
      toast.error(
        kind === "backup"
          ? "Could not start the backup"
          : "Could not start the restore test",
        {
          description: error instanceof Error ? error.message : String(error),
        }
      )
    } finally {
      setStarting(null)
    }
  }

  const encryptLocal = instance.data?.config.backup.encryptLocal ?? null
  const backupMaxAgeHours =
    instance.data?.config.sentinel.backupMaxAgeHours ?? 26

  return (
    <div className="space-y-8">
      <PageHeader
        title="Backups"
        description="Database backups and restore verification."
        actions={
          data || !backups.error ? (
            <BackupActions
              runningOp={runningOp}
              disabled={!data}
              onRun={(kind) => void run(kind)}
            />
          ) : null
        }
      />
      {data ? (
        <>
          <StaleNotice resource={backups} />
          <ProtectionSummary
            data={data}
            encryptLocal={encryptLocal}
            backupMaxAgeHours={backupMaxAgeHours}
            now={now}
          />
          <BackupFiles data={data} now={now} />
          <History
            runs={data.runs ?? []}
            tests={data.restoreTests ?? []}
            tab={tab}
            onTab={setTab}
            now={now}
          />
        </>
      ) : backups.error ? (
        <LoadError
          thing="Backups"
          error={backups.error}
          onRetry={() => void backups.refresh()}
        />
      ) : (
        <PageSkeleton blocks={2} strip={4} />
      )}
    </div>
  )
}

function runningOf(data: Backups): Op | null {
  if ((data.runs ?? []).some((run) => run.status === "running")) return "backup"
  if ((data.restoreTests ?? []).some((test) => test.status === "running"))
    return "restore"
  return null
}

/** Two actions; only the one that is running shows a spinner. Both wait while either runs. */
function BackupActions({
  runningOp,
  disabled,
  onRun,
}: {
  runningOp: Op | null
  disabled: boolean
  onRun: (kind: Op) => void
}) {
  const blocked = disabled || runningOp !== null
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        disabled={blocked}
        onClick={() => onRun("restore")}
      >
        {runningOp === "restore" ? <Spinner data-icon="inline-start" /> : null}
        {runningOp === "restore" ? "Restore test running…" : "Run restore test"}
      </Button>
      <Button size="sm" disabled={blocked} onClick={() => onRun("backup")}>
        {runningOp === "backup" ? <Spinner data-icon="inline-start" /> : null}
        {runningOp === "backup" ? "Backing up…" : "Back up now"}
      </Button>
    </>
  )
}

function tierCount(data: Backups, tier: Tier): number {
  const summary = data.tiers[tier]
  if (summary) return summary.count
  return (data.s3Objects ?? []).filter((object) => object.tier === tier).length
}

/** A restore test runs weekly; past 8 days without a good one, it is overdue (as on Overview and in the sentinel). */
const RESTORE_OVERDUE_SECONDS = 8 * 86_400

function ProtectionSummary({
  data,
  encryptLocal,
  backupMaxAgeHours,
  now,
}: {
  data: Backups
  encryptLocal: boolean | null
  /** The sentinel's backup age limit: past it, the latest backup is overdue (as on Overview). */
  backupMaxAgeHours: number
  now: number
}) {
  const runs = data.runs ?? []
  const latest = runs.find((run) => run.status !== "running") ?? null
  const latestAt = latest?.finishedAt ?? latest?.startedAt
  const running = runs.some((run) => run.status === "running")
  const test =
    (data.restoreTests ?? []).find((item) => item.status !== "running") ?? null
  const testAt = test?.finishedAt ?? test?.startedAt
  const dumps = data.localDumps ?? []
  const encryptedDumps = dumps.filter((dump) => dump.encrypted).length
  const localEncrypted =
    dumps.length > 0
      ? encryptedDumps === dumps.length
        ? true
        : encryptedDumps === 0
          ? false
          : null
      : encryptLocal
  const latestAge = ageSeconds(latestAt, now)
  const backupOverdue =
    latestAge !== null && latestAge > backupMaxAgeHours * 3_600
  const testAge = ageSeconds(testAt, now)
  const testOverdue = testAge !== null && testAge > RESTORE_OVERDUE_SECONDS

  return (
    <StatStrip>
      <StatCell
        label="Latest backup"
        value={
          latest ? (
            <span title={formatDateTime(latestAt)}>
              {formatAge(latestAt, now)}
            </span>
          ) : (
            <span className="text-muted-foreground">Never</span>
          )
        }
        hint={
          running ? (
            <StatusText tone="muted" spinning>
              Backup running
            </StatusText>
          ) : latest?.status === "ok" && backupOverdue ? (
            <StatusText tone="warning">Overdue · last OK</StatusText>
          ) : latest ? (
            <RunStatus status={latest.status} />
          ) : (
            "Back up now to create the first snapshot"
          )
        }
      />
      <StatCell
        label="Last restore test"
        value={
          test ? (
            <span
              title={formatDateTime(testAt)}
              className={
                test.status === "failed" ? "text-destructive" : undefined
              }
            >
              {test.status === "ok" ? "Verified" : "Failed"}{" "}
              {formatAgeLower(testAt, now)}
            </span>
          ) : (
            <span className="text-muted-foreground">Not run yet</span>
          )
        }
        hint={
          test && test.status === "ok" && testOverdue ? (
            <StatusText tone="warning">Overdue · weekly test missed</StatusText>
          ) : test && test.status === "ok" ? (
            <RestoreCounts test={test} />
          ) : test?.error ? (
            <span className="block truncate" title={test.error}>
              {test.error}
            </span>
          ) : (
            "Restores a backup into a scratch database"
          )
        }
      />
      <StatCell
        label="On this server"
        value={
          dumps.length === 0 ? (
            <span className="text-muted-foreground">None</span>
          ) : (
            plural(dumps.length, "backup")
          )
        }
        hint={
          localEncrypted === true ? (
            <StatusText tone="success">Age-encrypted</StatusText>
          ) : localEncrypted === false ? (
            "Unencrypted"
          ) : dumps.length > 0 ? (
            `${encryptedDumps} of ${dumps.length} encrypted`
          ) : (
            "None kept yet"
          )
        }
      />
      <OffsiteCell data={data} />
    </StatStrip>
  )
}

function RestoreCounts({ test }: { test: RestoreTest }) {
  const parts: string[] = []
  if (test.threadsCount !== undefined)
    parts.push(plural(test.threadsCount, "thread"))
  if (test.usersCount !== undefined) parts.push(plural(test.usersCount, "user"))
  if (test.workspacesCount !== undefined)
    parts.push(plural(test.workspacesCount, "workspace"))
  if (test.memoriesCount !== undefined)
    parts.push(plural(test.memoriesCount, "memory", "memories"))
  if (parts.length === 0) return <>Restored into a scratch database</>
  // No-break spaces keep "27 users" whole, and each middot stays on the line it follows.
  return (
    <span className="tabular-nums">
      {parts.map((part) => part.replace(/ /g, "\u00a0")).join("\u00a0· ")}
    </span>
  )
}

function OffsiteCell({ data }: { data: Backups }) {
  if (!data.s3Enabled) {
    return (
      <StatCell
        label="Offsite S3"
        value="Local only"
        hint={
          <span className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
            <StatusText tone="warning">Not configured</StatusText>
            <TextLink
              href="/instance?tab=config"
              className="whitespace-nowrap"
              title="Set backup.s3 in config.toml"
            >
              View backup config
            </TextLink>
          </span>
        }
      />
    )
  }
  if (data.s3Error) {
    return (
      <StatCell
        label="Offsite S3"
        value={<StatusText tone="warning">S3 unreachable</StatusText>}
        hint={<span className="block break-words">{data.s3Error}</span>}
      />
    )
  }
  const tiers = TIERS.map(
    (tier) => [tier, tierCount(data, tier)] as const
  ).filter(([, count]) => count > 0)
  const total = tiers.reduce((sum, [, count]) => sum + count, 0)
  return (
    <StatCell
      label="Offsite S3"
      value={
        total === 0 ? (
          <span className="text-muted-foreground">No objects yet</span>
        ) : (
          plural(total, "object")
        )
      }
      hint={
        total === 0 ? (
          "The next scheduled backup uploads the first one"
        ) : (
          <span className="flex flex-wrap gap-x-2.5 gap-y-0.5 tabular-nums">
            {tiers.map(([tier, count]) => (
              <span key={tier} className="whitespace-nowrap">
                {TIER_LABEL[tier]} {count}
              </span>
            ))}
          </span>
        )
      }
    />
  )
}

function rowsOf(data: Backups): BackupRow[] {
  const runs = data.runs ?? []
  const s3: BackupRow[] = (data.s3Objects ?? []).map((object) => ({
    id: `s3:${object.key}`,
    source: "s3",
    filename: object.filename || baseName(object.key) || object.key,
    tier: object.tier,
    sizeBytes: object.sizeBytes,
    releaseVersion: object.releaseVersion,
    sha256: object.sha256,
    trigger: object.trigger || dumpTrigger(object.key) || undefined,
    timestamp: object.lastModified,
    encrypted: object.key.endsWith(".age"),
    key: object.key,
    target: { key: object.key },
  }))
  const local: BackupRow[] = (data.localDumps ?? []).map((dump) => {
    const run = runs.find(
      (item) =>
        item.localPath === dump.path ||
        baseName(item.localPath) === dump.filename
    )
    const stamp = stampOf(dump.filename)
    return {
      id: `local:${dump.filename}`,
      source: "local",
      filename: dump.filename,
      tier: "local",
      sizeBytes: dump.sizeBytes,
      releaseVersion: run?.releaseVersion,
      sha256: dump.encrypted
        ? undefined
        : run?.sha256 && !run.encryptedBytes
          ? run.sha256
          : undefined,
      trigger: run?.trigger || dumpTrigger(dump.filename) || undefined,
      timestamp:
        run?.startedAt ??
        (stamp !== null ? new Date(stamp).toISOString() : dump.modifiedAt),
      encrypted: dump.encrypted,
      path: dump.path,
      target: { localFilename: dump.filename },
    }
  })
  return [...s3, ...local].sort(
    (a, b) => (parseTime(b.timestamp) ?? 0) - (parseTime(a.timestamp) ?? 0)
  )
}

function locationOf(row: BackupRow): string {
  return row.source === "local" ? "Local" : `S3 · ${tierLabel(row.tier)}`
}

/** "Pre-update · 6 Dec, 14:25": what a person scans for, not the raw file name. */
function friendlyName(row: BackupRow): string {
  return `${row.trigger ? triggerLabel(row.trigger) : "Backup"} · ${formatDayTime(row.timestamp)}`
}

/** One filter for where a file lives, so "Local" never appears in two controls. */
function locationItems(rows: BackupRow[]): { value: string; label: string }[] {
  const items = [{ value: "all", label: "All locations" }]
  if (rows.some((row) => row.source === "local"))
    items.push({ value: "local", label: "Local" })
  for (const tier of TIERS) {
    if (rows.some((row) => row.source === "s3" && row.tier === tier))
      items.push({ value: `s3:${tier}`, label: `S3 · ${TIER_LABEL[tier]}` })
  }
  return items
}

const HEAD = "text-[13px] font-medium text-muted-foreground"

function BackupFiles({ data, now }: { data: Backups; now: number }) {
  const [location, setLocation] = useQueryParam("location", "all")
  const [query, setQuery] = useQueryParam("q", "")
  const [open, setOpen] = useState<string | null>(null)
  const [downloading, setDownloading] = useState<string | null>(null)
  const rows = useMemo(() => rowsOf(data), [data])
  const items = useMemo(() => locationItems(rows), [rows])
  const showFilters =
    rows.length > 5 || data.s3Enabled || location !== "all" || query !== ""
  const showRelease = rows.some((row) => row.releaseVersion)

  const filtered = rows.filter((row) => {
    if (location === "local" && row.source !== "local") return false
    if (
      location.startsWith("s3:") &&
      (row.source !== "s3" || `s3:${row.tier}` !== location)
    )
      return false
    if (query) {
      const needle = query.toLowerCase()
      return [
        row.filename,
        row.releaseVersion ?? "",
        row.sha256 ?? "",
        row.tier,
        row.trigger ?? "",
      ].some((field) => field.toLowerCase().includes(needle))
    }
    return true
  })

  const localCount = rows.filter((row) => row.source === "local").length
  const s3Count = rows.length - localCount
  const subtitle =
    rows.length === 0
      ? undefined
      : s3Count === 0
        ? plural(rows.length, "local file")
        : localCount === 0
          ? `${plural(rows.length, "file")} in S3`
          : `${plural(rows.length, "file")} · ${s3Count} in S3 · ${localCount} local`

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
        description: expiresAt
          ? `The link expires ${formatAgeLower(expiresAt)}.`
          : row.filename,
      })
    } catch (error) {
      toast.error("Could not get a download link", {
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setDownloading(null)
    }
  }

  const columns = 6 + (showRelease ? 1 : 0)

  return (
    <section>
      <SectionHeading title="Backup files" subtitle={subtitle} />
      {rows.length === 0 ? (
        <Surface>
          <EmptyState
            icon={DatabaseIcon}
            title="No backup files yet"
            body="Back up now to create the first snapshot."
          />
        </Surface>
      ) : (
        <div className="space-y-3">
          {showFilters ? (
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <Select
                items={items}
                value={location}
                onValueChange={(value) => setLocation(value ?? "all")}
              >
                <SelectTrigger
                  size="sm"
                  className="w-full max-sm:data-[size=sm]:h-10 sm:w-40"
                  aria-label="Location"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {items.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <div className="relative w-full sm:max-w-72">
                <HugeiconsIcon
                  icon={Search01Icon}
                  strokeWidth={2}
                  className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Filename, release or SHA-256…"
                  className="h-8 pl-8 text-[13px] max-sm:h-10 max-sm:text-base"
                  aria-label="Search backup files"
                />
              </div>
            </div>
          ) : null}
          <Surface>
            {filtered.length === 0 ? (
              <EmptyState
                icon={Search01Icon}
                title="No matching files"
                body="Try another location or search."
                action={
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setLocation(null)
                      setQuery(null)
                    }}
                  >
                    Reset filters
                  </Button>
                }
              />
            ) : (
              <Table>
                <TableHeader className="hidden sm:table-header-group">
                  <TableRow className="hover:bg-transparent">
                    <TableHead className={cn(HEAD, "w-full pl-4")}>
                      File
                    </TableHead>
                    <TableHead className={cn(HEAD, "hidden sm:table-cell")}>
                      Location
                    </TableHead>
                    <TableHead className={cn(HEAD, "hidden lg:table-cell")}>
                      Encryption
                    </TableHead>
                    {showRelease ? (
                      <TableHead className={cn(HEAD, "hidden md:table-cell")}>
                        Release
                      </TableHead>
                    ) : null}
                    <TableHead
                      className={cn(HEAD, "hidden text-right sm:table-cell")}
                    >
                      Size
                    </TableHead>
                    <TableHead className={cn(HEAD, "hidden sm:table-cell")}>
                      Created
                    </TableHead>
                    <TableHead className="pr-3 text-right">
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filtered.map((row) => {
                    const expanded = open === row.id
                    const toggle = () => setOpen(expanded ? null : row.id)
                    const detailsId = `file-${row.id.replace(/[^\w-]/g, "-")}`
                    return (
                      <Fragment key={row.id}>
                        <TableRow
                          className={cn(
                            "cursor-pointer",
                            expanded &&
                              "border-b-0 bg-muted/40 hover:bg-muted/40"
                          )}
                          onClick={toggle}
                        >
                          <TableCell className="w-full max-w-0 py-2 pl-4">
                            <span
                              className="hidden truncate font-mono text-[13px] sm:block"
                              title={row.filename}
                            >
                              {row.filename}
                            </span>
                            <span className="flex min-w-0 flex-col gap-0.5 sm:hidden">
                              <span className="truncate text-[13px] font-medium">
                                {friendlyName(row)}
                              </span>
                              <span className="truncate text-xs text-muted-foreground tabular-nums">
                                {[
                                  locationOf(row),
                                  row.encrypted ? "Encrypted" : "Unencrypted",
                                  formatBytes(row.sizeBytes),
                                  formatAge(row.timestamp, now),
                                ].join(" · ")}
                              </span>
                            </span>
                          </TableCell>
                          <TableCell className="hidden text-[13px] sm:table-cell">
                            {locationOf(row)}
                          </TableCell>
                          <TableCell className="hidden text-[13px] lg:table-cell">
                            {row.encrypted ? (
                              <StatusText tone="success">Age</StatusText>
                            ) : (
                              <StatusText tone="muted">None</StatusText>
                            )}
                          </TableCell>
                          {showRelease ? (
                            <TableCell className="hidden font-mono text-[13px] md:table-cell">
                              {row.releaseVersion ?? "—"}
                            </TableCell>
                          ) : null}
                          <TableCell className="hidden text-right text-[13px] tabular-nums sm:table-cell">
                            {formatBytes(row.sizeBytes)}
                          </TableCell>
                          <TableCell
                            className="hidden text-[13px] text-muted-foreground tabular-nums sm:table-cell"
                            title={formatDateTime(row.timestamp)}
                          >
                            {formatAge(row.timestamp, now)}
                          </TableCell>
                          <TableCell className="pr-3 text-right">
                            <div className="flex items-center justify-end gap-3 sm:gap-1">
                              <Button
                                size="xs"
                                variant="ghost"
                                disabled={downloading !== null}
                                aria-label={`Download ${row.filename}`}
                                onClick={(event) => {
                                  event.stopPropagation()
                                  void download(row)
                                }}
                              >
                                {downloading === row.id ? (
                                  <Spinner data-icon="inline-start" />
                                ) : (
                                  <HugeiconsIcon
                                    icon={Download04Icon}
                                    strokeWidth={2}
                                    data-icon="inline-start"
                                    className="size-4 sm:hidden"
                                  />
                                )}
                                <span className="hidden sm:inline">
                                  Download
                                </span>
                              </Button>
                              <ExpandButton
                                expanded={expanded}
                                controls={detailsId}
                                label={row.filename}
                                onToggle={toggle}
                              />
                            </div>
                          </TableCell>
                        </TableRow>
                        {expanded ? (
                          <TableRow
                            id={detailsId}
                            className="bg-muted/40 hover:bg-muted/40"
                          >
                            <TableCell
                              colSpan={columns}
                              className="px-4 pt-0 pb-3 whitespace-normal"
                            >
                              <FileDetails row={row} />
                            </TableCell>
                          </TableRow>
                        ) : null}
                      </Fragment>
                    )
                  })}
                </TableBody>
              </Table>
            )}
          </Surface>
          {data.s3Enabled ? (
            <p className="text-[13px] text-muted-foreground">
              S3 downloads use a presigned link that expires after 5 minutes.
            </p>
          ) : null}
        </div>
      )}
    </section>
  )
}

/** The keyboard control for an expandable row: a down chevron that turns over when open. */
function ExpandButton({
  expanded,
  controls,
  label,
  onToggle,
}: {
  expanded: boolean
  controls: string
  label: string
  onToggle: () => void
}) {
  return (
    <Button
      size="icon-xs"
      variant="ghost"
      aria-expanded={expanded}
      aria-controls={controls}
      aria-label={`${expanded ? "Hide" : "Show"} details for ${label}`}
      onClick={(event) => {
        event.stopPropagation()
        onToggle()
      }}
    >
      <Chevron open={expanded} />
    </Button>
  )
}

/** A label/value grid inside an expanded row. */
function Details({ children }: { children: ReactNode }) {
  return (
    <dl className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-md border bg-card px-3 py-2.5 text-[13px] sm:grid-cols-[8rem_minmax(0,1fr)]">
      {children}
    </dl>
  )
}

function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  )
}

function FileDetails({ row }: { row: BackupRow }) {
  return (
    <Details>
      <Item label="File">
        <CopyText value={row.filename} label="Copied file name" wrap />
      </Item>
      <Item label="Created">
        <span className="tabular-nums">{formatDateTime(row.timestamp)}</span>
      </Item>
      <Item label="Trigger">
        {row.trigger ? triggerLabel(row.trigger) : "—"}
      </Item>
      <Item label="Location">{locationOf(row)}</Item>
      <Item label="Size">
        <span className="tabular-nums">{formatBytes(row.sizeBytes)}</span>
      </Item>
      <Item label="Encryption">
        {row.encrypted ? (
          <StatusText tone="success">Encrypted with age</StatusText>
        ) : (
          <StatusText tone="muted">Unencrypted</StatusText>
        )}
      </Item>
      <Item label="Release">
        {row.releaseVersion ? (
          <span className="font-mono">{row.releaseVersion}</span>
        ) : (
          "—"
        )}
      </Item>
      <Item label="SHA-256">
        {row.sha256 ? (
          <CopyText value={row.sha256} label="Copied SHA-256" wrap />
        ) : (
          <span className="text-muted-foreground">
            {row.source === "local" ? "Not recorded for local dumps" : "—"}
          </span>
        )}
      </Item>
      {row.key ? (
        <Item label="S3 key">
          <CopyText value={row.key} label="Copied S3 key" wrap />
        </Item>
      ) : null}
      {row.path ? (
        <Item label="Path">
          <CopyText value={row.path} label="Copied path" wrap />
        </Item>
      ) : null}
    </Details>
  )
}

function History({
  runs,
  tests,
  tab,
  onTab,
  now,
}: {
  runs: BackupRun[]
  tests: RestoreTest[]
  tab: HistoryTab
  onTab: (tab: HistoryTab) => void
  now: number
}) {
  return (
    <section>
      <Tabs
        value={tab}
        onValueChange={(value: unknown) => {
          const next = HISTORY_TABS.find((item) => item === value)
          if (next) onTab(next)
        }}
        className="gap-0"
      >
        <SectionHeading
          title="History"
          action={
            <TabsList className="h-8">
              <TabsTrigger
                value="runs"
                className="touch-target px-2.5 text-[13px]"
              >
                Backup runs
              </TabsTrigger>
              <TabsTrigger
                value="restore"
                className="touch-target px-2.5 text-[13px]"
              >
                Restore tests
              </TabsTrigger>
            </TabsList>
          }
        />
        <TabsContent value="runs">
          <Surface>
            {runs.length === 0 ? (
              <EmptyState
                title="No backup runs yet"
                body="Scheduled backups run daily. Back up now to run one immediately."
                className="py-8"
              />
            ) : (
              <BackupRunsTable runs={runs} now={now} />
            )}
          </Surface>
        </TabsContent>
        <TabsContent value="restore">
          <Surface>
            {tests.length === 0 ? (
              <EmptyState
                icon={DatabaseRestoreIcon}
                title="No restore tests yet"
                body="They run weekly, or now with “Run restore test”."
                className="py-8"
                action={
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setQueryParam("tab", null)}
                  >
                    View backup runs
                  </Button>
                }
              />
            ) : (
              <RestoreTestsTable tests={tests} now={now} />
            )}
          </Surface>
        </TabsContent>
      </Tabs>
    </section>
  )
}

function BackupRunsTable({ runs, now }: { runs: BackupRun[]; now: number }) {
  const [open, setOpen] = useState<string | null>(null)
  return (
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead className={cn(HEAD, "w-28 pl-4")}>Started</TableHead>
          <TableHead className={cn(HEAD, "w-32")}>Trigger</TableHead>
          <TableHead className={HEAD}>Status</TableHead>
          <TableHead className={cn(HEAD, "hidden md:table-cell")}>
            Tiers
          </TableHead>
          <TableHead className={cn(HEAD, "w-24 text-right")}>Size</TableHead>
          <TableHead
            className={cn(HEAD, "hidden w-24 text-right sm:table-cell")}
          >
            Duration
          </TableHead>
          <TableHead className="w-10 pr-3">
            <span className="sr-only">Details</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {runs.map((run) => {
          const expanded = open === run.id
          const toggle = () => setOpen(expanded ? null : run.id)
          const detailsId = `run-${run.id.replace(/[^\w-]/g, "-")}`
          return (
            <Fragment key={run.id}>
              <TableRow
                className={cn(
                  "cursor-pointer",
                  expanded && "border-b-0 bg-muted/40 hover:bg-muted/40"
                )}
                onClick={toggle}
              >
                <TableCell
                  className="pl-4 text-[13px] tabular-nums"
                  title={formatDateTime(run.startedAt)}
                >
                  {formatAge(run.startedAt, now)}
                </TableCell>
                <TableCell className="text-[13px]">
                  {triggerLabel(run.trigger)}
                </TableCell>
                <TableCell className="text-[13px] lg:max-w-0">
                  <span className="flex min-w-0 items-center gap-2">
                    <RunStatus status={run.status} />
                    {run.error ? (
                      <span className="hidden min-w-0 truncate text-xs text-muted-foreground lg:inline">
                        {run.error}
                      </span>
                    ) : null}
                  </span>
                </TableCell>
                <TableCell className="hidden text-[13px] text-muted-foreground md:table-cell">
                  {tiersLabel(run.tiers)}
                </TableCell>
                <TableCell className="text-right text-[13px] tabular-nums">
                  {formatBytes(run.encryptedBytes ?? run.unencryptedBytes)}
                </TableCell>
                <TableCell className="hidden text-right text-[13px] text-muted-foreground tabular-nums sm:table-cell">
                  {formatElapsed(run.startedAt, run.finishedAt, now, true)}
                </TableCell>
                <TableCell className="pr-3 text-right">
                  <ExpandButton
                    expanded={expanded}
                    controls={detailsId}
                    label={`backup run ${formatDateTime(run.startedAt)}`}
                    onToggle={toggle}
                  />
                </TableCell>
              </TableRow>
              {expanded ? (
                <TableRow
                  id={detailsId}
                  className="bg-muted/40 hover:bg-muted/40"
                >
                  <TableCell
                    colSpan={7}
                    className="px-4 pt-0 pb-3 whitespace-normal"
                  >
                    <Details>
                      <Item label="Started">
                        <span className="tabular-nums">
                          {formatDateTime(run.startedAt)}
                        </span>
                      </Item>
                      <Item label="Duration">
                        <span className="tabular-nums">
                          {formatElapsed(
                            run.startedAt,
                            run.finishedAt,
                            now,
                            true
                          )}
                        </span>
                      </Item>
                      <Item label="Tiers">{tiersLabel(run.tiers)}</Item>
                      <Item label="Size">
                        <span className="tabular-nums">
                          {run.encryptedBytes !== undefined
                            ? `${formatBytes(run.encryptedBytes)} encrypted · ${formatBytes(run.unencryptedBytes)} raw`
                            : formatBytes(run.unencryptedBytes)}
                        </span>
                      </Item>
                      <Item label="Release">
                        {run.releaseVersion ? (
                          <span className="font-mono">
                            {run.releaseVersion}
                          </span>
                        ) : (
                          "—"
                        )}
                      </Item>
                      {run.error ? (
                        <Item label="Error">
                          <span className="whitespace-pre-wrap text-destructive">
                            {run.error}
                          </span>
                        </Item>
                      ) : null}
                      <Item
                        label={
                          run.encryptedBytes !== undefined
                            ? "SHA-256 (age)"
                            : "SHA-256"
                        }
                      >
                        {run.sha256 ? (
                          <CopyText
                            value={run.sha256}
                            label="Copied SHA-256"
                            wrap
                          />
                        ) : (
                          "—"
                        )}
                      </Item>
                      {run.localPath ? (
                        <Item label="Local file">
                          <CopyText
                            value={run.localPath}
                            display={middleTruncate(run.localPath, 64)}
                            label="Copied path"
                            wrap
                          />
                        </Item>
                      ) : null}
                      {(run.s3Keys ?? []).map((key, index) => (
                        <Item key={key} label={index === 0 ? "S3 keys" : ""}>
                          <CopyText value={key} label="Copied S3 key" wrap />
                        </Item>
                      ))}
                    </Details>
                  </TableCell>
                </TableRow>
              ) : null}
            </Fragment>
          )
        })}
      </TableBody>
    </Table>
  )
}

function RestoreTestsTable({
  tests,
  now,
}: {
  tests: RestoreTest[]
  now: number
}) {
  const [open, setOpen] = useState<string | null>(null)
  return (
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead className={cn(HEAD, "w-28 pl-4")}>Started</TableHead>
          <TableHead className={HEAD}>Status</TableHead>
          <TableHead className={cn(HEAD, "w-24 text-right")}>Threads</TableHead>
          <TableHead
            className={cn(HEAD, "hidden w-24 text-right sm:table-cell")}
          >
            Users
          </TableHead>
          <TableHead
            className={cn(HEAD, "hidden w-28 text-right md:table-cell")}
          >
            Workspaces
          </TableHead>
          <TableHead
            className={cn(HEAD, "hidden w-28 text-right md:table-cell")}
          >
            Memories
          </TableHead>
          <TableHead
            className={cn(HEAD, "hidden w-24 text-right sm:table-cell")}
          >
            Duration
          </TableHead>
          <TableHead className="w-10 pr-3">
            <span className="sr-only">Details</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {tests.map((test) => {
          const expanded = open === test.id
          const toggle = () => setOpen(expanded ? null : test.id)
          const detailsId = `test-${test.id.replace(/[^\w-]/g, "-")}`
          return (
            <Fragment key={test.id}>
              <TableRow
                className={cn(
                  "cursor-pointer",
                  expanded && "border-b-0 bg-muted/40 hover:bg-muted/40"
                )}
                onClick={toggle}
              >
                <TableCell
                  className="pl-4 text-[13px] tabular-nums"
                  title={formatDateTime(test.startedAt)}
                >
                  {formatAge(test.startedAt, now)}
                </TableCell>
                <TableCell className="text-[13px] lg:max-w-0">
                  <span className="flex min-w-0 items-center gap-2">
                    <RunStatus status={test.status} />
                    {test.error ? (
                      <span className="hidden min-w-0 truncate text-xs text-muted-foreground lg:inline">
                        {test.error}
                      </span>
                    ) : null}
                  </span>
                </TableCell>
                <TableCell className="text-right text-[13px] tabular-nums">
                  {formatNumber(test.threadsCount)}
                </TableCell>
                <TableCell className="hidden text-right text-[13px] tabular-nums sm:table-cell">
                  {formatNumber(test.usersCount)}
                </TableCell>
                <TableCell className="hidden text-right text-[13px] tabular-nums md:table-cell">
                  {formatNumber(test.workspacesCount)}
                </TableCell>
                <TableCell className="hidden text-right text-[13px] tabular-nums md:table-cell">
                  {formatNumber(test.memoriesCount)}
                </TableCell>
                <TableCell className="hidden text-right text-[13px] text-muted-foreground tabular-nums sm:table-cell">
                  {formatElapsed(test.startedAt, test.finishedAt, now, true)}
                </TableCell>
                <TableCell className="pr-3 text-right">
                  <ExpandButton
                    expanded={expanded}
                    controls={detailsId}
                    label={`restore test ${formatDateTime(test.startedAt)}`}
                    onToggle={toggle}
                  />
                </TableCell>
              </TableRow>
              {expanded ? (
                <TableRow
                  id={detailsId}
                  className="bg-muted/40 hover:bg-muted/40"
                >
                  <TableCell
                    colSpan={8}
                    className="px-4 pt-0 pb-3 whitespace-normal"
                  >
                    <Details>
                      <Item label="Started">
                        <span className="tabular-nums">
                          {formatDateTime(test.startedAt)}
                        </span>
                      </Item>
                      <Item label="Duration">
                        <span className="tabular-nums">
                          {formatElapsed(
                            test.startedAt,
                            test.finishedAt,
                            now,
                            true
                          )}
                        </span>
                      </Item>
                      <Item label="Backup source">
                        {test.backupSource ? (
                          <CopyText
                            value={test.backupSource}
                            label="Copied backup source"
                            wrap
                          />
                        ) : (
                          "Latest backup"
                        )}
                      </Item>
                      <Item label="Restored">
                        <RestoreCounts test={test} />
                      </Item>
                      {test.error ? (
                        <Item label="Error">
                          <span className="whitespace-pre-wrap text-destructive">
                            {test.error}
                          </span>
                        </Item>
                      ) : null}
                    </Details>
                  </TableCell>
                </TableRow>
              ) : null}
            </Fragment>
          )
        })}
      </TableBody>
    </Table>
  )
}
