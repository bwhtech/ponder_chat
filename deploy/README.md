# Deploy: one Ubuntu VM

Ponder Chat runs on one VM: Caddy, the Node server (with the workflow worker in the same process), and PostgreSQL. Python runs in Deno processes that the server starts. Next to it, `ponder-ops` (an **optional** standalone Go binary) provides the operator console: backups, health checks, releases and logs (docs/ops-console-plan.md). You do not need `ponder-ops` for local development (`npm run dev`), and a VM can also run without it using `deploy.sh` + `backup.sh`/`sentinel.sh`.

```
Internet ──443──▶ Caddy ──127.0.0.1:3500──▶ ponder-chat (Node, systemd) ──▶ PostgreSQL 18 (localhost)
                   │                          ├─ workflow worker (graphile-worker, same DB)
                   │                          └─ deno: Python sandbox, one process per run
                   ├─ blocks /.well-known/workflow/*, /_internal/*, /health/deep
                   └─ ops.<domain> (optional) ──127.0.0.1:3501──▶ ponder-ops ──▶ S3/R2, GitHub, ntfy
                                  (or WireGuard / Tailscale / SSH)  └─ sudo ponder-ops-helper (root, 6 commands)
```

| File                                         | Job                                                                                                                                                                    |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `provision.sh`                               | Sets up a fresh server once, as root. Can run again.                                                                                                                   |
| `reliability.sh`                             | Restarts Caddy and PostgreSQL after a crash, and sets the hours for security updates and reboots. `provision.sh` runs it; on an existing server, run it alone as root. |
| `deploy.sh`                                  | Runs on the build machine. Copies the code and runs `release.sh` on the server.                                                                                        |
| `release.sh`                                 | Builds a release, migrates, switches, checks health, rolls back if the check fails.                                                                                    |
| `ponder-chat.service`                        | The systemd unit.                                                                                                                                                      |
| `Caddyfile`                                  | HTTPS, the blocked workflow route, the visitor's address, and requests held during a restart.                                                                          |
| `cloudflare-ips`                             | Cloudflare's ranges: the only peers whose `CF-Connecting-IP` Caddy trusts.                                                                                             |
| `backup.sh` + timer                          | A nightly dump, encrypted off-site copy, restore test on Sundays.                                                                                                      |
| `sentinel.sh` + timers                       | Checks every 5 minutes and a daily summary, sent to a phone through ntfy.                                                                                              |
| `jaeger.sh`, `jaeger.service`, `jaeger.yaml` | Jaeger, which keeps a trace of each reply for 7 days. Installed by hand, once, not by a deploy.                                                                        |
| `ponder-ops.service`                         | The ops console's unit. Installed by `provision.sh` only.                                                                                                              |
| `ponder-ops-helper`                          | The only command that `ponder-ops` may run as root. Installed by `provision.sh` only.                                                                                  |
| `sudoers-ponder-ops`                         | `/etc/sudoers.d/90-ponder-ops`: the helper's commands, nothing else.                                                                                                   |
| `config.toml.example`                        | `/etc/ponder-ops/config.toml`, with every setting explained.                                                                                                           |
| `test-ops-helper.sh`                         | Dry tests for the helper. Run `bash deploy/test-ops-helper.sh` after you change it.                                                                                    |

## First time

1. Create the server (Ubuntu 24.04 or later). Add the deploy key to root.
2. Point DNS at it. Until DNS is ready, use `<ip>.sslip.io` as the domain.
3. Copy the `deploy/` folder and run the setup:

   ```bash
   scp -r deploy root@<ip>:
   ssh root@<ip> 'DOMAIN=chat.example.org OPS_DOMAIN=ops.example.org DEPLOY_KEY="$(cat ~/.ssh/authorized_keys | head -1)" bash deploy/provision.sh'
   ```

   `OPS_DOMAIN` is optional: leave it out when you reach the console through WireGuard, Tailscale or an SSH tunnel, or when you do not install `ponder-ops`. Other options: `INSTANCE_ID` (the slug in S3 keys; default from the domain, such as `chat-example-org`), `OPS_AUTH` (`cloudflare_access`, `tailscale` or `token`) and `AGE_RECIPIENT` (the backups' age public key). See the top of `provision.sh`.

   After this, root cannot log in over SSH. Use `deploy@<ip>`.

4. Fill in the `FILL_IN` values in `/etc/ponder-chat/env`: the OpenRouter key and the email settings. Add `NOTIFY_URL` for alerts. For the OpenRouter key, you can instead leave `OPENROUTER_API_KEY` empty and paste the key in `/admin`, Settings, after you sign in as an admin. There it is saved encrypted.
5. If Cloudflare proxies the domain, run `touch /srv/ponder-chat/cloudflare` on the server. The next deploy makes Caddy refuse every connection that does not come from Cloudflare (`deploy/cloudflare-ips`). Do not do this while the domain is `<ip>.sslip.io` or not proxied.
6. Deploy: `deploy/deploy.sh deploy@<ip>`.
7. _(Optional)_ Set up the ops console (below, "Ops console (ponder-ops, optional)").
8. Invite people:

   ```bash
   ssh deploy@<ip>
   cd /srv/ponder-chat/current && set -a && . /etc/ponder-chat/env && set +a
   npx tsx scripts/invite.ts add someone@example.org "Pilot group 1"
   ```

## Deploy and roll back

`deploy/deploy.sh deploy@<ip>` deploys the working tree, including files that are not committed (the script says how many). A deploy:

1. Copies the code to `/srv/ponder-chat/releases/<time>-<commit>/`.
2. Runs `npm ci`. Sets up the Python sandbox, or reuses the previous release's when its package lists did not change. Builds.
3. Runs the workflow migrations. The app runs its own migrations when it starts.
4. Installs the units, the scripts and the Caddyfile from the release.
5. Points `/srv/ponder-chat/current` at the release and restarts the service.
6. Waits up to 60 seconds for `/health`. If it fails, points `current` back at the previous release and restarts that one.

A deploy that changes any step under `server/workflow/`, or the order in which a reply calls them, fails the replies that run during it: the new code can't replay their steps. That includes a renamed step function, such as one in `model-call.ts`, `steps.ts`, `connectors.ts`, `approvals.ts` or `loop.ts`, and a change to when the compaction guard (`context-guard.ts`) summarizes. The sweep marks each such reply failed within a minute, and a page that follows it shows Retry (README, "Durable replies"). To avoid this, deploy when no reply is running:

```bash
sudo -u postgres psql -Atd ponder_chat -c "select count(*) from thread_runs where finished_at is null"
sudo -u postgres psql -Atd ponder_chat -c "select count(*) from schedules where enabled and next_run_at <= now() + interval '2 minutes'"
```

Deploy when both counts are 0. The second count is the Schedules that run in the next 2 minutes: each one starts a reply, and a deploy in that time can fail it. If it is not 0, wait a few minutes and check again.

To roll back by hand: `ln -sfn /srv/ponder-chat/releases/<old> /srv/ponder-chat/current && sudo systemctl restart ponder-chat`. A release whose database migration changed tables may not run against the newer tables.

## What survives what

| Event                                                       | What people see                                                                                                                                                                                                             |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A deploy or `systemctl restart`                             | The server finishes the step in progress for up to 10 seconds, then stops. Caddy holds new requests until the new server answers (up to 30 seconds). A reply that was being written goes on, and the page reconnects to it. |
| The server crashes                                          | systemd starts it again in 2 seconds. It releases the jobs that the crashed process held, and the cut-off step runs again. The page drops the partial text of that step.                                                    |
| The VM reboots (security updates, at 03:00 IST when needed) | The same as a crash, after the boot.                                                                                                                                                                                        |
| The browser's connection drops                              | The page reconnects and keeps the reply. Reconnects wait up to 30 seconds for the server.                                                                                                                                   |
| The model fails 3 times                                     | The reply ends with what it wrote so far, and an error with Retry. The run is marked failed, so the error and Retry also show when the thread is opened later.                                                              |
| PostgreSQL stops                                            | `/health` answers 503 and an alert goes out. systemd restarts PostgreSQL if it crashes.                                                                                                                                     |
| The disk fails, or the VM is lost                           | Restore the latest off-site backup on a new VM (below). Everything since that backup is lost.                                                                                                                               |

## Monitoring

After the cut-over to ponder-ops (below), ponder-ops runs these checks, alerts and the daily summary instead, and shows them in the console (docs/ops-console-plan.md, "Replacing `sentinel.sh`"). Before it, `sentinel.sh` runs every 5 minutes. It sends an alert to `NOTIFY_URL` (an ntfy topic) when a check fails, again every 6 hours while it fails, and once when it is fixed.

| Check        | Alerts when                                                                                                                 |
| ------------ | --------------------------------------------------------------------------------------------------------------------------- |
| Services     | `ponder-chat`, `caddy` or `postgresql` is not running                                                                       |
| Health       | `/health` fails on 127.0.0.1, or on `https://<domain>`. The alert has the cause, and says whether Caddy on the server works |
| Disk, memory | The disk is 85% full; less than 10% of memory is free                                                                       |
| Backup       | No backup in 26 hours                                                                                                       |
| Replies      | Any reply failed in the last 15 minutes; a reply has run for over 15 minutes                                                |
| Queue        | A workflow job failed 3 times                                                                                               |
| Spend        | OpenRouter spend today is over `SPEND_ALERT_USD` (default $10)                                                              |

ponder-ops checks a new service or health failure twice more, a minute apart, before it alerts, so a restart or a short network problem sends nothing. The journal keeps each one (`checking again`).

If Cloudflare challenges visitors on the domain ("Just a moment..."), ponder-ops cannot get past it. The public check then passes when Caddy on the server works, with a note in the console, but it does not see problems between Cloudflare and the server. Exempt `/health` from the challenge in Cloudflare.

Every morning at 09:00 IST it sends a summary: people, replies, failures, spend, the top 3 spenders, people out of credits, requests for more credits that wait for an answer, invites, disk and backups.

The app also sends to `NOTIFY_URL` when a person asks for more credits. The message has their name and today's credits, and a link to `/admin/requests`.

The VM cannot report that it is down. Add a free external uptime check on `https://<domain>/health`, such as UptimeRobot or Better Stack.

To set up phone and browser alerts with [ntfy](https://ntfy.sh) (free, no account needed):

1. Pick a long random topic name, such as `ponder-chat-<random hex>`, and set `notify_url = "https://ntfy.sh/<that name>"` in `/etc/ponder-ops/config.toml` (and `NOTIFY_URL` in `/etc/ponder-chat/env` for credit requests). Anyone who knows the topic name can read or post to it; alerts carry no chat content.
2. On iOS or Android, install the **ntfy** app, allow notifications, tap **+** (_Subscribe to topic_), and paste the topic name (server `https://ntfy.sh`). On desktop, open `https://ntfy.sh/<that name>` in a browser.
3. Click **Send test alert** on the console's Overview page to confirm delivery. Failures arrive as `high` priority (buzzes immediately); recoveries and the 09:00 IST daily summary arrive as `low` priority (quiet). One topic can cover a whole fleet: every alert title includes the `(<instance.id>)` slug.

Logs: `journalctl -u ponder-chat -f`; Caddy's are in `/var/log/caddy/`. Workflow runs: `npx workflow inspect runs --backend @workflow/world-postgres` in `/srv/ponder-chat/current` with the env loaded.

## Traces

Ponder can send a trace of each reply to Jaeger on the same VM. A trace shows where the reply's time went and where it failed: the queue, memory and files, each model call with its time to first token, and each tool. Traces hold no chat content (README, "Tracing").

A deploy does not install Jaeger. To install it, once:

1. On the server, run `cd /srv/ponder-chat/current && sudo bash deploy/jaeger.sh`. It downloads Jaeger 2.23.0 from GitHub, checks the binary's sha256, installs `/etc/jaeger/jaeger.yaml` and `jaeger.service`, and starts it.
2. In `/etc/ponder-chat/env`, set `OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318`.
3. Run `sudo systemctl restart ponder-chat`. Its log says "Tracing is on".

To read traces:

1. On your machine, open a tunnel: `ssh -N -L 16686:127.0.0.1:16686 deploy@<ip>`.
2. Open http://localhost:16686 and pick the service `ponder-chat`.
3. Find a reply by its tags, such as `gen_ai.conversation.id=<thread id>` or `workflow.run.id=<run id>`. A journal line that ends with `trace_id=<id>` leads to its trace: paste the id in the search box.

|            |                                                                                                                                                                                                                                                                                                                                                 |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Listens on | 127.0.0.1 only: 4318 (OTLP over HTTP), 16686 (UI and API), 16685 (gRPC API), 13133 (health)                                                                                                                                                                                                                                                     |
| Keeps      | 7 days, in Badger on disk (`/var/lib/jaeger`)                                                                                                                                                                                                                                                                                                   |
| Uses       | About 60 MB of memory at start, and about 150 MB after a few thousand spans. The unit holds it near 384 MB (`MemoryHigh`) and stops it at 512 MB (`MemoryMax`). About 1.5 KB of disk for each span. A reply is 50 to 200 spans, more when it calls many tools, so 200 replies a day take less than 100 MB a day, and less than 1 GB for 7 days. |
| Runs as    | A user that systemd makes (`DynamicUser`). It can reach only localhost, and write only `/var/lib/jaeger`.                                                                                                                                                                                                                                       |

To turn tracing off, empty `OTEL_EXPORTER_OTLP_ENDPOINT` and restart `ponder-chat`. To remove Jaeger, run `sudo systemctl disable --now jaeger`, then delete `/usr/local/bin/jaeger`, `/etc/jaeger`, `/etc/systemd/system/jaeger.service` and `/var/lib/private/jaeger`.

## Ops console (ponder-ops, optional)

`ponder-ops` is **optional** — skip this section for local development or for a simple VM using `deploy/deploy.sh`, `backup.sh` and `sentinel.sh`. When installed next to the app on a VM, it makes the backups, runs the health checks and sends the alerts, installs releases from GitHub, and shows the logs, in a web console and a JSON API. It replaces `backup.sh` and `sentinel.sh` (below, "Cut over to ponder-ops").

|                      |                                                                                                                                                                                                                                                                                                                                                           |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Binary               | `/opt/ponder-ops/ponder-ops`, from the `ops/v*` GitHub Releases. It updates itself from the console.                                                                                                                                                                                                                                                      |
| Config               | `/etc/ponder-ops/config.toml` (root:ponder-ops, 640). `config.toml.example` explains each setting.                                                                                                                                                                                                                                                        |
| State                | `/var/lib/ponder-ops/ops.db` (SQLite): backup runs, restore tests, deploys, check states.                                                                                                                                                                                                                                                                 |
| Listens on           | `127.0.0.1:3501` by default (behind Caddy, Tailscale Serve or an SSH tunnel), or a private VPN interface such as a Frappe Cloud WireGuard IPv6 (`allow_non_loopback = true`).                                                                                                                                                                             |
| Runs as              | `ponder-ops`, in group `systemd-journal` (to read logs). It owns `/srv/ponder-chat` (the releases), `/var/backups/ponder-chat`, `/var/lib/ponder-ops` and `/opt/ponder-ops`. It cannot read `/etc/ponder-chat/env`.                                                                                                                                       |
| Database             | The `ponder_backup` role: read-only (`pg_read_all_data` + `BYPASSRLS` so `pg_dump` can read `graphile_worker`'s RLS-enabled queue tables), over 127.0.0.1 with a password. For `pg_dump` and the health queries.                                                                                                                                          |
| Talks to Ponder Chat | `/_internal/status` and `/_internal/drain` on 127.0.0.1:3500, with `PONDER_OPS_INTERNAL_SECRET`. Caddy refuses `/_internal/*` from outside.                                                                                                                                                                                                               |
| Releases & staging   | Installs `v*` GitHub Releases (`ponder-chat-<ver>-linux-x64.tar.gz`) in 8 steps: preflight, download & SHA-256, prepare, pre-update backup, drain, migrate & config, swap & health-check, prune. Verified tarballs stay cached in `/srv/ponder-chat/.staging/` across failed attempts so retries skip re-downloading ~200 MB, and are deleted on success. |
| Unit                 | Not `PartOf=ponder-chat.service`: a restart, crash or rollback of the app does not stop the console.                                                                                                                                                                                                                                                      |

### What ponder-ops may do as root

Only what `/usr/local/libexec/ponder-ops-helper` does, through `sudo -n` (`/etc/sudoers.d/90-ponder-ops`). There is no `NOPASSWD:ALL` for `ponder-ops`.

| Command                                | Does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `restart-app`, `stop-app`, `start-app` | `systemctl restart`, `stop` or `start ponder-chat`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `apply-config <release>`               | Installs the release's `ponder-chat.service` and renders, validates (as `caddy`) and reloads the Caddyfile. The unit must pass an allowlist: `User=ponder-chat`, `NoNewPrivileges=true`, `EnvironmentFile=/etc/ponder-chat/env`, no `+` or `!` commands, no files that systemd opens.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `run-bootstrap <release>`              | The workflow migrations (`npx --no-install bootstrap`), as `ponder-chat`, with `/etc/ponder-chat/env`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `restore-test <dump>`                  | Restores a dump from `/var/backups/ponder-chat` into the scratch database `ponder_chat_restore_test`, counts threads, users, workspaces and memories, and drops it. It never touches `ponder_chat`. The dump is untrusted: `postgres` only makes the scratch database (owned by the `ponder_restore_test` role) and the `vector` extension. The helper copies the dump once as `ponder-ops` into a private temp file (so root never opens a path `ponder-ops` controls and `pg_restore` gets a seekable file). `pg_restore` and the counts run as `ponder_restore_test`, which has no superuser or other attributes, no role memberships and no `CONNECT` on `ponder_chat`. They connect over 127.0.0.1 with a password made for the run, from the OS user `nobody`. After the run, the role cannot log in. |

The helper reads every file from the releases as `ponder-ops`, never as root, and checks it before root uses it. It never installs itself, `ponder-ops.service` or the sudoers file from a release: `ponder-ops` can write the releases, so that would give it root. Those three change only when an operator runs `provision.sh` again from a checkout they reviewed. The helper leaves the console's systemd sandbox through `systemd-run`, so the unit can stay `ProtectSystem=strict`. Each command goes to the journal: `journalctl -t ponder-ops-helper`.

### Install

`provision.sh` makes the user, the role, the folders, the helper, the sudoers file, the unit, the loopback secret and a starter config. Then:

1. On your machine, get the binary from GitHub (this works for a private repo too) and copy it to the server:

   ```bash
   VERSION=0.1.0   # the newest ops/v* release
   gh release download "ops/v$VERSION" -R bwhtech/ponder_chat -p "ponder-ops-$VERSION-linux-amd64.tar.gz" -p checksums.txt
   sha256sum --check --ignore-missing checksums.txt
   scp "ponder-ops-$VERSION-linux-amd64.tar.gz" deploy@<ip>:
   ssh deploy@<ip> "tar xzf ponder-ops-$VERSION-linux-amd64.tar.gz ponder-ops && sudo install -m 755 -o ponder-ops -g ponder-ops ponder-ops /opt/ponder-ops/ponder-ops && rm ponder-ops*"
   ```

2. Fill in the `FILL_IN` values in `/etc/ponder-ops/config.toml` for your auth mode (below), the S3 bucket and keys ("Off-site backups"), `age_recipients`, `notify_url`, and `github.token` if the repo is private.
3. Start it, and restart the app so it reads `PONDER_OPS_INTERNAL_SECRET`:

   ```bash
   sudo systemctl enable --now ponder-ops
   sudo systemctl restart ponder-chat
   journalctl -u ponder-ops -f
   ```

   With a config that is not valid, it stops at once and the journal names each problem.

### Auth modes

The console has no "no auth" mode. Pick one in `auth.mode`:

| Mode                                                | For                                               | Set up                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------------------------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `token` + private VPN (e.g. Frappe Cloud WireGuard) | Customer VMs & private ops (zero public exposure) | Provision with `OPS_AUTH=token` and **no** `OPS_DOMAIN` (Caddy never exposes the console). Hash a password with `sudo -u ponder-ops /opt/ponder-ops/ponder-ops hash-password` into `password_hash`. Bind `ponder-ops` to the VM's private IPv6 address (`server.listen = "[<private-ipv6>]:3501"`, `server.allow_non_loopback = true`), turn on WireGuard VPN for the server, and allow incoming TCP `3501` only from your WireGuard devices in the provider firewall. Optionally add a **DNS-only** (not proxied) `AAAA` record like `ops.<domain>` → `<private-ipv6>` so you open `http://ops.<domain>:3501` while connected. Because WireGuard tunnels are bidirectional, keep each client device's own firewall blocking incoming traffic from the tunnel (macOS Firewall on, or `ufw deny in on <iface>` on Linux) and disconnect when not doing ops. |
| `token` + SSH tunnel                                | Self-hosters, emergencies                         | Same `password_hash` with default `server.listen = "127.0.0.1:3501"` and no `OPS_DOMAIN`. Open a tunnel, `ssh -N -L 3501:127.0.0.1:3501 deploy@<ip>`, and go to `http://localhost:3501`. For API clients, `ponder-ops hash-token` prints a token and the sha256 for `api_token_hashes`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `cloudflare_access`                                 | Browser/phone SSO on a Cloudflare domain          | Proxy `OPS_DOMAIN` (orange cloud) in Cloudflare and add a Zero Trust → Access → Applications self-hosted app for it (or one wildcard app like `*.ops.example.org` shared across VMs). Copy the team domain to `cf_team_domain` and the Application Audience (AUD) tag to `cf_audience`. `OPS_DOMAIN` does **not** have to share the customer's chat domain: a customer can keep `chat.customer.com` on their own DNS (without `/srv/ponder-chat/cloudflare`), while your team reaches `<customer>.ops.example.org` through your Cloudflare zone (`ponder-ops` verifies the Access JWT on every request). Only `touch /srv/ponder-chat/cloudflare` when the chat domain itself is also proxied through Cloudflare.                                                                                                                                          |
| `tailscale`                                         | A tailnet                                         | Install Tailscale on the VM, then `sudo tailscale serve --bg 3501`. The console is at `https://<machine>.<tailnet>.ts.net`. `tailscale_allowed_users` limits it to some logins; empty allows the whole tailnet. No `OPS_DOMAIN`: `provision.sh` and `ponder-ops` refuse `tailscale` with an ops domain, because Caddy would serve the console to the internet and the console trusts the Tailscale identity headers.                                                                                                                                                                                                                                                                                                                                                                                                                                       |

`ops.<domain>` gets its Caddy site on the next deploy (when `/srv/ponder-chat/ops-domain` is set). To add it now: `sudo /usr/local/libexec/ponder-ops-helper apply-config "$(basename "$(readlink -f /srv/ponder-chat/current)")"`. To remove it, delete `/srv/ponder-chat/ops-domain` and run the same command.

## Off-site backups (S3 and R2)

`ponder-ops` dumps the database every night (`backup.schedule`, UTC), encrypts the dump with age for `backup.age_recipients`, and uploads it to an S3-compatible bucket. It refuses to upload a dump that is not encrypted, so with no recipients there is no off-site copy. Keys put the tier first:

```
<tier>/<instance.id>/ponder_chat-YYYYMMDD-HHMMSS-<trigger>.dump.age
```

Every dump goes to `daily/`. On Sundays it is copied to `weekly/`, on the 1st of the month to `monthly/`, and on 1 January to `yearly/` (when `yearly_enabled`). A backup from the console, and the one before each update, go to `manual/`.

The VM's key may put, list and get. It may **not delete**: the bucket's lifecycle rules delete old backups. So a VM that is broken into cannot erase the backup history. Because the rules go by age, a backup that silently stops would let the dailies run out; the console alerts after 26 hours without one.

### AWS S3: one bucket for all instances

1. Make one bucket, such as `ponder-chat-backups`, in the VMs' region. Keep "Block all public access" on and default encryption (SSE-S3) on. Leave versioning **off**: with versioning, an expired object only gets a delete marker, and its data stays.
2. Add the lifecycle rules. Save this as `lifecycle.json`:

   ```json
   {
   	"Rules": [
   		{ "ID": "daily", "Status": "Enabled", "Filter": { "Prefix": "daily/" }, "Expiration": { "Days": 8 }, "AbortIncompleteMultipartUpload": { "DaysAfterInitiation": 1 } },
   		{ "ID": "weekly", "Status": "Enabled", "Filter": { "Prefix": "weekly/" }, "Expiration": { "Days": 30 }, "AbortIncompleteMultipartUpload": { "DaysAfterInitiation": 1 } },
   		{ "ID": "monthly", "Status": "Enabled", "Filter": { "Prefix": "monthly/" }, "Expiration": { "Days": 370 }, "AbortIncompleteMultipartUpload": { "DaysAfterInitiation": 1 } },
   		{ "ID": "yearly", "Status": "Enabled", "Filter": { "Prefix": "yearly/" }, "Expiration": { "Days": 3655 }, "AbortIncompleteMultipartUpload": { "DaysAfterInitiation": 1 } },
   		{ "ID": "manual", "Status": "Enabled", "Filter": { "Prefix": "manual/" }, "Expiration": { "Days": 30 }, "AbortIncompleteMultipartUpload": { "DaysAfterInitiation": 1 } }
   	]
   }
   ```

   ```bash
   aws s3api put-bucket-lifecycle-configuration --bucket ponder-chat-backups --lifecycle-configuration file://lifecycle.json
   ```

   That keeps 7 dailies (and a day to spare), 4 weeklies, 12 monthlies, 10 yearlies, and manual backups for 30 days. Shorten `yearly` if your data retention policy says so.

3. For each instance, make an IAM user (such as `ponder-backup-acme`) with an access key and this policy. Replace `acme` with the instance's `instance.id`, and the bucket name if yours differs:

   ```json
   {
   	"Version": "2012-10-17",
   	"Statement": [
   		{
   			"Sid": "ListOwnBackups",
   			"Effect": "Allow",
   			"Action": "s3:ListBucket",
   			"Resource": "arn:aws:s3:::ponder-chat-backups",
   			"Condition": {
   				"StringLike": {
   					"s3:prefix": ["daily/acme/*", "weekly/acme/*", "monthly/acme/*", "yearly/acme/*", "manual/acme/*"]
   				}
   			}
   		},
   		{
   			"Sid": "PutAndGetOwnBackups",
   			"Effect": "Allow",
   			"Action": ["s3:PutObject", "s3:GetObject"],
   			"Resource": [
   				"arn:aws:s3:::ponder-chat-backups/daily/acme/*",
   				"arn:aws:s3:::ponder-chat-backups/weekly/acme/*",
   				"arn:aws:s3:::ponder-chat-backups/monthly/acme/*",
   				"arn:aws:s3:::ponder-chat-backups/yearly/acme/*",
   				"arn:aws:s3:::ponder-chat-backups/manual/acme/*"
   			]
   		}
   	]
   }
   ```

   There is no `s3:DeleteObject` or `s3:DeleteObjectVersion`. `s3:GetObject` lets `ponder-ops` copy a daily dump server-side into weekly, monthly, and yearly tiers; the files are encrypted, so the key still reads no plain data.

4. In `/etc/ponder-ops/config.toml`:

   ```toml
   [backup.s3]
   endpoint = "https://s3.ap-south-1.amazonaws.com"
   region = "ap-south-1"
   bucket = "ponder-chat-backups"
   path_style = false
   access_key_id = "AKIA..."
   secret_access_key = "..."
   ```

### Cloudflare R2: one bucket for each instance

An R2 API token covers whole buckets, not prefixes, so give each instance its own bucket.

1. In R2, make a bucket, such as `ponder-backups-acme`.
2. In the bucket's Settings, Object lifecycle rules, add the same five rules: prefix `daily/` deletes objects after 8 days, `weekly/` after 30, `monthly/` after 370, `yearly/` after 3655, `manual/` after 30. Or with Wrangler:

   ```bash
   B=ponder-backups-acme
   npx wrangler r2 bucket lifecycle add $B daily daily/ --expire-days 8
   npx wrangler r2 bucket lifecycle add $B weekly weekly/ --expire-days 30
   npx wrangler r2 bucket lifecycle add $B monthly monthly/ --expire-days 370
   npx wrangler r2 bucket lifecycle add $B yearly yearly/ --expire-days 3655
   npx wrangler r2 bucket lifecycle add $B manual manual/ --expire-days 30
   ```

3. In R2, Manage API tokens, make a token with "Object Read & Write", for this bucket only. R2 has no put-only permission, so this token can delete objects in its bucket. To protect the history from the VM, add a bucket lock rule (Settings, Bucket lock rules) that keeps objects for at least 8 days: then nobody can delete them earlier, and the lifecycle rules still delete them after.
4. In `/etc/ponder-ops/config.toml`:

   ```toml
   [backup.s3]
   endpoint = "https://<account-id>.r2.cloudflarestorage.com"
   region = "auto"
   bucket = "ponder-backups-acme"
   path_style = false
   access_key_id = "..."
   secret_access_key = "..."
   ```

For our own fleet, where every VM is trusted alike, one shared R2 bucket with the same tier-first layout also works.

### Other S3-compatible stores (Frappe Cloud Object Storage, Hetzner, MinIO)

Any S3-compatible store works. For stores fronted by nginx/OpenResty (such as Frappe Cloud Object Storage):

- Set `path_style = true` and use the provider's exact signing region slug (for example, `endpoint = "https://s3-svc.bom.frappe.cloud"` uses `region = "bom"`, not `ap-south-1`).
- `ponder-ops` hyphenates object metadata headers (`pg-version`, `unencrypted-bytes`, `encrypted-bytes`, `threads-count`) so nginx/OpenResty proxies do not strip them before SigV4 verification.
- For UAT, same-provider Object Storage is fast and convenient. For production customer VMs, prefer a bucket on a separate provider or region (AWS S3 or Cloudflare R2) so backups survive a host-provider or region outage, and configure the same five GFS lifecycle rules on the bucket.

### The app's own bucket (`PONDER_S3_BUCKET`)

Attached files and workspace documents live in the app's bucket, not in the dump. Chat files are never deleted, so an older dump still finds its files. Workspace documents are deleted when someone removes them. So that a restore can bring them back:

- On AWS S3, turn on versioning for that bucket, and add a lifecycle rule that deletes noncurrent versions after 30 days:

  ```json
  {
  	"Rules": [
  		{
  			"ID": "old-versions",
  			"Status": "Enabled",
  			"Filter": { "Prefix": "" },
  			"NoncurrentVersionExpiration": { "NoncurrentDays": 30 },
  			"Expiration": { "ExpiredObjectDeleteMarker": true }
  		}
  	]
  }
  ```

- R2 keeps no old versions. A workspace document deleted after the dump is gone; upload it again after a restore.

### Local dumps and restore tests

The last `backup.local_keep` (14) dumps stay in `/var/backups/ponder-chat`, for a quick rollback. Every Sunday (`backup.restore_test_weekday`), and from the console's Backups page, ponder-ops restores the newest dump into `ponder_chat_restore_test`, counts its rows and drops it.

## Restore (disaster recovery)

The dump has the database: accounts, chats, attached file records, Python state and workflow runs. It does not have:

| What                                                                                                                            | Where to keep it                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/etc/ponder-chat/env`                                                                                                          | The team's password manager or vault, on provision and on each change. It holds `BETTER_AUTH_SECRET` and `PONDER_ENCRYPTION_KEY`, which decrypt the saved OpenRouter key, connector credentials and SSO secrets (`server/secrets/Secrets.ts`). A restored database without them cannot read those. **Never** keep it next to the dumps, encrypted for the same age key: then one leaked key would open both. |
| `/etc/ponder-ops/config.toml`, `/srv/ponder-chat/domain`, `/srv/ponder-chat/ops-domain`, the `/srv/ponder-chat/cloudflare` flag | The same password manager.                                                                                                                                                                                                                                                                                                                                                                                   |
| The age private key                                                                                                             | Off every server, such as in the password manager. Without it no dump can be read.                                                                                                                                                                                                                                                                                                                           |
| Files and workspace documents                                                                                                   | `PONDER_S3_BUCKET` (above).                                                                                                                                                                                                                                                                                                                                                                                  |
| RAG Max sources                                                                                                                 | The RAG Max host backs them up. Documents added or deleted after the dump can be out of step with RAG Max: check the workspaces' Sources after a restore.                                                                                                                                                                                                                                                    |
| Jaeger traces, Caddy certificates                                                                                               | Nothing. Traces are kept 7 days; Caddy gets new certificates.                                                                                                                                                                                                                                                                                                                                                |

To restore on a new server:

1. Provision it (above, "First time") with the same `DOMAIN` and `INSTANCE_ID`. Put back `/etc/ponder-chat/env` and `/etc/ponder-ops/config.toml` from the password manager. Copy `PONDER_OPS_INTERNAL_SECRET` from the env into `/etc/ponder-ops/internal-secret`. Deploy the release that made the dump, or a newer one.
2. On your machine, get the dump from the S3 bucket (or `/var/backups/ponder-chat` on the server) and decrypt it. The private key stays on your machine:

   ```bash
   age -d -i key.txt ponder_chat-20261207-021500-scheduled.dump.age > ponder_chat.dump
   scp ponder_chat.dump deploy@<ip>:/tmp/
   ```

3. On the server, with the app stopped, load it:

   ```bash
   sudo systemctl stop ponder-ops ponder-chat
   sudo -u postgres dropdb --if-exists ponder_chat
   sudo -u postgres createdb -O ponder_chat ponder_chat
   sudo -u postgres psql -d ponder_chat -c "create extension if not exists vector"
   sudo -u postgres pg_restore --no-owner --no-acl --role=ponder_chat -d ponder_chat /tmp/ponder_chat.dump
   sudo -u postgres psql -c "grant connect on database ponder_chat to ponder_backup"
   ```

   An error about `COMMENT ON EXTENSION vector` is harmless: `ponder_chat` does not own the extension. Any other error is not.

4. The env from the password manager has the old database password; the new server's role has a new one. Set the role to the env's:

   ```bash
   PW=$(sudo sed -n 's|^DATABASE_URL=postgres://ponder_chat:\([^@]*\)@.*|\1|p' /etc/ponder-chat/env)
   sudo -u postgres psql -c "alter role ponder_chat password '$PW'"
   ```

5. Replies that were running when the dump was made would start again on the first boot, and call the model again. End them first:

   ```bash
   sudo -u postgres psql -v ON_ERROR_STOP=1 -d ponder_chat <<'SQL'
   begin;
   -- Replies in progress: failed, so their threads show Retry.
   update thread_runs set finished_at = now(), failed = true where finished_at is null;
   -- Their workflow runs: cancelled, so nothing resumes them.
   update workflow.workflow_runs set status = 'cancelled', completed_at = now(), updated_at = now()
     where status in ('pending', 'running', 'paused');
   -- Their queued jobs: removed, so the worker does not pick them up.
   delete from graphile_worker._private_jobs j using graphile_worker._private_tasks t
     where t.id = j.task_id and t.identifier like 'workflow\_%';
   commit;
   SQL
   ```

6. Start everything:

   ```bash
   sudo systemctl start ponder-chat ponder-ops
   curl -fsS http://127.0.0.1:3500/health
   rm /tmp/ponder_chat.dump
   ```

7. Check that sign-in works, that an old thread opens, and that the saved OpenRouter key works (`/admin`, Settings). If the key does not decrypt, the env is not the one that went with this database.

Everything after the dump is lost. Practise this on a spare VM from time to time; the restore test checks the dump, not the runbook.

## Cut over to ponder-ops

A server that runs `backup.sh` and `sentinel.sh` on timers moves to `ponder-ops` like this. Keep the old timers on until step 4.

1. From a checkout you reviewed (not from `/srv/ponder-chat/current`, which ponder-ops can write), copy `deploy/` and run `provision.sh` again with the same `DOMAIN` and `DEPLOY_KEY`, plus `OPS_DOMAIN` if you use one. It restarts PostgreSQL and journald, so pick a quiet moment. It keeps the env, adds `PONDER_OPS_INTERNAL_SECRET`, gives the releases to `ponder-ops`, and lets the old backup still write to `/var/backups/ponder-chat`.
2. Install and start `ponder-ops` (above, "Install"), and restart `ponder-chat`.
3. Check, in the console:
   - Overview: every check is green. "Send test alert" reaches the phone.
   - Backups: "Backup now" puts a `.dump.age` under `manual/<id>/` in the bucket, and the next night's under `daily/<id>/`. "Run restore test" passes.
   - Releases: one update to a GitHub Release goes through, with its pre-update dump.
4. Turn the old timers off. A deploy with `release.sh` leaves them off once `ponder-ops` is enabled:

   ```bash
   sudo systemctl disable --now ponder-chat-backup.timer ponder-chat-sentinel.timer ponder-chat-daily.timer
   sudo chown ponder-ops:ponder-ops /var/backups/ponder-chat && sudo chmod 750 /var/backups/ponder-chat
   ```

5. Deploy from the console from then on. `deploy/deploy.sh` still works, but see "Security": while you use it, ponder-ops is as strong as root. Remove `BACKUP_RCLONE_REMOTE` and `BACKUP_AGE_RECIPIENT` from the env; `backup.sh` and `sentinel.sh` go once every server has moved.

## Backups with backup.sh (before ponder-ops)

Until a server moves to ponder-ops: every night at 02:15 UTC, `backup.sh` makes a `pg_dump` in `/var/backups/ponder-chat` and keeps 14. The database holds everything: accounts, chats, attached files, Python state and workflow runs.

Off-site copies need `BACKUP_RCLONE_REMOTE` (an rclone remote, such as a Hetzner Storage Box or a bucket, set up with `sudo rclone config`) and `BACKUP_AGE_RECIPIENT` (an `age` public key). The script refuses to send a copy that is not encrypted. Keep the age private key off this server.

On Sundays, it restores the dump into a scratch database and counts the threads. To run that now: `sudo RESTORE_TEST=1 /usr/local/bin/backup.sh`.

To restore one of its dumps, follow "Restore (disaster recovery)" above.

## Security

- SSH: keys only, no root login, fail2ban. The firewall allows only 22, 80 and 443. On some VM kernels (such as Frappe Cloud VMs) `ufw` cannot start (`Couldn't determine iptables version`): `provision.sh` logs a warning and continues, so configure the provider's firewall instead (allowing port `3501` only from authorized WireGuard devices if you bind `ponder-ops` on a private VPN address).
- Caddy sets `CF-Connecting-IP`, which Better Auth's sign-in limits use, from the visitor's real address. It trusts the header only from Cloudflare's ranges (`deploy/cloudflare-ips`), so a client cannot choose its own address. With `/srv/ponder-chat/cloudflare`, Caddy also refuses direct connections. Update `deploy/cloudflare-ips` when Cloudflare adds a range.
- PostgreSQL, the app and Jaeger listen only on localhost. Caddy refuses `/.well-known/workflow/*`, `/_internal/*` and `/health/deep`, which are for localhost only.
- The service runs as `ponder-chat`, with a read-only system and no home folder. It can write only `/var/cache/ponder-chat`.
- Secrets are in `/etc/ponder-chat/env` (root:ponder-chat, mode 640).
- The `deploy` user has passwordless sudo, so that deploys run unattended. Protect its key.
- `ponder-ops` has no sudo except `ponder-ops-helper` (above, "What ponder-ops may do as root"). It cannot read `/etc/ponder-chat/env`, and `ponder-chat` cannot read `/etc/ponder-ops`. Its database role reads and cannot write. Its S3 key cannot delete.
- `ponder-ops` can write the releases, and `deploy/deploy.sh` makes `deploy` (passwordless sudo) run the `release.sh` in a new release folder. So while you still deploy with `deploy.sh`, a broken-into `ponder-ops` can become root through the next deploy. Deploy from the console only, once it works.
- Install or change `ponder-ops-helper`, `ponder-ops.service` and `sudoers-ponder-ops` only with `provision.sh`, from a checkout you reviewed.
- The pilot is invite-only (`scripts/invite.ts`).
