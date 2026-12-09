# Ponder Chat: offsite backups and ops console (`ponder-ops`)

Goal: make Ponder Chat safe and effortless to operate across 2–10 single-tenant production VMs (with a clean path for future self-hosters and an optional multi-instance fleet dashboard later) — without SSHing into boxes for routine backups, release checks, updates, health checks, or log inspection.

This file records the architecture, security boundaries, data model, S3 backup rotation policy, release pipeline, API, and implementation phases. The decisions come from a design interview on 7 December 2026.

## Status

Design complete; not yet built. Current production ops live in `deploy/` (`backup.sh` with unpruned rclone upload, `sentinel.sh` on systemd timers, and laptop-pushed `deploy.sh` -> `release.sh` building on the VM).

## Words

| Word | Meaning |
| --- | --- |
| Instance | One Ponder Chat deployment on one Ubuntu VM (`ponder-chat`, PostgreSQL 18, Caddy, Deno/Pyodide, and `ponder-ops`). |
| `ponder-ops` | A standalone single-binary Go sidecar (`ops/`) that runs alongside `ponder-chat` on the same VM, embeds its own shadcn/ui web console via `//go:embed`, and replaces `sentinel.sh` and `backup.sh`. |
| GFS rotation | Grandfather-Father-Son retention: daily, weekly (Sunday), monthly (1st of month), and optional yearly (Jan 1) snapshots, modeled after Frappe Cloud's offsite backup policy. |
| Drain mode | A short maintenance gate on `ponder-chat` that refuses new chat turns with a friendly retry message while letting in-flight `thread_runs` finish cleanly before a release swap. |
| Release tarball | A pre-built, `sha256`-verified archive published to GitHub Releases by CI (`v*` for Ponder Chat, `ops/v*` for `ponder-ops`). |

## Decisions

| Topic | Choice | Why |
| --- | --- | --- |
| Topology | Per-VM sidecar (`ponder-ops`) with a clean JSON/SSE HTTP API, no central control plane yet | Right-sized for 2–10 instances operated by our dev team, stays 100% self-contained for future self-hosters, and lets a thin central fleet UI aggregate N VMs later without rewriting VM code. |
| Language & packaging | Go (`CGO_ENABLED=0`) single binary embedding a React + Vite + shadcn/ui SPA via stdlib `//go:embed all:dist` | Zero runtime coupling to Ponder Chat's Node 24 runtime or `node_modules` (the console stays up even if Ponder Chat fails to boot). Modernizes `listmonk`'s single-binary pattern without needing `stuffbin`. |
| UI stack | React + Vite + shadcn/ui (`npx shadcn@latest init --preset b3ZzWABa5o --template vite`) inside `ops/web/` | Fast to build clean, dense operator tables, dialogs, and log panels with shadcn primitives; compiles to static files embedded into the Go binary (~10–20 MB total). |
| Repo location | `ops/` inside `bwhtech/ponder_chat`, shipped on its own `ops/v*` GitHub Release tags | Keeps scripts, Caddy templates, and ops code co-located and reviewable together, while decoupling `ponder-ops` upgrades from Ponder Chat app releases. |
| Local state | Embedded pure-Go SQLite (`modernc.org/sqlite`, `CGO_ENABLED=0`) at `/var/lib/ponder-ops/ops.db` | ACID history for backup runs, deploy logs, and sentinel check states — completely independent of PostgreSQL so `ponder-ops` keeps working when Postgres is down. |
| Offsite backups | Encrypted `pg_dump -Fc` (`age` public key on VM, private key strictly off-server) uploaded to any S3-compatible store | Prevents plaintext leakage if the VM or S3 credentials are compromised. Works across AWS S3, Cloudflare R2, Hetzner Object Storage, and MinIO. |
| Offsite rotation | Tier-first prefixes (`daily/`, `weekly/`, `monthly/`, `yearly/`) + S3 Lifecycle expiration rules; VM credentials have **no `DeleteObject`** | Adopted from Frappe Cloud's GFS policy (`7d / 4w / 12m` + optional `10y`), but enforced by S3 Lifecycle instead of VM-side deletion so a compromised VM cannot wipe backup history. |
| Backup downloads | Console generates short-lived presigned S3 GET URLs (or streams encrypted `.dump.age`) | `age` public-key encryption means granting `s3:GetObject` on the VM still exposes zero plaintext, while allowing one-click encrypted download from the UI. |
| App secrets (`/etc/ponder-chat/env`) | Never uploaded alongside DB dumps under the same key | `server/secrets/Secrets.ts` derives HKDF keys from `BETTER_AUTH_SECRET` / `PONDER_ENCRYPTION_KEY` assuming a DB dump alone cannot decrypt secrets. Store env separately (password manager / vault / separate encrypted store). |
| Release delivery | Pre-built GitHub Release tarballs built in CI on Ubuntu `linux-x64` Node 24, verified by `sha256` | Eliminates slow/RAM-heavy `npm ci && npm run build` on prod VMs, ensures identical artifacts across all instances, and surfaces GitHub Release notes directly in the console. |
| Update safety | Drain mode in Ponder Chat + live `thread_runs` check + automatic pre-update `pg_dump` + `/health` verification + rollback | Some app migrations drop tables/columns (forward-only) and workflow step changes fail active replies. Pre-update dumps + drain mode make upgrades safe and recoverable. |
| Monitoring | `ponder-ops` replaces `sentinel.sh` and its systemd timers completely | Eliminates shell scripts polling state files; runs the same 5-minute checks, 6-hour ntfy repeat/resolution alerts, and 09:00 IST daily summary while feeding the live Health UI directly. |
| Network & auth | Always binds to `127.0.0.1:3501`; explicit pluggable `auth.mode` (`cloudflare_access` \| `tailscale` \| `token`); refuses to start unauthenticated | Primary fleet uses Cloudflare Access JWT verification (`ops.<domain>`) or Tailscale LocalAPI (`WhoIs`), giving org-wide SSO and instant offboarding; self-hosters and SSH tunnels use built-in `token` auth. |
| Privilege boundary | Separate `ponder-ops` user + narrow sudoers/polkit helper; `ponder-chat.service` stays `ProtectSystem=strict` | Never reuses `deploy`'s `NOPASSWD:ALL` and never weakens `ponder-chat`'s sandbox. |

## Architecture overview

```
                        ┌──────────────────────────────────────────────┐
  Operator Browser ────▶│ Cloudflare Access (ops.<domain> via Caddy)   │
  (or Fleet UI)         │   OR Tailscale Serve (tailnet-only)          │
                        │   OR SSH tunnel (127.0.0.1:3501)             │
                        └──────────────────────┬───────────────────────┘
                                               │ 127.0.0.1:3501
                                               ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ Ubuntu VM                                                                    │
│                                                                              │
│  ┌────────────────────────────────────┐   ┌───────────────────────────────┐  │
│  │ ponder-ops (Go binary, user:       │   │ ponder-chat (Node 24, user:   │  │
│  │ ponder-ops, embedded shadcn/ui)    │   │ ponder-chat, ProtectSystem)   │  │
│  │                                    │   │                               │  │
│  │  • HTTP API + embedded SPA + SSE   │──▶│  127.0.0.1:3500               │  │
│  │  • SQLite (/var/lib/ponder-ops)    │   │   /health, /health/deep,      │  │
│  │  • Backup runner (pg_dump + age)   │   │   /_internal/drain            │  │
│  │  • Release manager (GitHub API)    │   └──────────────┬────────────────┘  │
│  │  • Sentinel scheduler (5m + daily) │                  │                   │
│  │  • Journald reader (SSE stream)    │                  ▼                   │
│  └──────┬───────────────────┬─────────┘   ┌───────────────────────────────┐  │
│         │                   │             │ PostgreSQL 18 + pgvector      │  │
│         │ narrow sudoers    │ HTTPS       │ (127.0.0.1:5432, ponder_chat) │  │
│         ▼                   ▼             └───────────────────────────────┘  │
│  ponder-ops-helper    External Services:                                     │
│  (systemctl, caddy,   • S3 / R2 (encrypted GFS backups, no DeleteObject)     │
│   unit install)       • GitHub Releases (v* & ops/v* tarballs + sha256)      │
│                       • ntfy (NOTIFY_URL alerts & daily summary)             │
└──────────────────────────────────────────────────────────────────────────────┘
```

`ponder-ops.service` is **not** `PartOf=ponder-chat.service` — restarting, crashing, or rolling back `ponder-chat` never interrupts the ops console.

## Offsite backups and GFS rotation

### Rotation policy

Adopted from [Frappe Cloud's offsite backup rotation](https://docs.frappe.io/cloud/sites/backups#offsite-backup-rotation), with configurable yearly retention (since chat transcripts may have shorter legal retention rules than ERP ledgers):

| Tier | Schedule (UTC) | Key prefix | Default S3 Lifecycle expiry |
| --- | --- | --- | --- |
| Daily | Every night at `02:15` (configurable) | `daily/<instance>/` | 8 days (keeps 7 dailies + 1-day buffer) |
| Weekly | Sundays | `weekly/<instance>/` | 30 days (keeps 4 weeklies) |
| Monthly | 1st of each month | `monthly/<instance>/` | 370 days (keeps 12 monthlies) |
| Yearly (optional) | January 1st | `yearly/<instance>/` | 3655 days (keeps 10 yearlies; off or shorter if org policy requires) |
| Manual / Pre-update | On-demand from UI or before an update | `manual/<instance>/` | 30 days |

Each object key follows:
```
<tier>/<instance_id>/ponder_chat-YYYYMMDD-HHMMSS-<trigger>.dump.age
```
Alongside each dump (or in S3 object metadata headers `x-amz-meta-*`), `ponder-ops` records:
- `instance`, `trigger` (`scheduled` | `manual` | `pre-update`), `release` (current Ponder Chat version), `pg_version`, `unencrypted_bytes`, `encrypted_bytes`, `sha256` (of the `.dump.age`), and `threads_count`.

### Why tier-first prefixes + S3 Lifecycle

1. **Ransomware & compromise resistance:** S3/R2 Lifecycle deletes expired objects automatically. The VM's S3 key gets only `PutObject`, `ListBucket`, and `GetObject` — **never `DeleteObject` or `DeleteObjectVersion`**. Even a root compromise on a production VM cannot erase historical backups.
2. **Leading-prefix lifecycle compatibility:** S3 and R2 lifecycle rules match leading prefixes (no `*/daily/` wildcards). Putting `<tier>/` first lets **5 bucket lifecycle rules** cover all instances in a shared bucket without per-instance rule sprawl.
3. **Single upload, cheap promotion:** On Sundays / 1st of month / Jan 1, `ponder-ops` uploads the encrypted dump to `daily/<instance>/...` and issues server-side `CopyObject` (falling back to re-PUT if a provider lacks server-side copy) to `weekly/`, `monthly/`, and/or `yearly/`.
4. **Guarding against lifecycle age-out during silent failures:** Because lifecycle expires by age rather than count, the built-in sentinel alerts within 26 hours if no successful scheduled backup + offsite upload has completed (and alerts immediately on any backup failure).

### Provider-agnostic S3 setup

`ponder-ops` uses the official Go AWS SDK v2 (`aws-sdk-go-v2/service/s3`) with configurable `endpoint`, `region`, `bucket`, and `path_style` so it works identically across providers without needing `rclone`:

- **Shared bucket on AWS S3 (recommended for our multi-instance fleet):**
  - One bucket (e.g. `ponder-chat-backups`), SSE-S3 or SSE-KMS enabled, 5 lifecycle rules on `daily/`, `weekly/`, `monthly/`, `yearly/`, `manual/`.
  - One IAM user/policy per instance scoped strictly to:
    - `s3:ListBucket` with condition `s3:prefix` matching `daily/<id>/*`, `weekly/<id>/*`, `monthly/<id>/*`, `yearly/<id>/*`, `manual/<id>/*`
    - `s3:PutObject`, `s3:GetObject` on `arn:aws:s3:::ponder-chat-backups/*/<id>/*`
    - Explicit deny / omission of `s3:DeleteObject*`.
- **Bucket-per-instance on Cloudflare R2 (recommended when using R2):**
  - R2 API tokens are bucket-scoped rather than prefix-scoped, so strict tenant isolation uses one bucket per instance (`ponder-backups-<instance>`) with the same 5 lifecycle rules and a bucket-scoped R2 token (Object Read & Write, or separate admin-managed lifecycle; enable bucket-level retention/locking if desired).
  - For our own internal fleet where all VMs are trusted together, a single shared R2 bucket also works with the same tier-first prefix layout.
- **MinIO / Hetzner Object Storage / Backblaze B2:**
  - Same S3 config (`endpoint` + `path_style = true` where needed) + bucket lifecycle rules.

### Encryption and local dumps

- Every backup runs `pg_dump -Fc -d ponder_chat` using a dedicated read-only Postgres backup role (`ponder_backup` with `pg_read_all_data`, instead of `sudo -u postgres`), verifies readability via `pg_restore --list`, encrypts in Go using `filippo.io/age` (native Go library — no external `age` binary needed) against one or more configured `age` public keys (`backup.age_recipients`), and uploads `.dump.age` to S3.
- If `backup.age_recipients` is empty, offsite upload is **refused** (same invariant as current `deploy/backup.sh`).
- Local dumps in `/var/backups/ponder-chat` keep the last 14 dumps (configurable) for fast local inspection/rollback; optionally store local dumps encrypted too when `backup.encrypt_local = true`.
- **Weekly restore verification (Sundays + on-demand from UI):** restores the latest dump into a temporary database `ponder_chat_restore_test`, checks schema integrity and core table counts (`users`, `threads`, `workspaces`, `memories`), drops the scratch DB, and records the result in `ops.db`.

### Disaster recovery checklist (state outside Postgres)

Because `pg_dump` does not cover everything an instance needs to come back cleanly:

1. **`/etc/ponder-chat/env` (critical):** Holds `BETTER_AUTH_SECRET` and `PONDER_ENCRYPTION_KEY` used by `server/secrets/Secrets.ts` (HKDF + row-bound AAD) to decrypt `openrouter_api_key`, MCP connector credentials, and Microsoft SSO client secrets. Also holds `PONDER_S3_*`, `RAG_URL`, `RAG_API_KEY`, `CLOUDFLARE_*`, and `PONDER_HOSTS`.
   - **Rule:** Back up `/etc/ponder-chat/env`, `/etc/ponder-ops/config.toml`, `/srv/ponder-chat/domain`, and the `cloudflare` flag into the team's password manager / secret vault (or a separate bucket encrypted with a separate key) on provision and on every change. **Never store `/etc/ponder-chat/env` next to the Postgres dump under the same `age` key.**
2. **Attached files & workspace docs (`PONDER_S3_BUCKET` / R2):**
   - Chat files (`files/<owner>/<id>`) are never deleted, so restoring an older DB dump keeps old files intact (newer files become harmless orphans).
   - Workspace documents (`workspaces/<ws>/<doc>`) *are* deleted when removed in Ponder Chat (`server/workspaces/documents/store.ts`). Enable **bucket versioning + 30-day noncurrent-version expiration** on `PONDER_S3_BUCKET` so a point-in-time DB restore can still recover recently deleted workspace files.
3. **RAG Max (`RAG_URL`):** Backed up independently by the RAG Max host; after a Ponder Chat DB restore, workspace documents added/deleted after the dump timestamp may be out of sync with RAG Max sources and should be reconciled if needed.
4. **Jaeger & Caddy certs:** Disposable — Jaeger holds 7-day traces only; Caddy re-issues Let's Encrypt certs automatically.
5. **In-flight workflow runs on restore:** When restoring to a new VM, stop `ponder-chat` first, restore Postgres, update `DATABASE_URL` password or `ALTER ROLE ponder_chat PASSWORD ...`, and **mark unfinished `thread_runs` / pending `graphile_worker` jobs failed or cancelled** if you don't want restored in-flight replies to re-call OpenRouter on first boot. Document this exact SQL snippet in the restore runbook.

## Release packaging and safe updates

### Pre-built Ponder Chat release tarballs (`v*` tags)

A new GitHub Actions workflow `.github/workflows/release.yml` triggers on tags `v*` (e.g. `v0.4.0`):

1. Runs on `ubuntu-24.04` (`x86_64`) with **Node 24** — matching the VM OS, glibc, and Node ABI (`abi137`) required by native modules `@img/sharp-linux-x64` and `@cbor-extract/cbor-extract-linux-x64`.
2. Runs `npm ci`, `npm run build` (builds chat + admin web bundles in `dist/` and Nitro server in `.output/`), and packages:
   - `.output/`
   - `dist/` (required next to `.output/` by `server/web-build.ts`)
   - `deploy/` (systemd units, Caddyfile, `cloudflare-ips`, helper scripts)
   - `sandbox/pyodide/` (source + `package-lock.json`, `packages.ts`, `setup.sh`, `deno.json`, `runner.ts` — see Pyodide handling below)
   - `scripts/` and pruned production `node_modules/` (or a minimal runtime bundle that keeps `@workflow/world-postgres`'s `bootstrap` CLI, `tsx`, and `scripts/invite.ts` working)
   - `release-manifest.json` (`version`, `commit`, `builtAt`, `nodeAbi`, `arch`, `pyodideHash`, `breakingWorkflowSteps` flag if annotated)
3. Produces `ponder-chat-<version>-linux-x64.tar.gz` and `checksums.txt` (`sha256sum`), uploads them to the GitHub Release along with auto-generated release notes.

**Pyodide sandbox handling:** Keep the existing content-hash reuse logic (`SANDBOX_HASH` over `sandbox/pyodide/{package-lock.json,packages.ts,setup.sh}`). If the hash matches the previous release on the VM, copy `node_modules` and `vendor` from the previous release in <1 second; only run `sandbox/pyodide/setup.sh` when the sandbox dependencies actually changed (or optionally ship a separate `ponder-pyodide-<hash>.tar.gz` asset later for fully offline installs).

### Drain mode in Ponder Chat

To eliminate the race where new chats start while waiting for `thread_runs where finished_at is null` to reach zero:

- Add an internal loopback-only control endpoint on `ponder-chat` (protected by a shared loopback secret `PONDER_OPS_INTERNAL_SECRET` in `/etc/ponder-chat/env`, blocked by Caddy just like `/.well-known/workflow/*`):
  - `GET /_internal/status`: returns `{ activeRuns, draining, version, uptimeSeconds, dbOk, workerLockHeld, pythonReady, webBuildPresent, s3Enabled }`. `activeRuns` is the unfinished `thread_runs` plus the chats admitted whose run has no row yet. It is `null` when the database does not answer: an unknown count is never `0`. `version` is `PONDER_RELEASE_VERSION`, else `release-manifest.json`'s, else `package.json`'s, else `"dev"`.
  - `POST /_internal/drain` (`{ draining: true | false }`): toggles an in-memory drain flag. While draining:
    - Existing in-flight replies continue and stream to completion.
    - New message-send requests return `503` with a clean user-facing message (`"Ponder Chat is updating — try again in a moment."`). The check and the admission are one step: a message admitted before drain mode went on counts in `activeRuns` until its start ends, so the drain waits for it.
    - Reading threads, auth, and `/health` continue normally.
- Because the flag is in-memory, if an update is aborted or the server restarts, draining resets cleanly to `false`.

### Step-by-step update flow in `ponder-ops`

Triggered from the **Releases** page (or via API) for a chosen GitHub Release tag (only one update job can run at a time across Ponder Chat deploys, rollbacks and `ponder-ops` self-updates, guarded by a lock in `ops.db`):

1. **Preflight:** Check disk space (at least 2 GB free), verify target arch (`linux-x64`) and Node major version (`v24`), fetch release metadata and `checksums.txt` from GitHub Releases.
2. **Download & verify:** Download tarball to `/srv/ponder-chat/.staging/<version>.tar.gz`, verify `sha256`, extract to `/srv/ponder-chat/releases/<timestamp>-<version>/`.
3. **Prepare release:**
   - Reuse or build `sandbox/pyodide/` via `.hash`.
   - Carry over the last 14 days of hashed assets from the previous release's `dist/assets` (`cp -p`, preserving mtimes so open browser tabs keep loading old lazy chunks).
4. **Pre-update safety backup:** Take an immediate local `pg_dump` tagged `pre-update-<from>-to-<to>` (and optionally upload to `manual/<instance>/` in S3). Record its path in `ops.db` against the deploy run.
5. **Drain in-flight replies:**
   - Default mode ("Safe drain"): call `POST /_internal/drain { draining: true }`, poll `/_internal/status` until `dbOk && activeRuns == 0` (up to configurable timeout, e.g. 120s), streaming live status to the UI via SSE. A `null` count is never taken as drained: when the timeout expires without a verified count, the update is cancelled and drain mode turned off, even with "Force after drain timeout".
   - If timeout expires, abort cleanly (`draining: false`) unless the operator chose "Force after drain timeout" or "Force now".
6. **Migrate & install server config:**
   - Run `npx --no-install bootstrap` (workflow migrations) as the release prepare step.
   - If units or Caddyfile changed, invoke the root-owned helper (`sudo /usr/local/libexec/ponder-ops-helper apply-config <release-dir>`).
7. **Switch & health-check:**
   - Atomically flip `/srv/ponder-chat/current` symlink to the new release directory.
   - Restart `ponder-chat` via `ponder-ops-helper restart`.
   - Poll `http://127.0.0.1:3500/_internal/status` (and `/health`) for up to 60 seconds, verifying `dbOk && webBuildPresent && workerLockHeld`.
8. **Auto-rollback on failure:**
   - If health fails, flip `current` back to the previous release, apply the previous release's systemd unit and Caddyfile again (`apply-config`, when the new release's were installed), and restart `ponder-chat`. A manual rollback applies the target release's config before it restarts too.
   - **Migration warning:** If the new process already ran forward-only DB migrations before failing, clearly warn the operator in the UI and highlight the exact `pre-update` backup dump path needed for a full DB rollback.
9. **Prune old releases:** Keep the last 5 releases sorted by **release directory name/timestamp** (never by `mtime`, which tarball extraction can alter), and never delete `current` or `previous`.

### `ponder-ops` self-update (`ops/v*` tags)

A separate workflow `.github/workflows/ops-release.yml` triggers on tags `ops/v*`:
- Builds `ops/web/` (`npm ci && npm run build`) into `ops/web/dist/`.
- Cross-compiles `CGO_ENABLED=0 go build -trimpath -ldflags="-s -w -X main.version=..."` via GoReleaser for `linux/amd64` (and `linux/arm64`).
- Publishes `ponder-ops-<version>-linux-<arch>.tar.gz` + `checksums.txt`.

In the console, if a newer `ops/v*` release is available, clicking **Update Console**:
1. Downloads the new binary to `/opt/ponder-ops/ponder-ops.new` and verifies `sha256`.
2. Copies current binary to `/opt/ponder-ops/ponder-ops.prev`, atomically `os.Rename`s `.new` over `/opt/ponder-ops/ponder-ops`.
3. Gracefully closes HTTP/SQLite and exits cleanly so `systemd` (`Restart=always`) boots the new binary within 1–2 seconds (the UI reconnects and shows the new version).

## `ponder-ops` single-binary architecture

### Directory layout (`ops/`)

```
ops/
├── go.mod
├── go.sum
├── .goreleaser.yml
├── cmd/
│   └── ponder-ops/
│       └── main.go              # Entrypoint, flags, signal handling, wiring
├── internal/
│   ├── config/                  # koanf: defaults -> config.toml -> PONDER_OPS_* env -> flags
│   ├── store/                   # modernc.org/sqlite migrations + queries (ops.db)
│   ├── auth/                    # Pluggable middleware: cloudflare_access | tailscale | token
│   ├── backup/                  # pg_dump, filippo.io/age, S3 upload/copy/presign, restore test
│   ├── release/                 # GitHub Releases API, sha256 verify, drain, swap, rollback, self-update
│   ├── sentinel/                # 5-min health checks, 6h repeat/resolve ntfy alerts, 09:00 IST summary
│   ├── logs/                    # journalctl reader + ring buffer + SSE broadcaster
│   ├── sysinfo/                 # systemd unit states, disk/RAM/CPU, Postgres stats, Ponder status
│   └── api/                     # Chi/stdlib net/http routes, SSE streaming, embedded SPA handler
└── web/                         # React + Vite + shadcn/ui (preset b3ZzWABa5o)
    ├── embed.go                 # //go:embed all:dist
    ├── package.json
    ├── vite.config.ts           # base: '/', dev proxy /api -> 127.0.0.1:3501
    └── src/
        ├── pages/               # Overview, Backups, Releases, Logs, Settings
        └── components/          # shadcn/ui primitives + console widgets
```

### Frontend embedding & dev mode

- `ops/web/embed.go` uses `//go:embed all:dist` (including `_`-prefixed Vite chunks).
- Hashed files under `/assets/*` are served with `Cache-Control: public, max-age=31536000, immutable` (plus pre-compressed `.gz` negotiation if built with gzip assets).
- `/api/*` misses always return JSON `404` (never `index.html`).
- All other GET routes fall back to `index.html` with `Cache-Control: no-cache`, behind the auth middleware.
- In dev mode (`--dev-web` or Vite dev server on `:5173` proxying `/api` to Go on `:3501`), frontend HMR works without rebuilding Go.
- When scaffolding `ops/web/`: ensure the `shadcn/ui` skill is installed (`npx skills add shadcn/ui`), then initialize with `npx shadcn@latest init --preset b3ZzWABa5o --template vite`.

### SQLite schema (`/var/lib/ponder-ops/ops.db`)

Pure-Go `modernc.org/sqlite` in WAL mode, auto-migrated on startup:

```sql
create table if not exists backup_runs (
	id text primary key,
	started_at text not null,
	finished_at text,
	trigger text not null,              -- scheduled | manual | pre-update
	status text not null,               -- running | ok | failed
	local_path text,
	s3_keys text not null default '[]', -- JSON array of uploaded/promoted keys
	tiers text not null default '[]',   -- JSON array: ["daily","weekly",...]
	unencrypted_bytes integer,
	encrypted_bytes integer,
	sha256 text,
	release_version text,
	error text
);

create table if not exists restore_tests (
	id text primary key,
	started_at text not null,
	finished_at text,
	backup_source text not null,        -- local filename or s3 key
	status text not null,               -- running | ok | failed
	threads_count integer,
	users_count integer,
	workspaces_count integer,
	error text
);

create table if not exists deploy_runs (
	id text primary key,
	started_at text not null,
	finished_at text,
	actor text not null,                -- CF Access email, Tailscale user, or token label
	target text not null,               -- ponder-chat | ponder-ops
	from_version text,
	to_version text not null,
	status text not null,               -- running | ok | rolled_back | failed
	pre_backup_id text references backup_runs (id),
	steps_json text not null default '[]',
	error text
);

create table if not exists sentinel_checks (
	check_key text primary key,         -- service-ponder-chat, health, disk, backup, etc.
	status text not null,               -- ok | failing
	message text not null default '',
	checked_at text not null,
	failing_since text,
	last_alerted_at text
);

create table if not exists sentinel_events (
	id integer primary key autoincrement,
	created_at text not null,
	check_key text not null,
	event_type text not null,           -- alert | repeat | resolved | daily_summary
	message text not null
);
```

### Configuration (`/etc/ponder-ops/config.toml`)

Owned by `root:ponder-ops`, mode `0640` (unreadable by `ponder-chat`). Environment variables (`PONDER_OPS_*` with `__` nesting) override TOML values:

```toml
[instance]
id = "acme"                         # unique slug used in S3 keys and ntfy titles
domain = "chat.acme.org"
ops_domain = "ops.acme.org"

[server]
listen = "127.0.0.1:3501"           # never 0.0.0.0 in production
data_dir = "/var/lib/ponder-ops"

[auth]
mode = "cloudflare_access"          # cloudflare_access | tailscale | token
# cloudflare_access:
cf_team_domain = "https://acme.cloudflareaccess.com"
cf_audience = "<application-aud-tag>"
# tailscale:
tailscale_allowed_users = []        # optional email/login allowlist; empty = any tailnet user
# token (self-hosters & SSH tunnels):
password_hash = ""                  # argon2id hash
api_token_hashes = []               # sha256 hex of bearer tokens for API/fleet clients

[ponder]
root_dir = "/srv/ponder-chat"
internal_url = "http://127.0.0.1:3500"
internal_secret_file = "/etc/ponder-ops/internal-secret"
db_dsn = "postgres://ponder_backup:<pw>@127.0.0.1:5432/ponder_chat?sslmode=disable"

[github]
repo = "bwhtech/ponder_chat"
token = ""                          # read-only fine-grained PAT (contents:read) for private repos

[backup]
schedule = "02:15"                  # UTC daily
restore_test_weekday = "sunday"
local_dir = "/var/backups/ponder-chat"
local_keep = 14
age_recipients = ["age1..."]        # public keys only; private key stays off-server
yearly_enabled = false              # opt-in per org data retention policy

[backup.s3]
endpoint = "https://s3.ap-south-1.amazonaws.com"
region = "ap-south-1"
bucket = "ponder-chat-backups"
path_style = false
access_key_id = ""
secret_access_key = ""

[sentinel]
interval_seconds = 300
repeat_alert_hours = 6
daily_summary_time = "09:00"
daily_summary_tz = "Asia/Kolkata"
notify_url = ""                     # ntfy topic URL
spend_alert_usd = 10.0
disk_alert_percent = 85
memory_min_free_percent = 10
backup_max_age_hours = 26
```

## Security boundary and least privilege

### Auth modes (in detail)

Every request (UI and API) passes through `internal/auth`, which attaches an `Actor` string (used for `deploy_runs.actor` and audit logs):

1. **`cloudflare_access` (primary for our managed fleet):**
   - Caddy serves `ops.<domain>` on Cloudflare IPs only (`deploy/cloudflare-ips`).
   - Go validates `Cf-Access-Jwt-Assertion` (cookie `CF_Authorization` or header) against `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs` (cached JWKS with key-rotation refresh), checking `aud`, `iss`, `exp`, and `nbf`.
   - Also supports Cloudflare Service Tokens (`CF-Access-Client-Id` + `CF-Access-Client-Secret`, which Cloudflare turns into a valid `Cf-Access-Jwt-Assertion` with `common_name` set) — ready for a future fleet aggregator.
2. **`tailscale`:**
   - Exposed only via `tailscale serve https / http://127.0.0.1:3501`.
   - Go calls the local Tailscale daemon (`WhoIs` over `/var/run/tailscale/tailscaled.sock` or verifies Tailscale Serve headers only from `127.0.0.1`), checking `tailscale_allowed_users` if set.
3. **`token` (self-hosters & emergency SSH tunnel):**
   - Browser signs in via a server-rendered Go login page (`POST /auth/login`) checked against `password_hash` (Argon2id), issuing an `HttpOnly`, `SameSite=Lax`, `Secure` signed session cookie with rate limiting.
   - Programmatic API callers pass `Authorization: Bearer <token>` matched in constant time against `api_token_hashes`.

### Systemd & OS privileges

- **`ponder-chat.service` (unchanged hardening):** runs as `ponder-chat`, `ProtectSystem=strict`, cannot read `/etc/ponder-ops/`, cannot access S3 backup creds, cannot write `/srv/ponder-chat/releases`, no sudo.
- **`ponder-ops.service`:** runs as dedicated system user `ponder-ops` (member of `systemd-journal` for read-only journal access; owns `/var/lib/ponder-ops`, `/opt/ponder-ops`, `/var/backups/ponder-chat`, and `/srv/ponder-chat/releases`).
  - **No `NOPASSWD:ALL`:** Instead, one small, root-owned, immutable shell helper `/usr/local/libexec/ponder-ops-helper` (mode `0755`, owned `root:root`) is allowed in `/etc/sudoers.d/90-ponder-ops` with exact subcommands only:
    - `ponder-ops-helper restart-app` (`systemctl restart ponder-chat`)
    - `ponder-ops-helper stop-app` / `start-app`
    - `ponder-ops-helper apply-config <release-name>` (validates `<release-name>` matches `^[A-Za-z0-9._-]+$`, installs allowlisted `ponder-chat.service` & renders/validates/reloads Caddyfile)
    - `ponder-ops-helper run-bootstrap <release-name>` (validates `<release-name>` and runs `npx --no-install bootstrap` as `ponder-chat` with `/etc/ponder-chat/env` so `ponder-ops` never needs read access to `/etc/ponder-chat/env`)
    - `ponder-ops-helper restore-test <dump-path>` (validates path is inside `/var/backups/ponder-chat`, creates/restores/drops `ponder_chat_restore_test` only — never touches `ponder_chat`). The dump is untrusted, so `pg_restore` and the counts run as the `ponder_restore_test` role (no superuser or other attributes, no memberships, no `CONNECT` on `ponder_chat`), over 127.0.0.1 with a password made for the run, from the OS user `nobody`.
  - `pg_dump` runs directly as `ponder-ops` over loopback TCP using the read-only `ponder_backup` Postgres role (no `sudo -u postgres` needed for routine backups).

## Replacing `sentinel.sh`

`ponder-ops` absorbs every check currently in [deploy/sentinel.sh](/home/hussain-agents/.t3/worktrees/ponder_chat/t3-f8ccf765-281222f337d53f53/deploy/sentinel.sh), so `ponder-chat-sentinel.{service,timer}`, `ponder-chat-daily.{service,timer}`, and `ponder-chat-backup.{service,timer}` are all retired:

- **Every 5 minutes:**
  - Systemd active state for `ponder-chat`, `caddy`, `postgresql`
  - `/health` + `/_internal/status` on `127.0.0.1:3500`, plus public `https://<domain>/health`
  - Disk usage (`< 85%`) and available memory (`>= 10%`)
  - Last successful backup + offsite upload age (`< 26h`) and last restore test age (`< 8d`)
  - Postgres queries (via `ponder_backup` role): failed workflow runs (last 15m), stuck `thread_runs` (`> 15m`), `graphile_worker._private_jobs` with `attempts >= 3`, daily OpenRouter spend vs `spend_alert_usd`
  - Journald scan for `"reply degraded:"` in the last 15m
- **Alert state machine (in `sentinel_checks`):** Sends high-priority ntfy alert on first failure, repeats every 6 hours while failing, and sends low-priority resolution when it recovers.
- **Daily summary (09:00 IST):** Same metrics as `sentinel.sh --daily` (active people, replies, failures, model calls, OpenRouter spend, top 3 spenders, out-of-credits count, pending credit requests, invited/signed up, disk, last backup + S3 status, last restore test).
- **External liveness:** Because a dead VM cannot alert on itself, keep one external uptime monitor (UptimeRobot / Better Stack) pinging `https://<domain>/health`.

## HTTP API (fleet-ready)

Designing the API cleanly now means a future 1-to-many fleet dashboard only needs a list of instance URLs + auth tokens to manage all instances from one screen:

| Endpoint | Purpose |
| --- | --- |
| `GET /api/overview` | Instance identity, running Ponder Chat + `ponder-ops` versions, service states, CPU/RAM/disk, DB size, active `thread_runs`, latest backup & restore test, and all `sentinel_checks` |
| `GET /api/backups` | Combined list of local dumps + S3 backups (grouped/filterable by tier `daily`/`weekly`/`monthly`/`yearly`/`manual`) + recent `backup_runs` & `restore_tests` |
| `POST /api/backups/run` | Trigger an immediate encrypted backup + S3 upload (`trigger: "manual"`) |
| `POST /api/backups/restore-test` | Run a scratch-DB restore verification on the latest (or specified local) dump |
| `POST /api/backups/download` | Return a short-lived (5-minute) presigned S3 GET URL for a chosen `.dump.age` object |
| `GET /api/releases` | Installed releases on disk (`current`, `previous`, older) + available GitHub Releases (`v*` for Ponder Chat, `ops/v*` for `ponder-ops`) with markdown release notes |
| `POST /api/releases/deploy` | Start a Ponder Chat update (`{ version, drainMode: "safe" \| "force", timeoutSeconds }`); returns `deployRunId` |
| `POST /api/releases/rollback` | Roll back `current` symlink to a previous release on disk (warns if DB migrations ran after it) |
| `POST /api/releases/self-update` | Update `ponder-ops` itself to a chosen `ops/v*` tag |
| `GET /api/deploys` | Historical `deploy_runs` with actor, timestamps, pre-backup link, and step log |
| `GET /api/deploys/:id/stream` | SSE stream of live deploy step progress (download -> verify -> pre-backup -> drain -> migrate -> swap -> health) |
| `GET /api/sentinel/events` | Recent alert / resolution / daily summary log + `POST /api/sentinel/test-alert` |
| `GET /api/logs/stream` | SSE live stream of `journalctl -u ponder-chat` (or `caddy` / `ponder-ops` / `postgresql`) with unit selector, level filter, and tail lines |

## Console UI (`ops/web/`, shadcn/ui)

Five focused views inside a clean sidebar layout:

1. **Overview** — Top status bar (instance name, running version + "Update available" badge, active replies count, last backup age); service cards (`ponder-chat`, `postgresql`, `caddy`, `jaeger`); disk/RAM/DB gauges; live **Sentinel Checks** table (green/red badges, failing duration, last alert time) + "Send test alert".
2. **Backups** — GFS tier summary strip (Daily / Weekly / Monthly / Yearly counts & latest timestamps), **"Backup now"** and **"Run restore test"** buttons, filterable table of S3 & local backups with size, release version, sha256, and **"Download `.dump.age`"** action, plus recent run/restore-test history.
3. **Releases & Updates** — Current live release + active `thread_runs` indicator; list of GitHub Releases with rendered changelogs; **"Deploy"** dialog (shows active replies live, lets you pick Safe Drain vs Force, shows pre-update dump step); live step-by-step deploy progress drawer (SSE); **"Rollback"** action for kept local releases; separate banner/card for **`ponder-ops` self-update**.
4. **Logs** — Live streaming `journalctl` viewer (unit picker: `ponder-chat`, `ponder-ops`, `caddy`, `postgresql`, search/filter, pause/resume, copy trace ID).
5. **Instance Info** — Read-only summary of non-secret config (auth mode, S3 bucket/endpoint/tiers, `age` recipient fingerprints, GitHub repo, ntfy configured yes/no, DR restore checklist & commands).

## Implementation phases

Each phase delivers standalone production value and can be merged and rolled out incrementally:

### Phase 1: CI release tarballs & Ponder Chat drain mode
- Add `GET /_internal/status` and `POST /_internal/drain` (guarded by `PONDER_OPS_INTERNAL_SECRET`, blocked in `deploy/Caddyfile`) to Ponder Chat, plus `/health/deep` readiness checks.
- Add `.github/workflows/release.yml` triggered on `v*` tags: builds on Ubuntu 24.04 + Node 24, packages `.output/`, `dist/`, `deploy/`, `sandbox/pyodide/`, `scripts/`, runtime `node_modules/`, and `release-manifest.json`, and publishes tarball + `checksums.txt`.
- Test installing a CI tarball end-to-end on a staging VM and verify `sharp`, Pyodide `.hash` reuse, `bootstrap`, and 14-day `dist/assets` carryover.

### Phase 2: `ponder-ops` Go core, auth, SQLite, and S3 GFS backups
- Initialize `ops/` Go module (`CGO_ENABLED=0`), `koanf` config, `modernc.org/sqlite` store (`ops.db`), and pluggable `auth.mode` (`cloudflare_access` | `tailscale` | `token`) with unit tests for JWT verification, Tailscale auth, and Argon2id/bearer tokens.
- Implement `internal/backup`: `pg_dump` as `ponder_backup`, `filippo.io/age` encryption, S3 upload + tier-first GFS promotion (`daily/`, `weekly/`, `monthly/`, `yearly/`), presigned download URLs, local retention, and Sunday restore test.
- Document AWS S3 (shared bucket + IAM policy + lifecycle JSON) and Cloudflare R2 (bucket-per-instance + lifecycle) setup in `deploy/README.md`.

### Phase 3: Sentinel replacement, release manager, and live logs
- Port all `sentinel.sh` 5-minute checks, 6-hour repeat/resolution alerting, and 09:00 IST daily summary into `internal/sentinel`.
- Implement `internal/release`: GitHub Releases listing, sha256 verification, pre-update dump, drain polling, `bootstrap` migration, `ponder-ops-helper` privilege boundary, atomic symlink flip, `/_internal/status` verification, rollback, name-based pruning, and `ponder-ops` self-update (`ops/v*`).
- Implement `internal/logs` (journald SSE stream) and `internal/sysinfo`.
- Add `.github/workflows/ops-release.yml` + `ops/.goreleaser.yml`.

### Phase 4: Embedded shadcn/ui console (`ops/web/`)
- Install the `shadcn/ui` skill (`npx skills add shadcn/ui`) and scaffold `ops/web/` via `npx shadcn@latest init --preset b3ZzWABa5o --template vite`.
- Build the five views (Overview, Backups, Releases & Updates, Logs, Instance Info) against `/api/*` and SSE streams, embed via `//go:embed all:dist`, and add Go HTTP/E2E smoke tests.

### Phase 5: Provisioning & cutover
- Update `deploy/provision.sh` and `deploy/Caddyfile` to create the `ponder-ops` user, `ponder_backup` Postgres role, `/usr/local/libexec/ponder-ops-helper`, `/etc/sudoers.d/90-ponder-ops`, `ops.<domain>` Caddy block (when using CF Access), and `ponder-ops.service`.
- Migrate existing production VM(s) from `backup.sh` + `sentinel.sh` timers to `ponder-ops.service`, verify first scheduled S3 GFS backup + Sunday restore test + one live GitHub Release deploy, then retire `backup.sh` and `sentinel.sh`.

## Risks and mitigations

- **Forward-only DB migrations on rollback:** A failed release that already ran `startup.ts` migrations may leave schema changes incompatible with the previous release. Mitigation: automatic `pre-update` dump before every deploy + explicit warning in the rollback UI naming that dump.
- **S3 lifecycle age-out if backups stall:** Age-based S3 lifecycle rules delete old dailies even if new backups fail for a week. Mitigation: sentinel alerts immediately on backup failure and within 26h of any missed backup; daily lifecycle expiry has a 1-day buffer (8 days for 7 dailies).
- **Private repo GitHub token rotation:** If `bwhtech/ponder_chat` is private, VMs need a read-only fine-grained PAT (`contents:read`) to pull releases; expiring tokens silently break update checks. Mitigation: sentinel check flags GitHub API `401`/`403` errors so token expiry alerts before an urgent deploy.
- **R2/S3 workspace document drift on restore:** Deleting workspace docs removes objects from `PONDER_S3_BUCKET`. Mitigation: require bucket versioning + 30-day noncurrent retention in the provisioning checklist.
- **Node/OS drift between CI and VMs:** Native modules (`sharp`, `@cbor-extract`) break if a VM upgrades to Node 26 while CI builds on Node 24. Mitigation: `release-manifest.json` records `nodeAbi` and `arch`, and `ponder-ops` refuses to activate a release whose ABI doesn't match `node -p process.versions.modules` on the VM.

## Later

- **Thin fleet dashboard:** A single internal web app (or CLI) configured with the list of 2–10 instance URLs + Cloudflare Service Token / Tailscale access, calling `GET /api/overview`, `GET /api/backups`, and `POST /api/releases/deploy` across all instances at once.
- **One-click DR restore in UI:** Guided restore flow that fetches a `.dump.age`, prompts for the `age` private key in-memory (never persisted), restores into Postgres, and handles in-flight workflow cleanup.
- **ARM64 tarballs:** Add a `ubuntu-24.04-arm` matrix leg in `release.yml` if we move VMs to Hetzner CAX / AWS Graviton.
- **Cross-region S3 replication:** Replicate the backup bucket to a second region for disaster recovery against a regional cloud outage.
