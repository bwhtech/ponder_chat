# 3. Built-in Tool Registry and durable workflow step seam

Date: 2026-12-29. Status: accepted.

## Context

Each reply runs inside a durable workflow (`"use workflow"` in `server/workflow/chat.ts` and `server/workflow/loop.ts`). The workflow bundle runs in QuickJS on every step resume. Workflow code must not import Node modules, Postgres, Effect, Zod, or the AI SDK runtime.

Before this decision, adding one built-in Tool (such as `send_email` in PR #232) required edits across twelve or more files: `ToolsTurn`, `replyTools`, the `toolSetup` cache key, `systemPrompt`, `StepCall`, `turnContextStep`, a dedicated `"use step"` function in `steps.ts`, a `switch` branch in `loop.ts`, a dedicated column in `settings`, custom admin routes, and seven client files. There was no seam to register or unregister a Tool in code, and no shared place to turn a Tool on or off at runtime.

Ponder also has Connectors (external MCP servers behind `connector_search` and `connector_call`). Without an explicit placement rule, future integrations could drift into built-in Tools, bloating system prompts and breaking provider prompt caching.

## Decision

1. **Built-in Tool vs. Connector placement rule.**
   A capability belongs in the built-in Tool Registry only when it is first-party code in this repository that needs direct access to Ponder's internal modules (`Files`, `Schedules`, `Mailer`, `Workspaces`, `Cards`, `Web pages`) or bespoke transcript presentation. Third-party SaaS integrations belong on MCP Connectors behind `connector_search` and `connector_call`.

2. **One deep `ToolRegistry` module and one `ToolPolicy` module.**
   Server Tools register through an Effect `Context.Service` (`ToolRegistry`) as either a single `ServerTool` or a `ToolPack` (for multi-Tool families such as `web` and `schedules` that share one guidance block). A pack can also give `absentGuidance`, which the model reads when the reply has none of the Tools in the pack. The registry starts empty. `server/tools/builtins.ts` registers the built-in Tools when the server starts, and the server does not start if one of them is not valid. Effectful Tools capture their narrow dependencies at construction time (`makeSendEmailTool`, `makeWebPack`), so `execute` has `R = never`.

   The registry holds `web_search`, `web_fetch`, `offer_web_search`, `write_artifact`, `list_schedules`, `create_schedule`, and `send_email`. The other Tools (`run_python`, `show_ui`, `use_skill`, `ask_user`, and the Sources Tools) stay beside it in `server/workflow/reply-tools.ts` until a later change moves them.

3. **Two generic durable step adapters across the workflow seam.**
   Workflow code never switches on the name of a registered Tool and never imports Node, Effect, Zod, or AI SDK runtime. `server/workflow/steps.ts` exposes two generic step adapters:
   - `runToolStep` (default workflow retries) for retryable built-in Tools such as `web_search`, `web_fetch`, and `list_schedules`.
   - `runOnceToolStep` (`maxRetries = 0`, paired with `interruptedOrThrow` in `loop.ts`) for non-idempotent side-effect Tools such as `create_schedule` and `send_email`.

   Streaming Tools that push intermediate drafts to `WritableStream` (`ask_sources` in `sourceToolStep`) keep their dedicated step adapter until a second streaming built-in Tool exists.

4. **Plain-data workflow projections in `ToolSetup`.**
   `turnContextStep` compiles active Tool `planContext` rules into `ToolSetup` (plain JSON data). `loop.ts` runs a small pure filter over those rules before calling `planToolCallsStep`. Adding, registering, or unregistering a Tool requires zero edits to `loop.ts`.

5. **Database-backed `ToolPolicy` with double verification.**
   Runtime enable/disable toggles and per-Tool JSONB settings live in `tool_policies (tool_name, scope_type, scope_id, enabled, config, updated_by, updated_at)`. Scope precedence is `workspace > role > org > tool default`. An admin can turn each registered Tool on or off in Admin -> Tools. The page writes `org` rows only. `AdminActions.setTool` saves the change through `ToolPolicy.set` and writes the audit entry. `ToolPolicy` itself writes no audit entries. A change to a Tool, `settings.schedules_enabled` and the audit entry are one transaction that locks the `settings` row, so two servers change them one after the other. An audit entry that can't be written is logged and does not undo the change.

   The role is the person's role in `users`. The registry reads it from the database for each check, never from the turn's data.

   `ToolRegistry` checks the policy and the live prerequisite at turn setup and when it plans a call. `ToolRegistry.executeStep` reads both again, without the cache, before a step runs. If an admin turns a Tool off after a person approves a call, the call does not run. The registry also checks the saved settings against the `configSchema` of the Tool each time it reads them. If they do not pass, the Tool stays out of replies, and Admin -> Tools shows this as `configValid: false`.

6. **Eager built-ins with deterministic ordering in v1.**
   Built-in Tools remain eager in v1, sorted deterministically by `(order, name)` to keep provider prompt-cache prefixes stable. The Tool interface reserves optional `discovery` metadata so built-in deferred discovery can activate cleanly once built-in count crosses 12 to 15.

7. **Client `WebToolRegistry` and shared `ApprovalCardShell`.**
   Client presentation (folding, standing, Card, approvals, labels, markdown export, recovered-failure suppression, and open-call rules) registers in one reactive `WebToolRegistry` module. `web/tools/builtins.ts` fills it and exports `webToolRegistry`. Tools that are not yet in the server registry are in the web registry too. Approval-gated Tools declare an `ApprovalCardSpec` that binds to `ApprovalCardShell.vue` automatically, with an escape hatch for custom Vue renderers.

## Consequences

- Adding a new built-in Tool becomes local to its own server module, one entry in `server/tools/builtins.ts`, and an optional entry in `web/tools/builtins.ts`. A Tool with a new rate limit also adds a window to `server/limits/RateLimits.ts`. `loop.ts`, `steps.ts`, `tool-outcomes.ts`, `reply-tools.ts`, `compaction/`, `ToolContext.vue`, `thinking.ts`, `ChatView.vue`, `export-markdown.ts`, `recovered-steps.ts`, and Admin Tools need zero edits.
- Removing legacy per-tool step functions (`listSchedulesStep`, `createScheduleStep`, `webSearchStep`, `webFetchStep`) immediately simplifies `steps.ts`, with the narrow trade-off that a workflow run that is in one of those steps across that single deploy cannot replay the old step name. That reply fails, and the person can retry it.
- Toggling any built-in Tool in Admin settings needs zero database migrations. Admin -> Settings -> Email reads and writes the same `tool_policies` row as Admin -> Tools.
- `settings.schedules_enabled` stays, because it also decides whether saved Schedules run. The first migration copies it to the rows of the two Schedule Tools. After that, `AdminActions` keeps them in step: the switch in Settings changes both Tools, and Schedules are on while at least one of the two Tools is on.
- Tests gain locality: unit tests compose `ToolRegistry.memory()` (an empty registry) and `ToolPolicy.memory()` with narrow fake adapters instead of mutating module singletons or constructing the full runtime graph.

## Alternatives that were not taken

- **Module-level singleton registry functions on the server.** Rejected because Vitest shuffles test files and bans shared mutable state across tests (`AGENTS.md`). An Effect `Context.Service` with `memory()` adapters gives clean isolation per test.
- **One `"use step"` function per built-in Tool.** Rejected because every new Tool forced edits across `tool-outcomes.ts`, `steps.ts`, and `loop.ts`. Retry semantics (`retryable` vs `once`) are the only behavior that varies across non-streaming built-in steps.
- **Static `BUILTIN_DESCRIPTORS` import inside `loop.ts`.** Rejected because `loop.ts` would ignore runtime `register` and `unregister` calls and force every Tool to maintain a third descriptor file under `shared/`.
- **Single JSONB column on `settings` for tool toggles.** Rejected because a dedicated `tool_policies` table keyed by `(tool_name, scope_type, scope_id)` supports future Workspace and role overrides without a second migration.
- **Runtime-loaded third-party plugins in the built-in registry.** Rejected because third-party tools are untrusted and already have an isolated protocol seam via MCP Connectors.
