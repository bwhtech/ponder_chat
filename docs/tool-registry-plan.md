# Ponder Chat: built-in Tool Registry, Tool Policy, and Web Tool Registry

Goal: give Ponder Chat one deep, extensible foundation for built-in Tools so adding, configuring, toggling, registering, or unregistering a Tool is local to that Tool's module. This plan refactors PR #232 (`feat/send-email`) to introduce the foundation and prove every seam with live migrated Tools (`schedules`, `send_email`, `write_artifact`, and `web`).

## Status

Implemented on `feat/send-email` (Slices 1 to 6). ADR-0003 is accepted.

The code differs from the blueprint below in these small ways. Where they differ, the code is right.

| Topic                  | What shipped                                                                                                                                                                       |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Audit log              | `AdminActions.setTool` writes the `AdminEvents` entry (`set-tool`). `ToolPolicy.set` only checks and saves the row.                                                                |
| `ToolRegistry.live`    | It is an empty registry. `server/tools/builtins.ts` registers the four built-in entries in it at startup.                                                                          |
| Packs                  | `ToolPack.absentGuidance` gives the text for a reply that has none of the pack's Tools, such as the web pack with the web off.                                                     |
| Invalid saved settings | The registry checks saved `config` at each read. `AdminToolEntry.configValid` is false when it does not pass, and the Tool stays out of replies until an admin saves or resets it. |
| Schedules              | `ToolPolicy.migrate` copies `settings.schedules_enabled` once. The setting stays, and `AdminActions` keeps it in step with the two Schedule Tools.                                 |
| Send email             | `ToolPolicy.migrate` backfills `settings.chat_email_enabled` to the `send_email` row if present, leaving any legacy column intact for safe rollback.                               |
| Workflow types         | `PlanContextRule`, `BuiltinStepCall`, and `BuiltinStepOutcome` are in `server/tools/workflow-types.ts`.                                                                            |
| Web registry           | `webToolRegistry` is exported from `web/tools/builtins.ts`, which fills it. Components load through `web/tools/drawings.ts`, so they stay in the transcript's chunk.               |
| Approval cards         | `ApprovalCardSpec` also has `settledFailure` and `slots`.                                                                                                                          |

## Words

| Word        | Meaning                                                                                                                                                                                                 |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tool        | A built-in capability in this repository that runs inside a reply, such as `web_search`, `write_artifact`, `create_schedule`, or `send_email`. See `GLOSSARY.md`.                                       |
| Tool Pack   | A cohesive group of Tools that share one prompt guidance block and cache-key slice, such as `web` (`web_search`, `web_fetch`, `offer_web_search`) or `schedules` (`list_schedules`, `create_schedule`). |
| Tool Policy | The runtime rule deciding whether a registered Tool is enabled and which typed config it uses, resolved by scope precedence (`workspace > role > org > default`).                                       |
| Connector   | An external MCP server behind `connector_search` and `connector_call`. Separate from built-in Tools.                                                                                                    |

## Decisions

| Topic                         | Choice                                                                                                                                                          | Why                                                                                                                                                   |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Built-in vs. Connector        | Built-in Registry for first-party Tools only; third-party SaaS stays on MCP Connectors                                                                          | First-party Tools need trusted Effect modules and bespoke Vue presentation; external apps need MCP isolation and lazy discovery.                      |
| Registration & Policy         | Code `register` / `unregister` on Effect `ToolRegistry`, plus Postgres `tool_policies` table                                                                    | Separates test/composition registration from org-level runtime toggles, with `(scope_type, scope_id)` ready for Workspace and role overrides later.   |
| Admin UI                      | Dedicated **Admin -> Tools** tab listing every registered built-in Tool by default; `EmailSettings.vue` syncs to the same `send_email` policy row               | One source of truth in Postgres; admins can toggle any Tool without per-tool columns or routes.                                                       |
| Workflow step seam            | Two generic durable step adapters (`runToolStep`, `runOnceToolStep`) in `server/workflow/steps.ts`; remove legacy per-tool steps for migrated Tools immediately | Keeps QuickJS workflow code free of Node, Postgres, Effect, Zod, and AI SDK runtime while deleting per-tool `StepCall` unions and `loop.ts` switches. |
| `send_email` scope in PR #232 | Keep self-only sending in this refactor; add external recipients in a follow-up using `tool_policies.config`                                                    | Lands the foundation cleanly while proving the typed policy config seam that external recipient rules will use.                                       |
| Eager vs. deferred loading    | Keep built-ins eager with deterministic `(order, name)` ordering; reserve `discovery` metadata                                                                  | Protects provider prompt-cache stability now without building premature search machinery before 12+ built-ins exist.                                  |
| Candidate 4 hooks             | Wire `planContext`, compaction (`transcript` + `summary`), `export-markdown`, and `recovered-steps` hooks upfront with live migrated adapters                   | Every seam has real live adapters immediately (`schedules`, `send_email`, `write_artifact`, `web`), avoiding hypothetical seams.                      |
| Rate limiting                 | Declarative `rateLimit?: LimitName` enforced in `ToolRegistry.executeStep` via `server/limits/RateLimits.ts`                                                    | Replaces PR #232's bespoke in-memory `Map` in `server/email/tool-steps.ts` with Ponder's existing `Clock`-testable rate limiter.                      |

## Hybrid Interface Blueprint

The design combines Effect-native Ports and Adapters (Design C backbone), Capability Packs and typed policy config (Design B), and minimalist workflow-safe projections (Design A).

### 1. Database Schema (`server/tools/ToolPolicy.ts`)

Migrated in `ToolPolicy.migrate` and called from `migrateAll` in `server/startup.ts`.

```sql
CREATE TABLE IF NOT EXISTS tool_policies (
	tool_name   TEXT NOT NULL,
	scope_type  TEXT NOT NULL DEFAULT 'org' CHECK (scope_type IN ('org', 'role', 'workspace')),
	scope_id    TEXT NOT NULL DEFAULT '',
	enabled     BOOLEAN NOT NULL DEFAULT TRUE,
	config      JSONB NOT NULL DEFAULT '{}'::jsonb,
	updated_by  TEXT,
	updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
	PRIMARY KEY (tool_name, scope_type, scope_id)
);
```

- Precedence: `workspace > role > org > tool default`.
- `scope_type = 'org'` requires `scope_id = ''`.
- Missing table (`42P01`) falls back cleanly to registered defaults.
- `ToolPolicy.set` validates `config` against the registered Tool's Zod `configSchema`, writes the row, and clears the in-memory `Ref` cache.
- `Settings.ts` no longer creates or reads `settings.chat_email_enabled` (added in PR #232) in favor of `tool_policies ('send_email', 'org', '')`; `migrate` backfills it if present (leaving any legacy column intact for safe rollback) and copies `settings.schedules_enabled` into `tool_policies` once.

### 2. Server `ToolPolicy` Module (`server/tools/ToolPolicy.ts`)

```ts
export type PolicyScopeType = "org" | "role" | "workspace";

export type PolicyScopeKey =
	{ readonly scopeType: "org"; readonly scopeId: "" } | { readonly scopeType: "role"; readonly scopeId: string } | { readonly scopeType: "workspace"; readonly scopeId: string };

export type PolicyEvalContext = {
	readonly workspaceId?: string;
	readonly roles?: readonly string[];
};

export type ResolvedPolicy = {
	readonly toolName: string;
	readonly enabled: boolean;
	readonly config: Record<string, unknown>;
	readonly source: PolicyScopeType | "default";
	readonly updatedBy: string | null;
	readonly updatedAt: string | null;
};

/** Plain serializable snapshot stored inside ToolsTurn for workflow replay determinism. */
export type PolicySnapshot = Record<string, { readonly enabled: boolean; readonly config: Record<string, unknown> }>;

export class ToolPolicy extends Context.Service<
	ToolPolicy,
	{
		readonly migrate: Effect.Effect<void, SqlError>;
		readonly evaluate: (
			defaults: ReadonlyMap<string, { readonly enabled: boolean; readonly config: Record<string, unknown> }>,
			ctx: PolicyEvalContext,
			options?: { readonly tools?: readonly string[]; readonly fresh?: boolean },
		) => Effect.Effect<Record<string, ResolvedPolicy>, SqlError>;
		readonly list: (scope: PolicyScopeKey) => Effect.Effect<readonly ToolPolicyRow[], SqlError>;
		readonly set: (input: SetToolPolicyInput) => Effect.Effect<ToolPolicyRow, InvalidToolPolicy | SqlError>;
	}
>()("ponder/tools/ToolPolicy") {}
```

Adapters: `ToolPolicy.postgres` (`PgClient`) and `ToolPolicy.memory(seed?)` for fast unit tests.

### 3. Server `ToolRegistry` Module (`server/tools/ToolRegistry.ts`)

Effectful Tools capture their narrow dependencies inside `make*Tool` constructors so `ServerTool.execute` has `R = never`.

```ts
export type ToolExecutionMode = "inline" | "step" | "step-once" | "user-answer";

export type ToolApprovalRule<TInput = unknown, TConfig = Record<string, unknown>> =
	"none" | "always" | ((ctx: { readonly input: TInput; readonly turn: ToolsTurn; readonly messages: ModelMessage[]; readonly config: TConfig }) => boolean | Promise<boolean>);

export type PrerequisiteStatus = { readonly met: true } | { readonly met: false; readonly reason: string };

export type AdminConfigField = {
	readonly key: string;
	readonly label: string;
	readonly description?: string;
	readonly kind: "boolean" | "number" | "select" | "string";
	readonly options?: readonly { readonly value: string; readonly label: string }[];
};

export type ServerTool<TInput = unknown, TOutput = unknown, TConfig extends Record<string, unknown> = Record<string, unknown>> = {
	readonly name: string; // /^[a-z][a-z0-9_]{1,63}$/, never containing "__"
	readonly order?: number;
	readonly admin: {
		readonly label: string;
		readonly summary: string;
		readonly category: "web" | "documents" | "automation" | "communication" | "compute" | "workspace" | "interaction";
		readonly defaultEnabled: boolean;
		readonly configSchema?: z.ZodType<TConfig>;
		readonly defaultConfig?: TConfig;
		readonly fields?: readonly AdminConfigField[];
		readonly settingsLink?: { readonly tab: string; readonly label: string };
	};
	readonly description: string;
	readonly inputSchema: z.ZodType<TInput>;
	readonly dynamicSchema?: boolean;
	readonly guidance?: (ctx: ToolPromptContext<TConfig>) => string | undefined;
	readonly enabledForTurn?: (turn: ToolsTurn, config: TConfig) => boolean;
	readonly cacheKey?: (turn: ToolsTurn, config: TConfig) => string;
	readonly prerequisite?: Effect.Effect<PrerequisiteStatus>;
	readonly mode: ToolExecutionMode;
	readonly approval: ToolApprovalRule<TInput, TConfig>;
	readonly rateLimit?: LimitName;
	readonly preflight?: (ctx: PreflightContext<TInput, TConfig>) => { readonly output: TOutput } | undefined;
	readonly execute?: (ctx: ToolExecutionContext<TInput, TConfig>) => Effect.Effect<TOutput, ToolExecutionFailed>;
	readonly planContext?: PlanContextRule;
	readonly compaction?: {
		readonly transcript?: (
			part: { readonly input: unknown; readonly output: unknown; readonly errorText: unknown; readonly state?: unknown },
			maxChars: number,
		) => string | undefined;
		readonly carryInSummary?: (covered: readonly UIMessage[], kept: readonly UIMessage[]) => string | undefined;
	};
	readonly discovery?: {
		readonly mode: "eager" | "deferred";
		readonly summary: string;
		readonly keywords: readonly string[];
	};
};

export type ToolPack = {
	readonly id: string;
	readonly order: number;
	readonly tools: readonly ServerTool<any, any, any>[];
	readonly guidance?: (ctx: PackPromptContext) => string | undefined;
	/** Read when the reply has none of the pack's Tools. */
	readonly absentGuidance?: (ctx: Omit<PackPromptContext, "tools">) => string | undefined;
	readonly cacheKey?: (turn: ToolsTurn) => unknown;
	readonly compaction?: ServerTool["compaction"];
};
```

`ToolRegistry` `Context.Service` methods:

- `register(entry: ServerTool | ToolPack)` — validates invariants, rejects duplicate names, bumps `revision` to invalidate memoized specs/setups, returns an unregister Effect or handle.
- `unregister(nameOrPackId: string)` — removes a Tool or Pack, bumps `revision`.
- `list` — deterministic order `(order, name)`.
- `adminCatalog` — live snapshot combining registered Tools, `ToolPolicy` rows, and live `prerequisite` checks for Admin -> Tools.
- `setupForTurn(turn, brandName)` — evaluates `ToolPolicy` + prerequisites once per turn, builds memoized `ToolSpec[]`, token estimate, `approvable[]`, compiled `planContext` rules, and ordered system prompt guidance.
- `planCalls(turn, calls, messages, approved)` — validates inputs via Zod, runs `preflight`, checks `approval`, runs `inline` tools, and emits generic `BuiltinStepCall` for `step` / `step-once` tools.
- `executeStep(call, ctx)` — re-verifies `ToolPolicy.evaluate(..., { fresh: true })`, re-checks live `prerequisite`, enforces `RateLimits.take(tool.rateLimit, owner)`, validates input, emits privacy-safe spans, runs `tool.execute`, and returns `{ ok: true, output } | { ok: false, output, refused? }`.
- `compactTranscript(...)` and `compactSummaryBlocks(...)` — pure compaction delegation for `server/compaction/transcript.ts` and `server/compaction/summary.ts`.

Adapters: `ToolRegistry.live` (filled by `server/tools/builtins.ts`) and `ToolRegistry.memory()` (empty isolated registry for unit tests).

### 4. Workflow Step Seam (`server/tools/workflow-types.ts`, `server/workflow/steps.ts`, `loop.ts`)

Workflow code keeps zero imports of Node, Postgres, Effect, Zod, or AI SDK runtime.

```ts
// server/tools/workflow-types.ts (types only)
export type PlanContextRule = {
	readonly calls: "none" | "turn" | "all";
	readonly keepCallInput: boolean;
	readonly keepResultPaths?: readonly string[]; // e.g. ["results[].url"]
	readonly keepResultMarker?: boolean;
};

export type BuiltinStepCall = {
	readonly tool: "builtin";
	readonly name: string;
	readonly input: unknown;
	readonly once: boolean;
	readonly approved: boolean;
};

export type BuiltinStepOutcome = { readonly ok: true; readonly output: unknown } | { readonly ok: false; readonly output: string; readonly refused?: boolean };
```

`server/workflow/steps.ts`:

- `runToolStep(call, ctx)` — default workflow retries (idempotent reads: `web_search`, `web_fetch`, `list_schedules`).
- `runOnceToolStep(call, ctx)` — `runOnceToolStep.maxRetries = 0` (non-idempotent writes: `create_schedule`, `send_email`).
- Remove `listSchedulesStep`, `createScheduleStep`, `webSearchStep`, and `webFetchStep`.
- `loop.ts` dispatches `step.tool === "builtin"` through `runToolStep` or `runOnceToolStep(...).catch(interruptedOrThrow)` and filters messages with `planContextMessages(this.messages, this.reply.tools.planContext)`.

### 5. Web Tool Registry & Shared `ApprovalCardShell` (`web/tools/`)

```ts
export type ToolDisplay = "folding" | "standing" | "card";

export type ApprovalCardSpec<TInput = Record<string, unknown>, TOutput = Record<string, unknown>> = {
	readonly icon: string;
	readonly question: (input: TInput) => string;
	readonly settledTitle: (part: ToolMessagePart) => string;
	readonly subtitle: (input: TInput, ctx: ApprovalRenderContext) => string;
	readonly meta?: (input: TInput, ctx: ApprovalRenderContext) => readonly string[];
	readonly blockedReason?: (input: TInput) => string | undefined;
	readonly details?: (input: TInput) => { readonly showLabel: string; readonly hideLabel: string; readonly markdown: string } | undefined;
	readonly settledDetail?: (part: ToolMessagePart, ctx: ApprovalRenderContext) => string | undefined;
	readonly resultAction?: (output: TOutput) => { readonly label: string; readonly onClick: () => void } | undefined;
};

export type WebTool = {
	readonly name: string;
	readonly display: ToolDisplay;
	readonly renderer?: Component;
	readonly approvalCard?: ApprovalCardSpec<any, any>;
	readonly customApproval?: boolean;
	readonly openCall?: "standard" | "question" | "ignore";
	readonly label?: (part: ToolMessagePart, ctx: WebToolLabelContext) => ToolLabel | undefined;
	readonly toMarkdown?: (part: { readonly state?: string; readonly input?: Record<string, unknown>; readonly output?: Record<string, unknown> }) => string;
	readonly suppressRecoveredFailure?: (part: UIMessage["parts"][number], ctx: RecoveredFailureContext) => boolean;
};
```

- `createWebToolRegistry()` returns a reactive registry (`register`, `unregister`, `snapshot()`) with a default app instance, `webToolRegistry`, that `web/tools/builtins.ts` fills and exports.
- When a `WebTool` defines `approvalCard` without a custom `renderer`, `register` auto-binds `ApprovalCardShell.vue` to that spec and sets `customApproval = true`.
- `ToolContext.vue`, `tool-lines.ts`, `thinking.ts`, `ChatView.vue` (`CARD_TOOLS`), `export-markdown.ts`, `recovered-steps.ts`, `message-queue.ts`, and `shared/open-calls.ts` all read from the registry instead of maintaining separate tool name lists. Delete the dead `tool-propose_plan` string from `open-calls.ts` and `message-queue.ts`.

## Build Order (Slices on `feat/send-email`)

1. **Slice 1 — Core Server Modules (`ToolPolicy` + `ToolRegistry` + `RateLimits`):**
   - Add `sendEmail` window to `server/limits/RateLimits.ts`.
   - Implement `server/tools/ToolPolicy.ts` (`tool_policies` migration, `postgres` + `memory` adapters, scope precedence, Zod config validation) and wire `migrate` into `server/startup.ts`.
   - Implement `server/tools/ToolRegistry.ts` (`live` + `memory` adapters, `ToolPack` support, deterministic sorting, auto cache-key derivation, `planCalls`, `executeStep` with double verification and privacy-safe spans).
   - Add unit + Postgres integration tests hitting the `ToolPolicy` and `ToolRegistry` interfaces directly.

2. **Slice 2 — Workflow Step Seam & Compaction Hooks:**
   - Replace per-tool `StepCall` entries for migrated Tools with `BuiltinStepCall` in `server/workflow/tool-outcomes.ts`.
   - Add `runToolStep` and `runOnceToolStep` (`maxRetries = 0`) in `server/workflow/steps.ts`; remove `listSchedulesStep`, `createScheduleStep`, `webSearchStep`, `webFetchStep`, and `sendEmailStep`.
   - Update `turnContextStep`, `reply-tools.ts`, and `loop.ts` (`planContextMessages` driven by `ToolSetup.planContext`).
   - Wire `server/compaction/transcript.ts` and `server/compaction/summary.ts` to consult `ToolRegistry` compaction hooks.

3. **Slice 3 — Migrate Four Live Adapters (`schedules`, `send_email`, `write_artifact`, `web`):**
   - Migrate `schedules` (`list_schedules` + `create_schedule`) as `schedulesPack`.
   - Migrate `send_email` (using `RateLimits`, `EmailSettings` prerequisite, `configSchema` with `recipientScope: "self"` default, backfilling and keeping legacy `settings.chat_email_enabled` in sync if present).
   - Migrate `write_artifact` (inline mode + compaction transcript and summary hooks).
   - Migrate `web` (`web_search`, `web_fetch`, `offer_web_search`) as `webPack` (dynamic approval, `searchesBefore` preflight, `planContext` rules).
   - Keep unmigrated Tools (`run_python`, `show_ui`, `use_skill`, `ask_user`, `Sources`, `Connectors`) working cleanly beside the registry for follow-up migration PRs.

4. **Slice 4 — Admin Tools API & UI + `EmailSettings.vue` Sync:**
   - Add `GET /api/admin/tools` and `PUT /api/admin/tools/:name` backed by `ToolRegistry.adminCatalog` and `AdminActions.setTool` (which calls `ToolPolicy.set` and writes the `AdminEvents` audit entry).
   - Add the **Admin -> Tools** tab listing every registered built-in Tool with toggle switches, prerequisite badges, and optional declarative config fields.
   - Bind `EmailSettings.vue`'s chat-email switch to the exact same `send_email` policy row.

5. **Slice 5 — Web Tool Registry & `ApprovalCardShell.vue`:**
   - Implement `web/tools/registry.ts` and `web/tools/ApprovalCardShell.vue`.
   - Register web adapters for `schedules`, `send_email`, `write_artifact`, `web` (plus existing unmigrated renderers so `ToolContext.vue` has one source of truth).
   - Replace `SendEmailPart.vue` and `CreateSchedulePart.vue` boilerplate with `ApprovalCardSpec` declarations (preserving schedule preview and chat-file attachment resolution).
   - Update `ToolContext.vue`, `tool-lines.ts`, `thinking.ts`, `ChatView.vue`, `export-markdown.ts`, `recovered-steps.ts`, `message-queue.ts`, and `shared/open-calls.ts`.

6. **Slice 6 — Verification & Docs:**
   - Run `bun check`, `bun lint`, `bun test`, `bun run typecheck:all`, and `e2e/tests/send-email.spec.ts` + schedule/web e2e specs.
   - Update `README.md` security and admin notes; mark ADR-0003 as `accepted`.

## Protected Invariants & Testing Strategy

- **Authorization & Policy:** Test org toggle off -> Tool omitted from `ToolSetup.specs` and prompt guidance; test mid-approval toggle off -> `executeStep` returns `{ ok: false, refused: true }` and never calls `Mailer` or `Schedules.create`.
- **Privacy (`server/tracing/privacy.ts`):** Verify `ToolRegistry.executeStep` spans emit only allowlisted keys (`gen_ai.tool.name`, `gen_ai.tool.call.id`, `ponder.outcome`, numeric counts) and never email subjects, bodies, recipients, or URL paths.
- **Migrations:** Test `ToolPolicy.migrate` idempotency against Postgres and verify scope precedence (`workspace > role > org > default`).
- **Concurrency & Durability:** Test `runOnceToolStep.maxRetries === 0` and `interruptedOrThrow` handling on restart; verify `register`/`unregister` invalidates `setupCache` with zero stale specs.
- **Replace, do not layer:** Test Tools through `ToolRegistry` and `WebToolRegistry` interfaces; delete obsolete shallow unit tests for removed per-tool step wrappers.

## Follow-ups After PR #232

1. **External email recipients:** Extend `send_email`'s `configSchema` (`recipientScope`, `allowedDomains`) and `inputSchema` (`to`) on top of `tool_policies.config` and `ApprovalCardShell` without touching workflow or registry plumbing.
2. **Remaining built-in migrations:** Move `run_python`, `show_ui`, `use_skill`, and `ask_user` onto `ToolRegistry` in small follow-up PRs, then delete remaining legacy branches in `reply-tools.ts`.
3. **Workspace and role policy UI:** Expose the already-indexed `(scope_type, scope_id)` rows in Workspace settings when needed.
4. **Deferred built-in discovery:** Activate `discovery` metadata if built-in Tool count exceeds 12 to 15.
