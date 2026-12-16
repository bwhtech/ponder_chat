import { useId, useState, type ReactNode } from "react"
import { cn } from "cn"
import { toast } from "sonner"

import { CodeBlock, CopyText } from "@/components/console/copy"
import {
  Banner,
  Chevron,
  DetailRow,
  DisclosureButton,
  LoadError,
  PageHeader,
  SectionHeading,
  StaleNotice,
  Surface,
  SurfaceTitle,
} from "@/components/console/page"
import { Chip, StatusText } from "@/components/console/status"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useConsole } from "@/hooks/use-console"
import { api, type DrChecklistItem, type Instance } from "@/lib/api"
import {
  authModeLabel,
  capitalize,
  formatDollars,
  formatDuration,
  formatEvery,
  plural,
  weekdayPlural,
} from "@/lib/format"
import { Shield01Icon } from "@/lib/icons"
import { useQueryChoice } from "@/lib/router"

const TABS = ["config", "recovery"] as const
type Tab = (typeof TABS)[number]

export function InstancePage() {
  const { instance } = useConsole()
  const [tab, setTab] = useQueryChoice<Tab>("tab", TABS, "config")
  const data = instance.data
  return (
    <div className="space-y-8">
      <PageHeader
        title="Instance info"
        description={
          tab === "recovery" ? (
            "What to keep safe, and how to restore this instance on a new server."
          ) : (
            <>
              Read-only view of{" "}
              <span className="font-mono text-[13px] text-foreground/80">
                /etc/ponder-ops/config.toml
              </span>{" "}
              — restart ponder-ops after editing.
            </>
          )
        }
      />
      {data ? (
        <>
          <StaleNotice resource={instance} />
          <Tabs
            value={tab}
            onValueChange={(value: unknown) => {
              const next = TABS.find((item) => item === value)
              if (next) setTab(next)
            }}
            className="gap-5"
          >
            <TabsList className="h-8">
              <TabsTrigger
                value="config"
                className="touch-target px-3 text-[13px]"
              >
                Configuration
              </TabsTrigger>
              <TabsTrigger
                value="recovery"
                className="touch-target px-3 text-[13px]"
              >
                Recovery runbook
              </TabsTrigger>
            </TabsList>
            <TabsContent value="config">
              <Configuration data={data} />
            </TabsContent>
            <TabsContent value="recovery">
              <Runbook
                items={data.drChecklist ?? []}
                backupBucket={data.config.backup.s3.bucket}
                restoreSql={data.restoreSql}
                checkIntervalSeconds={data.config.sentinel.intervalSeconds}
              />
            </TabsContent>
          </Tabs>
        </>
      ) : instance.error ? (
        <LoadError
          thing="Instance info"
          error={instance.error}
          onRetry={() => void instance.refresh()}
        />
      ) : (
        <ConfigurationSkeleton />
      )}
    </div>
  )
}

/** A settings card: title, then label/value rows with full-bleed dividers (as on Overview). */
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Surface>
      <SurfaceTitle>{title}</SurfaceTitle>
      <dl className="divide-y border-t">{children}</dl>
    </Surface>
  )
}

/** A technical value: mono, copyable, wrapped (never cut off). */
function Value({
  value,
  label,
}: {
  value: string | null | undefined
  label: string
}) {
  if (!value) return <span className="text-muted-foreground">—</span>
  return <CopyText value={value} label={`Copied ${label}`} wrap />
}

/** Not set up yet, with the config key that sets it. */
function NotConfigured({ hint }: { hint: ReactNode }) {
  return (
    <span className="flex flex-col gap-0.5">
      <StatusText tone="warning">Not configured</StatusText>
      <span className="text-muted-foreground">{hint}</span>
    </span>
  )
}

function Configured({ value }: { value: boolean }) {
  return value ? (
    <StatusText tone="success">Configured</StatusText>
  ) : (
    <StatusText tone="muted">Not configured</StatusText>
  )
}

function Configuration({ data }: { data: Instance }) {
  return (
    // DOM order is the phone order (Technical details last); the grid puts it under Instance & access on desktop.
    <div className="grid items-start gap-4 lg:grid-cols-2 lg:grid-rows-[auto_1fr]">
      <div className="lg:col-start-1 lg:row-start-1">
        <InstanceAccess data={data} />
      </div>
      <div className="space-y-4 lg:col-start-2 lg:row-span-2 lg:row-start-1">
        <BackupSettings data={data} />
        <Monitoring data={data} />
      </div>
      <div className="lg:col-start-1 lg:row-start-2">
        <TechnicalDetails data={data} />
      </div>
    </div>
  )
}

function InstanceAccess({ data }: { data: Instance }) {
  const { config } = data
  const { auth } = config
  const mode = auth.mode || data.authMode
  return (
    <Section title="Instance & access">
      <DetailRow label="Instance ID">
        <Value value={config.instance.id} label="instance ID" />
      </DetailRow>
      <DetailRow label="Chat domain">
        <Value value={config.instance.domain} label="chat domain" />
      </DetailRow>
      <DetailRow label="Console domain">
        <Value value={config.instance.opsDomain} label="console domain" />
      </DetailRow>
      <DetailRow label="Auth mode">{authModeLabel(mode)}</DetailRow>
      {mode === "cloudflare_access" ? (
        <>
          <DetailRow label="Team domain">
            <Value value={auth.cfTeamDomain} label="team domain" />
          </DetailRow>
          <DetailRow label="Audience tag">
            <Configured value={auth.cfAudienceConfigured} />
          </DetailRow>
        </>
      ) : null}
      {mode === "tailscale" ? (
        <DetailRow label="Allowed users">
          {(auth.tailscaleAllowedUsers ?? []).length === 0
            ? "Any tailnet user"
            : (auth.tailscaleAllowedUsers ?? []).join(", ")}
        </DetailRow>
      ) : null}
      <DetailRow label="Signed in as">{data.actor || "—"}</DetailRow>
      {mode === "token" ? (
        <DetailRow label="Password">
          <Configured value={auth.passwordConfigured} />
        </DetailRow>
      ) : null}
      <DetailRow label="API tokens">
        <span className="tabular-nums">{auth.apiTokenCount}</span>
      </DetailRow>
    </Section>
  )
}

function BackupSettings({ data }: { data: Instance }) {
  const { backup } = data.config
  const [showKeys, setShowKeys] = useState(false)
  const keysId = useId()
  const keys = backup.ageRecipients ?? []
  const tiers = (backup.tiers ?? []).map(capitalize).join(" · ")
  return (
    <Section title="Backups">
      <DetailRow label="Schedule">
        {backup.schedule ? (
          <span className="tabular-nums">{backup.schedule} UTC daily</span>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </DetailRow>
      <DetailRow label="Restore test">
        {weekdayPlural(backup.restoreTestWeekday)}
      </DetailRow>
      <DetailRow label="Local retention">
        {plural(backup.localKeep, "dump")}
        <span className="text-muted-foreground">
          {" "}
          · {backup.encryptLocal ? "Age-encrypted" : "Unencrypted"}
        </span>
      </DetailRow>
      <DetailRow
        label="Offsite encryption"
        action={
          keys.length > 0 ? (
            <DisclosureButton
              open={showKeys}
              onToggle={() => setShowKeys((value) => !value)}
              controls={keysId}
            >
              {showKeys ? "Hide" : "Show"}
            </DisclosureButton>
          ) : null
        }
      >
        {keys.length === 0 ? (
          <StatusText tone="destructive">
            No age key · offsite uploads are refused
          </StatusText>
        ) : (
          <>
            {plural(backup.ageRecipientCount || keys.length, "age public key")}
            {showKeys ? (
              <span id={keysId} className="mt-1.5 flex flex-col gap-1">
                {keys.map((key) => (
                  <CopyText
                    key={key}
                    value={key}
                    display={`${key.slice(0, 16)}…${key.slice(-8)}`}
                    label="Copied age public key"
                  />
                ))}
              </span>
            ) : null}
          </>
        )}
      </DetailRow>
      {backup.s3.configured ? (
        <>
          <DetailRow label="Offsite S3">
            <Value value={backup.s3.bucket} label="bucket" />
          </DetailRow>
          <DetailRow label="S3 region">
            <Value value={backup.s3.region} label="region" />
          </DetailRow>
          <DetailRow label="S3 endpoint">
            {backup.s3.endpoint ? (
              <Value value={backup.s3.endpoint} label="endpoint" />
            ) : (
              "AWS default"
            )}
          </DetailRow>
          <DetailRow label="S3 credentials">
            <Configured value={backup.s3.credentialsConfigured} />
          </DetailRow>
          <DetailRow label="Tiers">{tiers || "—"}</DetailRow>
        </>
      ) : (
        <DetailRow label="Offsite S3">
          <NotConfigured
            hint={
              <>
                Set <span className="font-mono">backup.s3</span> in config.toml
              </>
            }
          />
        </DetailRow>
      )}
    </Section>
  )
}

function Monitoring({ data }: { data: Instance }) {
  const { sentinel } = data.config
  const [sending, setSending] = useState(false)

  const sendTestAlert = async () => {
    setSending(true)
    try {
      const result = await api.testAlert()
      if (result.notified)
        toast.success("Test alert sent", { description: result.message })
      else
        toast.warning("Test alert not delivered", {
          description: result.message,
        })
    } catch (error) {
      toast.error("Could not send the test alert", {
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setSending(false)
    }
  }

  return (
    <Section title="Monitoring & alerts">
      <DetailRow label="Check interval">
        {formatEvery(sentinel.intervalSeconds)}
      </DetailRow>
      <DetailRow label="Repeat alerts">
        {formatEvery(sentinel.repeatAlertHours * 3_600)}
      </DetailRow>
      <DetailRow label="Daily summary">
        <span className="tabular-nums">{sentinel.dailySummaryTime}</span>{" "}
        {sentinel.dailySummaryTz}
      </DetailRow>
      <DetailRow label="Thresholds">
        <span className="flex flex-col gap-0.5 tabular-nums">
          {[
            `Disk ≥ ${sentinel.diskAlertPercent}%`,
            `Free memory < ${sentinel.memoryMinFreePercent}%`,
            `Backup older than ${sentinel.backupMaxAgeHours}h`,
            `Spend > ${formatDollars(sentinel.spendAlertUsd)}/day`,
          ].map((item) => (
            <span key={item} className="whitespace-nowrap">
              {item}
            </span>
          ))}
        </span>
      </DetailRow>
      <DetailRow
        label="ntfy alerts"
        action={
          sentinel.notifyConfigured ? (
            <Button
              size="xs"
              variant="outline"
              disabled={sending}
              onClick={() => void sendTestAlert()}
            >
              {sending ? <Spinner data-icon="inline-start" /> : null}
              Send test alert
            </Button>
          ) : null
        }
      >
        {sentinel.notifyConfigured ? (
          <StatusText tone="success">Configured</StatusText>
        ) : (
          <NotConfigured
            hint={
              <>
                Set <span className="font-mono">sentinel.notify_url</span> in
                config.toml
              </>
            }
          />
        )}
      </DetailRow>
    </Section>
  )
}

function TechnicalDetails({ data }: { data: Instance }) {
  const { config } = data
  const [open, setOpen] = useState(false)
  const id = useId()
  return (
    <Surface>
      <h2>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((value) => !value)}
          className="flex min-h-12 w-full items-center gap-3 px-4 py-3 text-left transition-colors duration-150 outline-none hover:bg-muted/40 focus-visible:bg-muted/50 motion-reduce:transition-none"
        >
          <span className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-baseline sm:gap-2">
            <span className="text-sm font-semibold">Technical details</span>
            <span className="text-[13px] font-normal text-muted-foreground">
              Paths, GitHub, internal URL
            </span>
          </span>
          <Chevron open={open} className="size-4" />
        </button>
      </h2>
      {open ? (
        <dl id={id} className="divide-y border-t">
          <DetailRow label="GitHub repo">
            <Value value={config.github.repo} label="GitHub repo" />
          </DetailRow>
          <DetailRow label="GitHub token">
            <Configured value={config.github.tokenConfigured} />
          </DetailRow>
          <DetailRow label="Listen address">
            <Value value={config.server.listen} label="listen address" />
          </DetailRow>
          <DetailRow label="Data directory">
            <Value value={config.server.dataDir} label="data directory" />
          </DetailRow>
          <DetailRow label="Ponder root">
            <Value value={config.ponder.rootDir} label="Ponder root" />
          </DetailRow>
          <DetailRow label="Local backups path">
            <Value value={config.backup.localDir} label="backups path" />
          </DetailRow>
          <DetailRow label="Internal URL">
            <Value value={config.ponder.internalUrl} label="internal URL" />
          </DetailRow>
          <DetailRow label="Internal secret">
            <Configured value={config.ponder.internalSecretConfigured} />
          </DetailRow>
          <DetailRow label="Database">
            {config.ponder.db ? (
              <Value value={config.ponder.db} label="database" />
            ) : (
              <span className="flex flex-col gap-0.5">
                <StatusText tone="muted">Not configured</StatusText>
                <span className="text-muted-foreground">
                  Set <span className="font-mono">ponder.db_dsn</span> for
                  database stats on Overview
                </span>
              </span>
            )}
          </DetailRow>
        </dl>
      ) : null}
    </Surface>
  )
}

function ConfigurationSkeleton() {
  const rows = (count: number) =>
    Array.from({ length: count }, (_, index) => (
      <div
        key={index}
        className="grid grid-cols-1 gap-x-4 gap-y-1 px-4 py-2.5 sm:grid-cols-[9.5rem_minmax(0,1fr)]"
      >
        <span className="flex h-[1lh] items-center text-[13px]">
          <Skeleton className="h-3 w-20" />
        </span>
        <span className="flex h-[1lh] items-center text-[13px]">
          <Skeleton className="h-3 w-36" />
        </span>
      </div>
    ))
  return (
    <div className="space-y-5" aria-busy="true" aria-label="Loading">
      <Skeleton className="h-8 w-64" />
      <div className="grid items-start gap-4 lg:grid-cols-2">
        {[7, 6].map((count, index) => (
          <Surface key={index}>
            <div className="flex min-h-11 items-center px-4 pt-3 pb-1.5">
              <Skeleton className="h-3.5 w-32" />
            </div>
            <div className="divide-y border-t">{rows(count)}</div>
          </Surface>
        ))}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Recovery runbook
// ---------------------------------------------------------------------------

const ENV_BACKUP = `# Copy the state pg_dump does not cover into your password manager or a
# separate vault. Never store it next to the database dumps under the same age key.
sudo tar czf - /etc/ponder-chat/env /etc/ponder-ops/config.toml /srv/ponder-chat/domain \\
  | age -r <SEPARATE_AGE_PUBLIC_KEY> > ponder-secrets-$(date +%F).tar.gz.age`

const ATTACHMENT_VERSIONING = `# The attachment bucket is PONDER_S3_BUCKET in /etc/ponder-chat/env,
# not the backup bucket. Turn on versioning:
aws s3api put-bucket-versioning --bucket "$PONDER_S3_BUCKET" \\
  --versioning-configuration Status=Enabled

# Then keep replaced or deleted versions for 30 days:
aws s3api put-bucket-lifecycle-configuration --bucket "$PONDER_S3_BUCKET" \\
  --lifecycle-configuration '{"Rules":[{"ID":"keep-deleted-30d","Status":"Enabled",
    "Filter":{},"NoncurrentVersionExpiration":{"NoncurrentDays":30}}]}'`

const RESTORE_ENCRYPTED = `age -d -i key.txt ponder_chat-<time>.dump.age > ponder_chat.dump
sudo systemctl stop ponder-chat
sudo -u postgres dropdb ponder_chat && sudo -u postgres createdb -O ponder_chat ponder_chat
sudo -u postgres pg_restore --no-owner --role=ponder_chat -d ponder_chat ponder_chat.dump
# Leave ponder-chat stopped. Cancel in-flight replies (next step) first.`

const RESTORE_LOCAL = `sudo systemctl stop ponder-chat
sudo -u postgres dropdb ponder_chat && sudo -u postgres createdb -O ponder_chat ponder_chat
sudo -u postgres pg_restore --no-owner --role=ponder_chat -d ponder_chat ponder_chat-<time>.dump
# Leave ponder-chat stopped. Cancel in-flight replies (next step) first.`

const START = `sudo systemctl start ponder-chat
sudo journalctl -u ponder-chat -f   # watch it come up; Ctrl-C to stop watching`

const CANCEL_RUNS = `-- Stop restored in-flight replies from calling OpenRouter again on first boot.
-- Run as postgres against ponder_chat, BEFORE starting ponder-chat.
update thread_runs
   set finished_at = now(), cancelled = true
 where finished_at is null;

-- Then look at queued background jobs and decide which to keep:
select id, task_identifier, attempts, run_at
  from graphile_worker._private_jobs
 order by run_at;`

/** One way through a step (for example, an encrypted or a plain dump): a title, a line of prose, its commands. */
type StepPath = { id: string; title: ReactNode; body: ReactNode; code: string }

type Step = {
  id: string
  title: string
  critical?: boolean
  body?: ReactNode
  paths?: StepPath[]
  code?: string
  codeLabel?: string
}

function Runbook({
  items,
  backupBucket,
  restoreSql,
  checkIntervalSeconds,
}: {
  items: DrChecklistItem[]
  backupBucket: string
  restoreSql?: string
  checkIntervalSeconds: number
}) {
  const checklist: Step[] = items.map((item) => ({
    id: `item-${item.id}`,
    title: item.title,
    critical: item.critical,
    body: (
      <>
        {item.detail ? <p>{item.detail}</p> : null}
        {(item.paths ?? []).length > 0 ? (
          <ul className="flex flex-col gap-0.5">
            {(item.paths ?? []).map((path) => (
              <li key={path}>
                <CopyText value={path} label="Copied path" />
              </li>
            ))}
          </ul>
        ) : null}
      </>
    ),
    code: item.snippet,
  }))

  const steps: Step[] = [
    {
      id: "env",
      title: "Back up the environment and config",
      code: ENV_BACKUP,
    },
    {
      id: "versioning",
      title: "Protect workspace documents in attachment storage",
      body: (
        <>
          <p>
            Ponder Chat stores uploaded files in its own bucket,{" "}
            <span className="font-mono text-foreground">PONDER_S3_BUCKET</span>{" "}
            (set in{" "}
            <span className="font-mono text-foreground">
              /etc/ponder-chat/env
            </span>
            ).{" "}
            {backupBucket ? (
              <>
                That is a different bucket from the database backups (
                <span className="font-mono text-foreground">
                  {backupBucket}
                </span>
                ).
              </>
            ) : (
              <>
                That is a different bucket from the database backups (
                <span className="font-mono text-foreground">backup.s3</span>).
              </>
            )}
          </p>
          <p>
            Chat files are never deleted, but workspace documents are.
            Versioning plus a 30-day noncurrent-version rule lets a
            point-in-time restore get them back. RAG Max sources may need
            reconciling after a restore.
          </p>
        </>
      ),
      code: ATTACHMENT_VERSIONING,
    },
    {
      id: "restore",
      title: "Restore a dump on a new server",
      body: (
        <p>
          Ponder Chat stays stopped through this step and the next one. Pick the
          path that matches the file you have.
        </p>
      ),
      paths: [
        {
          id: "encrypted",
          title: (
            <>
              From an encrypted S3 backup (
              <span className="font-mono">.dump.age</span>)
            </>
          ),
          body: "Decrypt it with the age private key first, then restore the decrypted dump.",
          code: RESTORE_ENCRYPTED,
        },
        {
          id: "local",
          title: (
            <>
              From an unencrypted local backup (
              <span className="font-mono">.dump</span>)
            </>
          ),
          body: (
            <>
              Skip decryption and pass the{" "}
              <span className="font-mono text-foreground">.dump</span> file
              straight to{" "}
              <span className="font-mono text-foreground">pg_restore</span>.
            </>
          ),
          code: RESTORE_LOCAL,
        },
      ],
    },
    {
      id: "cancel",
      title: "Cancel in-flight replies from the dump",
      body: (
        <p>
          Run this while ponder-chat is still stopped, so restored replies do
          not call OpenRouter again.
        </p>
      ),
      code: restoreSql || CANCEL_RUNS,
      codeLabel: "Copied SQL",
    },
    {
      id: "start",
      title: "Start Ponder Chat",
      body: (
        <p>
          Only after the previous step. Then check Overview: required services
          (ponder-chat, postgresql, caddy) should be running; optional services
          such as jaeger may remain off. Health checks update on your configured
          check interval (currently {formatDuration(checkIntervalSeconds)}).
        </p>
      ),
      code: START,
    },
  ]

  return (
    <div className="space-y-8">
      <Banner
        tone="warning"
        icon={Shield01Icon}
        title="Back up /etc/ponder-chat/env separately"
        body={
          <>
            It holds{" "}
            <span className="font-mono text-foreground">
              BETTER_AUTH_SECRET
            </span>{" "}
            and{" "}
            <span className="font-mono text-foreground">
              PONDER_ENCRYPTION_KEY
            </span>
            . Without them, stored OpenRouter keys, MCP credentials and SSO
            secrets in the database cannot be decrypted. Back it up on provision
            and on every change.
          </>
        }
      />
      {checklist.length > 0 ? (
        <section>
          <SectionHeading title="Checklist" />
          <StepList steps={checklist} numbered={false} defaultOpen={null} />
        </section>
      ) : null}
      <section>
        <SectionHeading title="Restore steps" />
        <StepList steps={steps} numbered defaultOpen={steps[0]?.id ?? null} />
      </section>
    </div>
  )
}

function StepList({
  steps,
  numbered,
  defaultOpen,
}: {
  steps: Step[]
  numbered: boolean
  defaultOpen: string | null
}) {
  const [open, setOpen] = useState<Set<string>>(
    () => new Set(defaultOpen ? [defaultOpen] : [])
  )
  const baseId = useId()
  const toggle = (id: string) =>
    setOpen((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  return (
    <Surface className="divide-y">
      {steps.map((step, index) => {
        const expanded = open.has(step.id)
        const panelId = `${baseId}-${step.id}`
        return (
          <div key={step.id}>
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls={panelId}
              onClick={() => toggle(step.id)}
              className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors duration-150 outline-none hover:bg-muted/40 focus-visible:bg-muted/50 motion-reduce:transition-none"
            >
              {numbered ? (
                <span className="flex size-5 shrink-0 items-center justify-center rounded-full border text-xs font-medium text-muted-foreground tabular-nums">
                  {index + 1}
                </span>
              ) : null}
              <span className="min-w-0 flex-1 text-sm font-medium">
                {step.title}
              </span>
              {step.critical ? <Chip tone="warning">Critical</Chip> : null}
              <Chevron open={expanded} className="size-4" />
            </button>
            {expanded ? (
              <div
                id={panelId}
                className={cn(
                  "flex min-w-0 flex-col gap-3 pr-4 pb-4 pl-4 text-[13px] text-pretty text-muted-foreground",
                  numbered && "sm:pl-12"
                )}
              >
                {step.body ? (
                  <div className="flex max-w-prose flex-col gap-3">
                    {step.body}
                  </div>
                ) : null}
                {(step.paths ?? []).map((path) => (
                  <div key={path.id} className="flex min-w-0 flex-col gap-2">
                    <h3 className="text-[13px] font-medium text-foreground">
                      {path.title}
                    </h3>
                    <p className="max-w-prose">{path.body}</p>
                    <CodeBlock code={path.code} label={step.codeLabel} />
                  </div>
                ))}
                {step.code ? (
                  <CodeBlock code={step.code} label={step.codeLabel} />
                ) : null}
              </div>
            ) : null}
          </div>
        )
      })}
    </Surface>
  )
}
