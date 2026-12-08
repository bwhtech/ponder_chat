# Ponder Chat: schedules

Goal: each person can ask Ponder to run a self-contained prompt at a future time or on a recurring cadence (for example, "every day at 7 PM" or "on Monday at 9 AM"). Each run opens a fresh chat thread under that person's own permissions and daily credits, shows its history and cost in **Settings → Schedules**, and notifies the person when it finishes or needs approval.

This file records the agreed design, schema, guardrails, build order, and risks before implementation begins.

## Status

Planned (not built yet). Scope for v1 is **personal, time-based schedules only** (one-time and recurring).

## Words

| Word | Meaning |
| --- | --- |
| Schedule | One person's saved prompt, recurrence rule, timezone, model, and notification settings. A row in `schedules`. The UI uses only this word (never "trigger"). |
| Run | One scheduled execution of a schedule, recorded in `schedule_runs` and linked to the fresh thread it opened. |
| Rule | A structured JSON schedule (`once`, `hourly`, `daily`, `weekly`, or `monthly`) evaluated in the schedule's IANA timezone. Never free-form cron syntax in the UI. |

## Decisions

| Topic | Choice | Why |
| --- | --- | --- |
| User-facing name | **Schedules** | Plain, matches Ponder's vocabulary (Workspaces, Memory, Connectors, Skills), works for both one-time and recurring runs. |
| v1 scope | Personal, time-based schedules only (`once`, `hourly`, `daily`, `weekly`, `monthly`) | Avoids shared-billing, permission-delegation, and inbound webhook security complexity in v1. |
| Scheduling engine | Postgres `schedules` + `schedule_runs` tables polled by a new fiber in `server/workflow/sweep.ts` | Fits Ponder's single-VM architecture. Only the server holding `becomeTheOnlyWorker` (`server/startup.ts`) runs sweeps, and `FOR UPDATE SKIP LOCKED` + `UNIQUE (schedule_id, scheduled_for)` make it horizontally safe later. |
| Why not `workflow.sleep()` | Rejected | Any deploy that changes workflow steps under `server/workflow/` breaks replays of active runs (`deploy/README.md`). A sleeping workflow would stay active across every deploy and fail; mutating or listing schedules in SQL is also far simpler. |
| Why not `graphile-worker` crontab or `systemd` | Rejected | `graphile-worker` crontab is static, UTC-only, and not designed for per-user dynamic schedules. `systemd` timers are for OS/ops scripts only. |
| Recurrence & DST | Structured JSON `rule` + IANA `timezone` (from browser default); compute next `TIMESTAMPTZ` in app code (evaluate `effect/Cron` + `effect/DateTime` first, fall back to `croner` if fall-back DST edge cases fail tests) | Never store fixed UTC offsets or add `INTERVAL '24 hours'` (which drifts across DST). Always unit-test spring-forward and fall-back transitions with Effect `TestClock` on `America/New_York` and `Europe/London`. |
| Misfire policy | Advance `next_run_at` strictly after `now()`; run only if `now() - scheduled_for <= min(1 hour, interval / 2)`, else mark `missed` | Never replay a backlog after VM downtime, and don't deliver a stale 7 PM digest at 3 AM. |
| Thread lifecycle | Always a **fresh thread per run**, titled `"<Schedule> · <Date>"`, marked unread in the sidebar | `Replies.start` cancels any active run on an existing thread (`server/workflow/replies.ts`), so appending could interrupt an open chat and would bloat context compaction. Decoupling also ensures deleting an old chat never breaks a schedule. |
| Memory & state | Read user Memory as normal; **skip writing to Memory** (`server/memory.ts`); v1 runs are stateless (no cross-run summary) | Scheduled runs benefit from knowing the person's context, but recurring boilerplate should not pollute personal Memory. Also skips `nameThread` (`server/thread-title.ts`) since the title is deterministic. |
| Tool approvals | Keep Ponder's existing signed approval flow (`server/workflow/approvals.ts`); never auto-approve | If a run calls an "Ask first" tool (mutating MCP tool or untrusted `web_fetch`), it pauses cleanly, marks `schedule_runs.status = 'needs_approval'`, lights the Settings attention dot, and emails a link to approve and continue. |
| Web modes | Allow `off` and `search`; exclude Perplexity `research` in v1 | Deep research runs for minutes at a high per-call cost and can quietly drain daily credits when unattended. |
| Credits & failures | Spend the owner's daily credits (`server/credits/Credits.ts`). Out of credits → `skipped_credits` (no retry, resumes next cycle). Auto-pause after **3 consecutive technical or connector failures** or lost workspace/model/account | Prevents broken connectors or removed models from failing forever while letting credit-capped users resume naturally after midnight UTC refill. |
| Creation & management | **Settings → Schedules** tab (`?settings=schedules`) + two chat tools: approvable `create_schedule` and read-only `list_schedules` | Matches Memory and Connectors in `SettingsModal.vue` (list + detail drill-down, amber attention dot, click-through to threads). Approvable `create_schedule` forces explicit confirmation of cadence, timezone, next fire time, and credit impact before saving. Edits/pauses/deletes stay in the UI for v1. |
| Notifications | Sidebar unread dot + email via `Mailer.ts` (`every_run` default, or `failures_only` / `off`). Email carries **title, status, and link only** unless the user opts into `include_reply_email` | Preserves Ponder's privacy stance (chat text stays inside Ponder by default) while giving immediate visibility into completions, pauses, and approvals. Never uses `Notify.ts` (admin-only ntfy). |
| Admin controls | Global enable/disable toggle + `maxSchedulesPerUser` (default `10`) in `Settings.ts`, `AdminEvents` audit rows, and scheduled-run spend attribution in `/admin` Usage (no prompt content visible to admins) | Gives org admins cost/abuse guardrails and spend visibility without exposing users' private prompts. |

## Database

Migrated in `server/schedules/Schedules.ts` and called from `migrateAll` in `server/startup.ts` (after `Workspaces` and `ThreadRuns`).

```sql
-- Default IANA timezone remembered per user (populated from browser)
ALTER TABLE users ADD COLUMN IF NOT EXISTS timezone TEXT;

-- Back-reference and unread indicator on generated threads
ALTER TABLE threads ADD COLUMN IF NOT EXISTS schedule_id TEXT;
ALTER TABLE threads ADD COLUMN IF NOT EXISTS unread BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS idx_threads_schedule ON threads (schedule_id) WHERE schedule_id IS NOT NULL;

CREATE TABLE schedules (
	id                   TEXT PRIMARY KEY,              -- ULID
	owner                TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	title                TEXT NOT NULL,
	prompt               TEXT NOT NULL,                 -- self-contained prompt
	model                TEXT NOT NULL,                 -- 'auto' or model id
	web                  TEXT NOT NULL DEFAULT 'off' CHECK (web IN ('off', 'search')),
	workspace_id         TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
	rule                 JSONB NOT NULL,                -- { freq, runAt?, hour?, minute?, byweekday?, bymonthday? }
	timezone             TEXT NOT NULL,                 -- validated IANA zone
	notify               TEXT NOT NULL DEFAULT 'every_run' CHECK (notify IN ('every_run', 'failures_only', 'off')),
	include_reply_email  BOOLEAN NOT NULL DEFAULT FALSE,
	enabled              BOOLEAN NOT NULL DEFAULT TRUE,
	paused_reason        TEXT,
	next_run_at          TIMESTAMPTZ,                   -- null when paused or completed 'once'
	last_run_at          TIMESTAMPTZ,
	consecutive_failures INT NOT NULL DEFAULT 0,
	created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
	updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
) WITH (autovacuum_vacuum_scale_factor = 0.05);

CREATE INDEX idx_schedules_due ON schedules (next_run_at) WHERE enabled AND next_run_at IS NOT NULL;
CREATE INDEX idx_schedules_owner ON schedules (owner, created_at DESC);

CREATE TABLE schedule_runs (
	id            TEXT PRIMARY KEY,                     -- ULID
	schedule_id   TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
	scheduled_for TIMESTAMPTZ NOT NULL,
	thread_id     TEXT,                                 -- deterministic id derived from schedule_runs.id
	run_id        TEXT,                                 -- workflow run id once started
	status        TEXT NOT NULL CHECK (status IN (
	                'claimed', 'started', 'done', 'failed',
	                'needs_approval', 'skipped_credits', 'skipped_busy', 'missed'
	              )),
	error         TEXT,
	started_at    TIMESTAMPTZ,
	finished_at   TIMESTAMPTZ,
	duration_ms   INT,
	cost_usd      DOUBLE PRECISION,                     -- snapshot from charged_runs for fast UI stats
	created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
	UNIQUE (schedule_id, scheduled_for)
) WITH (autovacuum_vacuum_scale_factor = 0.05);

CREATE INDEX idx_schedule_runs_schedule ON schedule_runs (schedule_id, created_at DESC);
CREATE INDEX idx_schedule_runs_inflight ON schedule_runs (status, created_at) WHERE status IN ('claimed', 'started');
```

## Scheduling, Dispatch & Scalability

Two new independent fibers are added to `server/workflow/sweep.ts` (running on `PONDER_SWEEP_SECONDS`, default 60s, completely outside `chatTurn`):

### 1. `startDueSchedules`
1. **Global guard:** If Schedules are disabled in `Settings`, return immediately.
2. **Atomic claim (1 transaction per tick):**
   - Select up to `LIMIT 20` due rows (`WHERE enabled AND next_run_at <= NOW() ORDER BY next_run_at FOR UPDATE SKIP LOCKED`).
   - For each claimed row:
     - Compute `next_run_at` strictly after `NOW()` (or `NULL` + `enabled = FALSE` for `freq: "once"`).
     - Check the misfire grace window (`NOW() - scheduled_for <= min(1 hour, interval / 2)`). If outside, insert `schedule_runs` with `status = 'missed'` and advance `schedules.next_run_at`.
     - Otherwise insert `schedule_runs` with `status = 'claimed'`, deterministic `thread_id`, `ON CONFLICT (schedule_id, scheduled_for) DO NOTHING`, and advance `schedules.next_run_at` + `last_run_at`.
3. **Crash recovery:** Also select `schedule_runs` stuck in `status = 'claimed'` with `run_id IS NULL` older than 2 minutes (and still within the grace window). Before starting, check `ThreadRuns.latest(threadId)` so a crash between `workflow.start` and updating `schedule_runs` never starts a second run.
4. **Start each run** (outside the claim transaction) via `Replies.startUnattended(...)`:
   - Success → update `schedule_runs` to `status = 'started'`, `run_id`, `started_at = NOW()`.
   - `OutOfCredits` → `status = 'skipped_credits'` (does not increment `consecutive_failures`).
   - `TooManyReplies` (`MAX_REPLIES_IN_FLIGHT = 3`) → `status = 'skipped_busy'` (one delayed retry after 5 minutes).
   - Revoked workspace access, deleted workspace, removed model, or disabled user → `status = 'failed'`, immediately auto-pause the schedule with `paused_reason`.

### 2. `reportFinishedSchedules`
1. Join `schedule_runs (status = 'started')` against `thread_runs (finished_at IS NOT NULL)`.
2. Inspect the settled run and saved thread:
   - Read only the scheduled turn: the prompt and its replies, up to the person's next message in the chat.
   - Check `thread_runs.failed` / `cancelled`, any pending `tool-approval-request` in the turn's last assistant message (`needs_approval`), and any connector OAuth errors recorded during the turn.
   - Compute `duration_ms` and sum `cost_usd` from `charged_runs` for the turn: the chat's calls, but only the ones before a later turn of the person's own.
   - A `needs_approval` run is read again each time its chat's run finishes. Once its turn no longer waits (the person approved in the chat), it becomes `done` (or `failed`) with the approval's cost, and no second email.
3. Update `schedule_runs` (`status`, `error`, `finished_at`, `duration_ms`, `cost_usd`), set `threads.unread = TRUE`, and update `schedules.consecutive_failures`:
   - `done` or `needs_approval` → reset `consecutive_failures = 0`.
   - `failed` (or connector auth failure) → increment `consecutive_failures`; at **3 in a row**, set `enabled = FALSE` and `paused_reason`.
4. Send email via `Mailer.send` when `notify = 'every_run'` (or `notify = 'failures_only'` on `failed` / `needs_approval` / auto-pause):
   - Default body: schedule title, status, timestamp, and deep link to the thread (or `?settings=schedules&schedule=<id>` on pause/failure).
   - If `include_reply_email = TRUE` and status is `done`, include the rendered plain-text reply.

### Why it stays fast as usage grows
- Every tick only reads due rows via `idx_schedules_due` (`O(due)`, not `O(total)`).
- `LIMIT 20` caps burst concurrency at top-of-the-hour peaks (e.g., 9:00 AM).
- `cost_usd` and `duration_ms` are snapshotted onto `schedule_runs` at completion, so **Settings → Schedules** renders 30-day performance metrics without scanning `runs`.
- Aggressive `autovacuum` settings keep hot partial indexes compact.

## Execution & Guardrails

### `Replies.startUnattended` (`server/workflow/replies.ts`)
Extracts the shared start path from `Replies.start` for unattended runs:
- Reuses `Credits.status`, `withPersonLock`, `inFlight` (`MAX_REPLIES_IN_FLIGHT = 3`), `Models.pick`, and `Workspaces.check(owner, workspaceId, "ask")` (mapped cleanly to auto-pause on `WorkspaceRefused` / `WorkspaceNotFound`).
- Creates the fresh thread with `title = "<Schedule> · <Date>"`, `schedule_id`, `workspace_id`, and a `UIMessage` carrying the schedule's `web` mode metadata.
- Skips `nameThread` (`server/thread-title.ts`) and skips `Memory.rememberTurn` when saving replies for threads with `schedule_id IS NOT NULL` (`server/workflow/reply.ts`), while still running `Memory.forRun` for recall.
- Tags telemetry (`runs.function_id` or attribution metadata) so `/admin` Usage can break down scheduled-run spend separately from interactive chats without revealing prompt text.

### Rule Schema (`server/schedules/rule.ts`)
- Validated with Effect `Schema` on both API routes and the `create_schedule` tool:
  - `once`: `{ freq: "once", runAt: "YYYY-MM-DDTHH:MM" }` (must be in the future).
  - `hourly`: `{ freq: "hourly", minute: 0..59 }`.
  - `daily`: `{ freq: "daily", hour: 0..23, minute: 0..59 }`.
  - `weekly`: `{ freq: "weekly", byweekday: nonEmptyArray(0..6), hour: 0..23, minute: 0..59 }`.
  - `monthly`: `{ freq: "monthly", bymonthday: 1..31, hour: 0..23, minute: 0..59 }` (clamp days > month length, e.g. 31 → last day of month).
- `timezone`: validated against `Intl.supportedValuesOf("timeZone")`.
- Spring-forward gap → next valid instant; fall-back overlap → first occurrence only.

## API, Chat Tools & UI

### HTTP Routes (`server/schedules/routes.ts`, mounted in `server/app.ts`)
All routes require a signed-in user and scope strictly to `owner = session.user.id`:
- `GET /api/schedules` — list user's schedules with latest run status and 30-day rollup (`runCount`, `successCount`, `totalCredits`).
- `POST /api/schedules` — create schedule (enforces global toggle + `maxSchedulesPerUser`, logs `AdminEvents` row).
- `GET /api/schedules/:id` — schedule detail + paginated `schedule_runs` history.
- `PATCH /api/schedules/:id` — edit prompt, rule, timezone, model, web, workspace, notify, or toggle `enabled` (recomputes `next_run_at`, clears `paused_reason` and `consecutive_failures` on resume).
- `DELETE /api/schedules/:id` — delete schedule (existing generated threads remain, with `schedule_id` preserved or nulled cleanly).
- `POST /api/schedules/:id/run` — "Run now": inserts an immediate `schedule_runs` claim (`scheduled_for = NOW()`) and starts it through `startUnattended`.
- `POST /api/threads/:id/read` (or clear `unread` on `GET /api/threads/:id`) — clears the sidebar unread dot when the person opens a scheduled thread.

### Chat Tools (`server/schedules/tools.ts`, registered in `server/workflow/reply-tools.ts`)
- **`create_schedule`** (`needsApproval: () => true`):
  - Input: `{ title, prompt, rule, timezone?, model?, web?, workspaceId?, notify? }`.
  - Prompt guidance instructs the model to write a fully self-contained `prompt` (no *"check the file above"*), default `timezone` to the user's saved zone, and confirm cadence/credit impact.
  - Approval card asks in one line and says when it runs: *"Create the schedule “Digest”?"* over *"Every Monday at 7:00 PM · Asia/Kolkata"*, with the prompt on request.
- **`list_schedules`** (`needsApproval: () => false`, read-only):
  - Returns the user's schedules (title, cadence, timezone, enabled/paused status, next run, last run status) so they can inspect them conversationally.
- Edits, pauses, and deletes happen in **Settings → Schedules** in v1.

### UI (`web/schedules/` + `web/settings/`)
- Add `"schedules"` to `SETTINGS_TABS` in `web/settings/state.ts` (`lucide-calendar-clock`, URL param `?settings=schedules` and `?settings=schedules&schedule=<id>`).
- Amber attention dot on the `Schedules` nav item in `web/settings/SettingsModal.vue` whenever any schedule is auto-paused or has a run in `needs_approval`.
- **`web/schedules/SchedulesPanel.vue`** (list view):
  - Header + **New schedule** button.
  - Each row shows title, plain-English rule + timezone, next run time, status badge (`Active`, `Paused`, `Needs approval`), 30-day runs/credits summary, and quick actions (**Run now**, **Pause/Resume**).
- **`web/schedules/SchedulePage.vue`** (detail & performance view):
  - Edit form (title, prompt, cadence builder, timezone selector, model picker with note on lighter models for hourly runs, workspace picker, web search toggle, notification selector + opt-in email body checkbox).
  - Banner showing `paused_reason` with a one-click **Resume** (or **Reconnect** link into `Settings → Connectors`) when paused.
  - **Performance & Run history** list: 30-day totals (runs, successes, failures, credits spent) and table of recent `schedule_runs` (time, status pill, duration, credits, error, and click-through `@open-thread` to open the chat and close Settings).
- **`web/ThreadList.vue`**:
  - Subtle clock icon and unread dot for threads with `unread === true`.

### Admin (`/admin`)
- `Settings.ts`: `schedulesEnabled` (boolean, default `true`) and `maxSchedulesPerUser` (integer, default `10`).
- `AdminEvents.ts`: record `schedule.created`, `schedule.paused`, `schedule.deleted` (with schedule id and owner, never prompt text).
- `/admin` Usage: surface scheduled-run spend alongside interactive chat spend.
- `deploy/README.md`: extend the pre-deploy check snippet to also warn when enabled schedules are due within the next 2 minutes.

## Build Order & Verification

1. **Phase 1 — Data model & rule engine**
   - `server/schedules/rule.ts` + `server/schedules/Schedules.ts` + migration in `server/startup.ts` and wiring in `server/runtime/layer.ts`.
   - Unit tests (`server/schedules/rule.test.ts`): all 5 rule types, month-end clamping, IANA validation, DST spring-forward and fall-back with Effect `TestClock` (`America/New_York`, `Europe/London`, `Asia/Kolkata`).
   - Integration tests (`server/schedules/Schedules.test.ts`): atomic claim, `UNIQUE` idempotency, misfire grace window, crash recovery of stale `claimed` rows, `once` auto-disable.
2. **Phase 2 — Execution, sweeps & notifications**
   - `Replies.startUnattended` in `server/workflow/replies.ts`, skip `rememberTurn` for scheduled threads in `server/workflow/reply.ts`, and `startDueSchedules` + `reportFinishedSchedules` in `server/workflow/sweep.ts`.
   - Email templates in `server/email/Mailer.ts` (done, needs approval, paused/failed).
   - Integration tests: credit exhaustion (`skipped_credits`), busy skip (`skipped_busy`), revoked workspace auto-pause, 3-failure circuit breaker, signed approval pause (`needs_approval`), and fake-OpenRouter run end-to-end.
3. **Phase 3 — API & Settings UI**
   - `server/schedules/routes.ts`, `web/schedules/*`, `SettingsModal.vue` tab + attention dot, `ThreadList.vue` unread badge, and `/admin` Settings + Usage attribution.
   - Typecheck (`npm run typecheck`, `npm run typecheck:server`) + lint (`npm run lint`).
4. **Phase 4 — Conversational chat tools & E2E**
   - `create_schedule` (approvable) and `list_schedules` in `server/schedules/tools.ts`, approval card formatting, `AdminEvents` logging, and `deploy/README.md` pre-deploy note.
   - Playwright E2E spec (`e2e/tests/schedules.spec.ts`): ask chat to schedule a prompt → approve card → verify in Settings → trigger **Run now** → verify unread thread and run history/cost.

## Later

- **Run-to-run state**: pass a short summary of the previous run so recurring monitors avoid repeating unchanged findings.
- **Conditional notifications ("Only when noteworthy")**: let the model suppress email when a check finds nothing new.
- **Full chat CRUD**: approvable `update_schedule`, `pause_schedule`, and `delete_schedule` tools in chat.
- **Workspace / team schedules**: shared schedules owned by a workspace with clear credit attribution.
- **Event / webhook triggers**: inbound signed webhooks or connector events firing a prompt.
- **Optional per-schedule approval bypass**: toggle to omit "Ask first" tools on strictly read-only digests.

## Risks

- **Silent credit drain from hourly schedules.** An hourly schedule that returns "nothing new" still spends tokens 24 times a day. Mitigated by showing cadence/credit warnings on the approval card and UI, enforcing `maxSchedulesPerUser`, disallowing `research` mode, and stopping cleanly on `OutOfCredits`.
- **Expired MCP OAuth tokens during unattended runs.** Normally `turnContextStep` continues without a failed connector, which would produce misleading digests. Mitigated by recording connector errors onto `schedule_runs`, alerting the user with a reconnect link, and auto-pausing after 3 consecutive failures.
- **DST & timezone bugs.** Users in DST regions expect local wall-clock time to hold steady. Mitigated by storing IANA zones + local rules (never UTC offsets) and locking down spring-forward/fall-back behavior with `TestClock` tests before shipping.
- **Prompt injection in unattended runs.** External web pages or emails read during a scheduled run could attempt to trigger mutating tools. Mitigated by never auto-approving "Ask first" tools (signed `tool-approval-request` stays mandatory) and keeping `include_reply_email` off by default.
- **Deploy timing.** Scheduled runs are normal `chatTurn` runs, so deploying a workflow-step change while one is mid-flight will fail that run just like an interactive reply. Mitigated by keeping scheduling and notifications out of `chatTurn` and checking for imminent schedules before deploying.
