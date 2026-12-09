# Test Failure Classification Log

Track every test failure fixed over a rolling 2-week window to decide, on evidence, which test files catch real regressions and which only act as change detectors.

- **`caught-regression`**: caught a real bug, race, missing migration, or contract break.
- **`change-detector`**: failed solely because an internal implementation detail changed with no user-visible bug.
- **Protected** (never delete regardless of log): authorization, privacy, migrations, concurrency.

| Date | Test File | Classification | Root Cause / Action |
|---|---|---|---|
| 2026-12-09 | `e2e/tests/microsoft-sign-in.spec.ts:186` & `e2e/tests/workspaces-documents.spec.ts:248` | `caught-regression` | Node default `keepAliveTimeout = 5000ms` raced Playwright keep-alive socket reuse after 5s waits (`ECONNRESET`). Fixed root cause in `server/entry.ts` (`keepAliveTimeout: 65_000`). |
| 2026-12-09 | `server/connector-catalog.check.ts:292` | `caught-regression` | Running 9 `.check.ts` processes concurrently on 4 cores starved the 500ms cold-search budget while `pdf-text` spawned 4 worker threads. Fixed concurrency cap (`PARALLEL_WORKERS=2`) in `package.json`. |
| 2026-12-09 | `server/schedules/Schedules.test.ts` | `caught-regression` | Random file order + sharding exposed a missing `Settings` migration in the isolated test schema (previously hidden when another test created `settings` first). Fixed migration in `beforeAll`. |
| 2026-12-09 | `server/schedules/report.test.ts` | `caught-regression` | Two sequential `started(id)` calls in the same millisecond generated identical `scheduled_for` timestamps, hitting `schedule_runs_schedule_id_scheduled_for_key` unique violation on fast runners. Fixed `started()` to offset default `createdAt` by monotonic counter `n` ms. |
| 2026-12-09 | `e2e/start.ts` (`e2e (8/10)` shutdown hang) | `caught-regression` | All 24 tests in shard 8 passed in 33.5s, then `e2e/start.ts` hung waiting for `ponder` to exit on `SIGTERM` until job timeout. Fixed `stop()` in `e2e/start.ts` to escalate to `SIGKILL` after 10s. |
| 2026-12-09 | `e2e/tests/reply-feedback.spec.ts:85` | `caught-regression` | Two durability specs running concurrently on a 4-core shard spawned 3 Ponder servers + 4 Chromium workers, starving the main server past the 10s reply assertion. Serialized extra durability servers per Postgres instance via session advisory lock in `e2e/durability.ts`. |
| 2026-12-09 | `e2e/tests/workspaces.spec.ts:1049` | `caught-regression` | Test asserted optimistic Pin/Unpin DOM state and immediately called `page.reload()` before `PUT`/`DELETE /api/workspaces/:id/pin` finished, aborting the write under coverage instrumentation. Fixed test to await the `/pin` response before reloading. |
