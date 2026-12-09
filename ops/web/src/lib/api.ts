/**
 * Typed client for the ponder-ops HTTP API (ops/internal/api). The JSON shapes
 * mirror the Go structs: ops/internal/store (runs, checks, events) and
 * ops/internal/config/public.go (PublicConfig). Times are RFC 3339 strings.
 */

// ---------------------------------------------------------------------------
// Shared records (ops/internal/store)
// ---------------------------------------------------------------------------

export type RunStatus = "running" | "ok" | "failed" | (string & {})

export type BackupRun = {
  id: string
  startedAt: string
  finishedAt?: string
  trigger: string
  status: RunStatus
  localPath?: string
  s3Keys: string[] | null
  tiers: string[] | null
  unencryptedBytes?: number
  encryptedBytes?: number
  sha256?: string
  releaseVersion?: string
  error?: string
}

export type RestoreTest = {
  id: string
  startedAt: string
  finishedAt?: string
  backupSource: string
  status: RunStatus
  threadsCount?: number
  usersCount?: number
  workspacesCount?: number
  memoriesCount?: number
  error?: string
}

export type DeployStepStatus =
  "pending" | "running" | "ok" | "failed" | "skipped"

export type DeployStep = {
  name: string
  status: DeployStepStatus | (string & {})
  message?: string
  startedAt?: string
  finishedAt?: string
}

export type DeployRun = {
  id: string
  startedAt: string
  finishedAt?: string
  actor: string
  target: string
  fromVersion?: string
  toVersion: string
  status: "running" | "ok" | "failed" | "rolled_back" | (string & {})
  preBackupId?: string
  steps: DeployStep[] | null
  error?: string
}

export type SentinelCheck = {
  checkKey: string
  status: "ok" | "failing" | (string & {})
  message: string
  checkedAt: string
  failingSince?: string
  lastAlertedAt?: string
}

export type SentinelEvent = {
  id: number
  createdAt: string
  checkKey: string
  eventType: string
  message: string
}

// ---------------------------------------------------------------------------
// Endpoint payloads
// ---------------------------------------------------------------------------

export type ServiceState = { name: string; state: string; active: boolean }

/** config.PublicInstance: GET /api/overview's and GET /api/instance's "instance". */
export type PublicInstance = { id: string; domain: string; opsDomain: string }

export type Overview = {
  instance: PublicInstance
  versions: {
    ponderChat: string
    ponderOps: string
    ponderChatUpdateAvailable?: string
    ponderOpsUpdateAvailable?: string
  }
  services: ServiceState[]
  host: {
    diskUsedPercent: number
    diskFreeBytes: number
    diskTotalBytes: number
    memUsedPercent: number
    memAvailableBytes: number
    memTotalBytes: number
    loadAvg1: number
    uptimeSeconds: number
  }
  database: {
    ok: boolean
    sizeBytes: number
    activeRuns: number
    users: number
    threads: number
    workspaces: number
    pgVersion?: string
    error?: string
  }
  ponder: {
    reachable: boolean
    draining: boolean
    /** null when Ponder Chat could not count its runs (its database did not answer) or did not answer. */
    activeRuns: number | null
    version: string
    dbOk: boolean
    workerLockHeld: boolean
    pythonReady: boolean
    webBuildPresent: boolean
    s3Enabled: boolean
    uptimeSeconds: number
    error?: string
  }
  latestBackup?: BackupRun | null
  latestRestoreTest?: RestoreTest | null
  checks: SentinelCheck[] | null
  collectedAt: string
}

export const TIERS = ["daily", "weekly", "monthly", "yearly", "manual"] as const
export type Tier = (typeof TIERS)[number]

/** backup.TierSummary. */
export type TierSummary = { count: number; latest?: string }

export type S3Object = {
  key: string
  tier: string
  filename: string
  sizeBytes: number
  lastModified: string
  releaseVersion?: string
  trigger?: string
  sha256?: string
}

export type LocalDump = {
  filename: string
  path: string
  sizeBytes: number
  modifiedAt: string
  encrypted: boolean
}

export type Backups = {
  s3Enabled: boolean
  s3Error?: string
  tiers: Partial<Record<Tier, TierSummary>>
  s3Objects: S3Object[] | null
  localDumps: LocalDump[] | null
  runs: BackupRun[] | null
  restoreTests: RestoreTest[] | null
}

export type InstalledRelease = {
  name: string
  version: string
  current: boolean
  previous: boolean
  path: string
}

export type GitHubRelease = {
  tag: string
  version: string
  name: string
  body: string
  publishedAt: string
  url: string
  prerelease: boolean
  hasAsset: boolean
  assetName: string
}

export type Releases = {
  currentVersion: string
  currentReleaseDir: string
  /** null when Ponder Chat did not answer or could not count its runs. */
  activeRuns: number | null
  draining: boolean
  ponderReachable: boolean
  ponderError?: string
  installed: InstalledRelease[] | null
  ponderReleases: GitHubRelease[] | null
  opsReleases: GitHubRelease[] | null
  githubError?: string
  githubAuthFailed?: boolean
}

export type DeployRequest = {
  version: string
  drainMode: "safe" | "force"
  timeoutSeconds?: number
  forceAfterTimeout?: boolean
}

export type LogLine = {
  timestamp: string
  unit: string
  priority: number | string
  message: string
  pid?: number | string
}

export type PublicConfig = {
  instance: PublicInstance
  server: { listen: string; dataDir: string }
  auth: {
    mode: string
    cfTeamDomain?: string
    cfAudienceConfigured: boolean
    tailscaleAllowedUsers: string[] | null
    passwordConfigured: boolean
    apiTokenCount: number
  }
  ponder: {
    rootDir: string
    internalUrl: string
    internalSecretConfigured: boolean
    db: string
  }
  github: { repo: string; tokenConfigured: boolean }
  backup: {
    schedule: string
    restoreTestWeekday: string
    localDir: string
    localKeep: number
    encryptLocal: boolean
    yearlyEnabled: boolean
    tiers: string[] | null
    ageRecipients: string[] | null
    ageRecipientCount: number
    s3: {
      endpoint: string
      region: string
      bucket: string
      pathStyle: boolean
      configured: boolean
      credentialsConfigured: boolean
    }
  }
  sentinel: {
    intervalSeconds: number
    repeatAlertHours: number
    dailySummaryTime: string
    dailySummaryTz: string
    notifyConfigured: boolean
    spendAlertUsd: number
    diskAlertPercent: number
    memoryMinFreePercent: number
    backupMaxAgeHours: number
  }
}

/** api.DRItem. */
export type DrChecklistItem = {
  id: string
  title: string
  detail: string
  critical: boolean
  paths?: string[]
  snippet?: string
}

export type Instance = {
  actor: string
  authMode: string
  config: PublicConfig
  drChecklist?: DrChecklistItem[] | null
  restoreSql?: string
}

export type Me = { actor: string; authMode: string }

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

export class ApiError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = "ApiError"
    this.status = status
  }
}

/** Reads `{ "error": "..." }` from a failed response, or falls back to the status text. */
function errorMessage(body: unknown, response: Response): string {
  if (
    typeof body === "object" &&
    body !== null &&
    "error" in body &&
    typeof body.error === "string"
  ) {
    return body.error
  }
  return `${response.status} ${response.statusText || "request failed"}`
}

async function readBody(response: Response): Promise<unknown> {
  const text = await response.text()
  if (text === "") return null
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed
  } catch {
    return text
  }
}

/**
 * Sends one request and returns the decoded JSON body. A 401 in token mode
 * means the session cookie expired: send the browser to the login page.
 */
async function request<T>(
  method: "GET" | "POST",
  path: string,
  body?: unknown
): Promise<T> {
  const response = await fetch(path, {
    method,
    credentials: "same-origin",
    headers:
      body === undefined
        ? { Accept: "application/json" }
        : { Accept: "application/json", "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const decoded = await readBody(response)
  if (!response.ok) {
    if (response.status === 401) onUnauthorized()
    throw new ApiError(response.status, errorMessage(decoded, response))
  }
  if (typeof decoded !== "object" || decoded === null) {
    throw new ApiError(response.status, `Unexpected response from ${path}`)
  }
  // The server's JSON, in the shape of the matching Go struct.
  return decoded as T
}

let redirecting = false

function onUnauthorized() {
  if (redirecting) return
  redirecting = true
  const next = window.location.pathname + window.location.search
  window.location.assign(`/auth/login?next=${encodeURIComponent(next)}`)
}

export const api = {
  me: () => request<Me>("GET", "/api/me"),
  overview: () => request<Overview>("GET", "/api/overview"),

  backups: () => request<Backups>("GET", "/api/backups"),
  runBackup: () => request<{ run: BackupRun }>("POST", "/api/backups/run"),
  runRestoreTest: (source?: string) =>
    request<{ test: RestoreTest }>(
      "POST",
      "/api/backups/restore-test",
      source ? { source } : {}
    ),
  downloadBackup: (target: { key: string } | { localFilename: string }) =>
    request<{ url: string; expiresAt?: string }>(
      "POST",
      "/api/backups/download",
      target
    ),

  releases: () => request<Releases>("GET", "/api/releases"),
  deploy: (body: DeployRequest) =>
    request<{ deployRun: DeployRun }>("POST", "/api/releases/deploy", body),
  rollback: (releaseName?: string) =>
    request<{ deployRun: DeployRun; migrationWarning?: string }>(
      "POST",
      "/api/releases/rollback",
      releaseName ? { releaseName } : {}
    ),
  selfUpdate: (version: string) =>
    request<{ deployRun: DeployRun }>("POST", "/api/releases/self-update", {
      version,
    }),

  deploys: () =>
    request<{ deploys: DeployRun[] | null }>("GET", "/api/deploys"),

  sentinelEvents: () =>
    request<{ events: SentinelEvent[] | null; checks: SentinelCheck[] | null }>(
      "GET",
      "/api/sentinel/events"
    ),
  testAlert: () =>
    request<{ ok: boolean; notified: boolean; message: string }>(
      "POST",
      "/api/sentinel/test-alert"
    ),

  instance: () => request<Instance>("GET", "/api/instance"),

  /** GET /healthz: unauthenticated liveness, used to detect a self-update restart. */
  async healthz(): Promise<{ ok: boolean; version?: string }> {
    const response = await fetch("/healthz", { cache: "no-store" })
    const body = await readBody(response)
    if (typeof body !== "object" || body === null) return { ok: false }
    const version =
      "version" in body && typeof body.version === "string"
        ? body.version
        : undefined
    return { ok: response.ok, version }
  },
}

// ---------------------------------------------------------------------------
// Server-sent events
// ---------------------------------------------------------------------------

export type StreamState = "connecting" | "open" | "reconnecting" | "closed"

export type StreamOptions<T> = {
  /** Event names to listen for (`event: step`). "message" covers unnamed events. */
  events: string[]
  decode: (data: unknown, event: string) => T | null
  onEvent: (value: T, event: string) => void
  onState?: (state: StreamState) => void
  /** Stop for good (no reconnect) after one of these events arrives. */
  terminalEvents?: string[]
  /** Upper bound for the reconnect back-off. */
  maxDelayMs?: number
}

/**
 * Subscribes to an SSE endpoint with reconnect and cleanup. EventSource
 * reconnects by itself on network errors, but gives up (readyState CLOSED)
 * on HTTP errors; this re-opens it with exponential back-off. Returns a
 * function that closes the stream.
 */
export function subscribe<T>(
  url: string,
  options: StreamOptions<T>
): () => void {
  const maxDelay = options.maxDelayMs ?? 15_000
  let source: EventSource | null = null
  let timer: number | undefined
  let attempt = 0
  let stopped = false

  const setState = (state: StreamState) => options.onState?.(state)

  const open = () => {
    if (stopped) return
    setState(attempt === 0 ? "connecting" : "reconnecting")
    const es = new EventSource(url, { withCredentials: true })
    source = es

    es.onopen = () => {
      attempt = 0
      setState("open")
    }
    es.onerror = () => {
      if (stopped) return
      if (es.readyState === EventSource.CLOSED) {
        es.close()
        scheduleReopen()
      } else {
        setState("reconnecting")
      }
    }

    for (const name of options.events) {
      es.addEventListener(name, (event) => {
        if (!(event instanceof MessageEvent)) return
        const raw: unknown = event.data
        if (typeof raw !== "string") return
        let parsed: unknown
        try {
          parsed = JSON.parse(raw)
        } catch {
          parsed = raw
        }
        const value = options.decode(parsed, name)
        if (value !== null) options.onEvent(value, name)
        if (options.terminalEvents?.includes(name)) stop()
      })
    }
  }

  const scheduleReopen = () => {
    attempt += 1
    const delay = Math.min(maxDelay, 500 * 2 ** Math.min(attempt, 6))
    setState("reconnecting")
    timer = window.setTimeout(open, delay)
  }

  const stop = () => {
    stopped = true
    window.clearTimeout(timer)
    source?.close()
    source = null
    setState("closed")
  }

  open()
  return stop
}

/** Narrows an SSE payload to a record. Values come from our own Go encoder. */
export function asRecord<T>(data: unknown): T | null {
  if (typeof data !== "object" || data === null || Array.isArray(data))
    return null
  return data as T
}

export const deployStreamUrl = (id: string) =>
  `/api/deploys/${encodeURIComponent(id)}/stream`

export function logStreamUrl(
  unit: string,
  priority: string,
  lines = 200
): string {
  const params = new URLSearchParams({ unit, lines: String(lines) })
  if (priority !== "all") params.set("priority", priority)
  return `/api/logs/stream?${params.toString()}`
}
