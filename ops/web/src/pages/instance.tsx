import type { ReactNode } from "react"
import { HugeiconsIcon } from "@hugeicons/react"

import { CodeBlock } from "@/components/console/copy"
import { LoadError, PageHeader, PageSkeleton } from "@/components/console/page"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Separator } from "@/components/ui/separator"
import { useResource } from "@/hooks/use-resource"
import { api, type DrChecklistItem, type Instance } from "@/lib/api"
import { formatDuration } from "@/lib/format"
import { Shield01Icon } from "@/lib/icons"

export function InstancePage() {
  const instance = useResource(api.instance)
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Instance info" description="Read-only view of the non-secret configuration in /etc/ponder-ops/config.toml." />
      {instance.error ? <LoadError error={instance.error} onRetry={() => void instance.refresh()} /> : null}
      {instance.data ? (
        <>
          <ConfigSummary data={instance.data} />
          <DisasterRecovery items={instance.data.drChecklist ?? []} bucket={instance.data.config.backup.s3.bucket} />
        </>
      ) : instance.loading ? (
        <PageSkeleton rows={2} />
      ) : null}
    </div>
  )
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(8rem,12rem)_1fr] items-baseline gap-3 py-1.5 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  )
}

function YesNo({ value, yes = "configured", no = "not configured" }: { value: boolean; yes?: string; no?: string }) {
  return <Badge variant={value ? "success" : "outline"}>{value ? yes : no}</Badge>
}

function Mono({ children }: { children: ReactNode }) {
  return <span className="font-mono text-xs">{children || "—"}</span>
}

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
      </CardHeader>
      <CardContent>
        <dl className="flex flex-col divide-y">{children}</dl>
      </CardContent>
    </Card>
  )
}

function ConfigSummary({ data }: { data: Instance }) {
  const { config } = data
  const { backup, sentinel, auth } = config
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Section title="Instance">
        <Row label="Instance id">
          <Mono>{config.instance.id}</Mono>
        </Row>
        <Row label="Chat domain">
          <Mono>{config.instance.domain}</Mono>
        </Row>
        <Row label="Console domain">
          <Mono>{config.instance.opsDomain}</Mono>
        </Row>
        <Row label="Listen">
          <Mono>{config.server.listen}</Mono>
        </Row>
        <Row label="Data dir">
          <Mono>{config.server.dataDir}</Mono>
        </Row>
        <Row label="Ponder root">
          <Mono>{config.ponder.rootDir}</Mono>
        </Row>
        <Row label="Internal URL">
          <Mono>{config.ponder.internalUrl}</Mono>
        </Row>
        <Row label="Internal secret">
          <YesNo value={config.ponder.internalSecretConfigured} />
        </Row>
        <Row label="Database">
          <Mono>{config.ponder.db}</Mono>
        </Row>
      </Section>

      <Section title="Access" description={`Signed in as ${data.actor}.`}>
        <Row label="Auth mode">
          <Badge variant="secondary">{auth.mode || data.authMode}</Badge>
        </Row>
        {auth.mode === "cloudflare_access" ? (
          <>
            <Row label="Team domain">
              <Mono>{auth.cfTeamDomain}</Mono>
            </Row>
            <Row label="Audience tag">
              <YesNo value={auth.cfAudienceConfigured} />
            </Row>
          </>
        ) : null}
        {auth.mode === "tailscale" ? (
          <Row label="Allowed users">
            {(auth.tailscaleAllowedUsers ?? []).length === 0 ? "Any tailnet user" : (auth.tailscaleAllowedUsers ?? []).join(", ")}
          </Row>
        ) : null}
        {auth.mode === "token" ? (
          <Row label="Password">
            <YesNo value={auth.passwordConfigured} />
          </Row>
        ) : null}
        <Row label="API tokens">{auth.apiTokenCount}</Row>
        <Row label="GitHub repo">
          <Mono>{config.github.repo}</Mono>
        </Row>
        <Row label="GitHub token">
          <YesNo value={config.github.tokenConfigured} />
        </Row>
      </Section>

      <Section title="Backups" description="pg_dump, encrypted with age, rotated across S3 tiers.">
        <Row label="Schedule">
          <Mono>{backup.schedule}</Mono>
        </Row>
        <Row label="Restore test">{backup.restoreTestWeekday || "—"}</Row>
        <Row label="Local dumps">
          <Mono>
            {backup.localDir} (keep {backup.localKeep}
            {backup.encryptLocal ? ", encrypted" : ""})
          </Mono>
        </Row>
        <Row label="S3 bucket">
          {backup.s3.configured ? <Mono>{backup.s3.bucket}</Mono> : <Badge variant="destructive">not configured</Badge>}
        </Row>
        <Row label="S3 endpoint">
          <Mono>{backup.s3.endpoint || "AWS default"}</Mono>
        </Row>
        <Row label="S3 region">
          <Mono>{backup.s3.region}</Mono>
        </Row>
        <Row label="S3 credentials">
          <YesNo value={backup.s3.credentialsConfigured} />
        </Row>
        <Row label="Tiers">
          <span className="flex flex-wrap gap-1">
            {(backup.tiers ?? []).map((tier) => (
              <Badge key={tier} variant="secondary">
                {tier}
              </Badge>
            ))}
          </span>
        </Row>
        <Row label={`age recipients (${backup.ageRecipientCount})`}>
          {(backup.ageRecipients ?? []).length === 0 ? (
            <Badge variant="destructive">none: offsite upload is refused</Badge>
          ) : (
            <span className="flex flex-col gap-0.5">
              {(backup.ageRecipients ?? []).map((key) => (
                <Mono key={key}>{key}</Mono>
              ))}
            </span>
          )}
        </Row>
      </Section>

      <Section title="Sentinel" description="Health checks and ntfy alerts.">
        <Row label="ntfy alerts">
          <YesNo value={sentinel.notifyConfigured} />
        </Row>
        <Row label="Check interval">{formatDuration(sentinel.intervalSeconds)}</Row>
        <Row label="Repeat alert">every {sentinel.repeatAlertHours}h while failing</Row>
        <Row label="Daily summary">
          {sentinel.dailySummaryTime} {sentinel.dailySummaryTz}
        </Row>
        <Row label="Disk alert">≥ {sentinel.diskAlertPercent}% used</Row>
        <Row label="Memory alert">&lt; {sentinel.memoryMinFreePercent}% free</Row>
        <Row label="Backup max age">{sentinel.backupMaxAgeHours}h</Row>
        <Row label="Spend alert">${sentinel.spendAlertUsd.toFixed(2)} / day</Row>
      </Section>
    </div>
  )
}

const ENV_BACKUP = `# Copy the state pg_dump does not cover into your password manager or a
# separate vault. Never store it next to the database dumps under the same age key.
sudo tar czf - /etc/ponder-chat/env /etc/ponder-ops/config.toml /srv/ponder-chat/domain \\
  | age -r <SEPARATE_AGE_PUBLIC_KEY> > ponder-secrets-$(date +%F).tar.gz.age`

const versioning = (bucket: string) => `# Keep deleted workspace documents recoverable for 30 days (where the provider supports versioning).
aws s3api put-bucket-versioning --bucket ${bucket || "<PONDER_S3_BUCKET>"} \\
  --versioning-configuration Status=Enabled`

const RESTORE = `age -d -i key.txt ponder_chat-<time>.dump.age > ponder_chat.dump
sudo systemctl stop ponder-chat
sudo -u postgres dropdb ponder_chat && sudo -u postgres createdb -O ponder_chat ponder_chat
sudo -u postgres pg_restore --no-owner --role=ponder_chat -d ponder_chat ponder_chat.dump
# Run the SQL below before starting ponder-chat again.
sudo systemctl start ponder-chat`

const CANCEL_RUNS = `-- Stop restored in-flight replies from calling OpenRouter again on first boot.
-- Run as postgres against ponder_chat, BEFORE starting ponder-chat.
update thread_runs
   set finished_at = now(), cancelled = true
 where finished_at is null;

-- Then look at queued background jobs and decide which to keep:
select id, task_identifier, attempts, run_at
  from graphile_worker._private_jobs
 order by run_at;`

function checklistText(item: DrChecklistItem): { title: string; detail?: string; command?: string } {
  if (typeof item === "string") return { title: item }
  return { title: item.title, detail: item.detail, command: item.command ?? item.snippet }
}

function DisasterRecovery({ items, bucket }: { items: DrChecklistItem[]; bucket: string }) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <HugeiconsIcon icon={Shield01Icon} strokeWidth={2} className="size-4" />
          Disaster recovery
        </CardTitle>
        <CardDescription>What a pg_dump does not cover, and how to bring this instance back.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <Alert>
          <HugeiconsIcon icon={Shield01Icon} strokeWidth={2} />
          <AlertTitle>/etc/ponder-chat/env is critical</AlertTitle>
          <AlertDescription>
            It holds BETTER_AUTH_SECRET and PONDER_ENCRYPTION_KEY. Without them, stored OpenRouter keys, MCP credentials and SSO secrets in the
            database cannot be decrypted. Back it up on provision and on every change.
          </AlertDescription>
        </Alert>

        {items.length > 0 ? (
          <ul className="flex flex-col gap-2 text-sm">
            {items.map((raw, index) => {
              const item = checklistText(raw)
              return (
                <li key={index} className="flex flex-col gap-1 rounded-lg border px-3 py-2">
                  <span className="font-medium">{item.title}</span>
                  {item.detail ? <span className="text-muted-foreground">{item.detail}</span> : null}
                  {item.command ? <CodeBlock code={item.command} /> : null}
                </li>
              )
            })}
          </ul>
        ) : null}

        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">1. Back up the environment and config</h3>
          <CodeBlock code={ENV_BACKUP} />
        </div>
        <Separator />
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">2. Turn on bucket versioning for attached files</h3>
          <p className="text-sm text-muted-foreground">
            Chat files are never deleted, but workspace documents are. Versioning with a 30-day noncurrent expiry lets a point-in-time restore get
            them back. RAG Max sources may need reconciling after a restore.
          </p>
          <CodeBlock code={versioning(bucket)} />
        </div>
        <Separator />
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">3. Restore a dump on a new server</h3>
          <CodeBlock code={RESTORE} />
        </div>
        <Separator />
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">4. Cancel in-flight replies from the dump</h3>
          <CodeBlock code={CANCEL_RUNS} label="Copied SQL" />
        </div>
      </CardContent>
    </Card>
  )
}
