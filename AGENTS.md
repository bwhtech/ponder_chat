# Agent & Contributor Guidelines

## Local Checks (Enforced via `hk`)

Install the repository git hooks once after cloning:

```bash
hk install
```

- **Pre-commit** (`hk.pkl`): formats staged files with `bun fmt`, forbids rule-suppression comments, and runs `bun lint` on staged TS/JS files.
- **Pre-push** (`hk.pkl`): runs `no-suppressions`, `bun fmt --check`, `bun check` (TypeScript 7), and `bun lint` in parallel (~6.5s locally), matching CI's fast checks.
- Do not bypass hooks with `--no-verify`.

## Branding / White-Label Name

Always use the configured white-label app name in user-facing copy, UI labels, error messages, emails, OAuth metadata, and system prompts (`brandName` or `appName` from `web/brand.ts` on the frontend; `Branding.appName` / `Branding.shortAppName` from `server/branding/Branding.ts` on the server). Never hardcode `"Ponder"` or `"Ponder Chat"` in user-facing text.

## Ponder Chat releases

Follow [Release Ponder Chat](README.md#release-ponder-chat) for every version, including patches.

- Merge feature and fix PRs into `develop`. Once CI passes, merge the intended `origin/develop` commit into an up-to-date `main` with `--no-ff` and push `main`.
- Wait for CI on the pushed merge commit. Create the annotated `vX.Y.Z` tag **only on that verified `origin/main` merge commit**. Never tag `develop` or a PR head. Never move a published tag.
- Verify the Release workflow, the manifest commit, the asset checksums and the notes against the previous Ponder Chat tag. The `ops/v*` tags belong to `ponder-ops`.

## CI Rules (Outrank Speed)

1. **Full suite before merge**: PR selection (`scripts/select-tests.ts`) only narrows PR feedback. The full suite (all unit shards, all e2e shards, Vue lint/typecheck, and the 95% merged coverage gate) always runs on `merge_group` and pushes to `develop`/`main`.
2. **Never hide failures**: No retries, wider timeouts, or skipped tests. A check or test that needs a retry has a bug — find and fix the root cause.
3. **Never check less**: Lint rules, type checks, and required checks only stay or grow. Never add `eslint-disable`, `oxlint-disable`, `@ts-ignore`, `@ts-expect-error`, or `@vue-ignore` comments.
4. **Keep it fast**: Every CI job enforces a runtime budget via `scripts/check-budget.ts`. If a job blows its budget, fix the regression or split the slow test file (> 20s).

## Test Suite Discipline & Evidence-Based Pruning

Every time you fix a failing test, log it in [`docs/test-failure-log.md`](docs/test-failure-log.md) as either:

- **`caught-regression`**: the test caught a real behavioral bug, broken contract, or race condition.
- **`change-detector`**: the test broke only because an internal detail changed while user-visible behavior remained correct.

After two weeks of logged evidence, delete test files that only act as change detectors.

### Protected Suites (Never Delete)

Never delete tests covering:

- **Authorization** (roles, org/team/workspace permissions, admin guards, CSRF/origin checks)
- **Privacy** (content redaction in traces/logs, tenant/user isolation, exfiltration guards)
- **Migrations** (schema idempotency, upgrades, rollbacks)
- **Concurrency** (durability, crashes, retries, locking, races)

### Banned Change-Detector Patterns

Do not add new tests that:

- Assert exact mock call counts or internal helper call order when an observable outcome (HTTP response, DB state, rendered DOM) can be asserted instead.
- Snapshot full HTML/CSS class lists or private component internals.
- Duplicate identical copy/label assertions across multiple layers without testing behavior.
- Share mutable state across tests or depend on file execution order (Vitest shuffles file order on every run).
