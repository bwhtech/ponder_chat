# MCP Server & OAuth 2.1 Access

Goal: let external MCP clients (Claude Code, Cursor, Codex, custom agents) authenticate with proper OAuth 2.1 + user consent and perform org-admin reads and bulk operations through a stateless `/mcp` server — built on **one unified permission layer** so team admins and normal users can use the exact same OAuth flow as more tools are added later.

## Architecture

### 1. One Permission Layer (`server/auth/Access.ts`)

MCP never introduces a second RBAC system. Every authorization decision resolves one live `Principal` from Postgres (`Accounts.statusOf` + `Teams.adminScope`) and evaluates `Access.can(principal, requirement)` across HTTP admin routes (`/api/admin/*`), OAuth consent (`/consent`, `guardOAuthConsent`), and the MCP server (`/mcp`):

- **App permissions (single source of truth, live from Postgres):**
  - `org:admin`: `!banned && users.role === "admin"` (shared with `/api/admin/*`)
  - `teams:admin`: `!banned && Teams.adminScope !== null` (fine-grained per-team checks live inside `server/teams/Teams.ts`)
  - `user`: `!banned` (fine-grained ownership/membership checks live inside `Workspaces`, `Threads`, `Schedules`, etc. when user-facing MCP tools are added)
- **OAuth delegation scopes (`shared/mcp-auth.ts`):**
  - `mcp:read`: view data your account has permission to see
  - `mcp:write`: make changes your account has permission to make (requires `mcp:read`)
  - Standard OIDC/refresh scopes: `openid`, `profile`, `email`, `offline_access`
- **Intersection rule (`server/mcp-server/McpServer.ts`, `server/mcp-server/tool.ts`):**
  - `tools/list` and `tools/call` both enforce `Access.can(principal, tool.access) && scopes.has(scopeForMode(tool.mode))`.
  - Calling a known tool that the principal's live role permits without the needed OAuth scope returns an RFC 6750 `403 insufficient_scope` challenge for step-up authorization.
  - When a user is demoted or banned, their next MCP call is rejected immediately (`403`), even before their JWT expires.

### 2. OAuth 2.1 + Consent + Durable Revocation (`server/auth/Auth.ts`, `server/auth/oauth-mcp.ts`, `server/auth/oauth-types.ts`, `server/oauth/routes.ts`)

- Powered by Better Auth (`jwt`, `@better-auth/mcp`, `@better-auth/cimd`) with:
  - PKCE required (`clientRegistrationRequirePKCE: true`)
  - RFC 7591 Dynamic Client Registration (`allowDynamicClientRegistration: true`, `clientRegistrationDefaultApplicationType: "infer"` for native loopback clients like Cursor & Claude Code)
  - Client ID Metadata Documents (`@better-auth/cimd` with `metadataProfile: "mcp-2026-07-28"` and resolve-once DNS pinning)
  - Short-lived resource-bound `at+jwt` access tokens (`15m`, `aud = <origin>/mcp`, `iss = <origin>/api/auth`, `grant_id = oauthConsent.id`) + rotating refresh tokens (`30d`, `30s` reuse overlap window)
  - DPoP proofs verified against the validated external HTTPS URL (`origin + /mcp`) behind TLS-terminating proxies, with strict `Host` and `Origin` header validation before authentication
  - Discovery endpoints mounted at `/.well-known/oauth-protected-resource`, `/.well-known/oauth-protected-resource/mcp`, `/.well-known/oauth-authorization-server`, `/.well-known/oauth-authorization-server/api/auth`, and `/.well-known/openid-configuration`
  - Unused Better Auth OAuth CRUD/mutation endpoints (`/oauth2/create-client`, `/oauth2/update-consent`, `/oauth2/delete-consent`, `/oauth2/continue`, `/oauth2/introspect`, `/token`, etc.) disabled via `DISABLED_OAUTH_PATHS`
  - Browser OAuth query forwarding handled by lightweight browser-only `oauthQueryClientPlugin` (`web/oauth.ts`), and `SignedIn` / OAuth DTO types isolated in `server/auth/oauth-types.ts` so server types never enter the browser typecheck graph
- **Consent screen (`/consent`, `web/ConsentPage.vue`):**
  - Verifies Better Auth's signed `oauth_query` via `GET /api/oauth/consent-info` (requiring a valid configured MCP `resource` indicator for MCP scopes).
  - Displays client name, redirect host, signed-in email, live role badge, and every requested scope (read, write with optional read-only toggle, `offline_access`, and identity scopes).
  - Both the UI and fail-closed `guardOAuthConsent` (`POST /api/auth/oauth2/consent`, using an authoritative DB session check) refuse unauthenticated requests (`401`), non-qualifying principals (`403`), missing/mismatched MCP resources (`400`), and `mcp:write` without `mcp:read` (`400`).
- **Instant durable revocation (`Settings → Account → Connected apps`, `web/settings/AccountPanel.vue`):**
  - Disconnecting an app deletes its `oauthConsent` row and marks all `oauthRefreshToken` and `oauthAccessToken` rows for `(userId, clientId)` as revoked.
  - Because every JWT is bound to `grant_id = oauthConsent.id` (checked on every `/mcp` request) and tokens without `offline_access` also bind to the browser session ID (`sid`), disconnecting, banning, or forcing sign-out (`revoke_user_access` / `/admin/revoke-user-sessions` / `/revoke-sessions`) invalidates existing JWTs immediately and prevents replay even after unbanning or reconnecting the same client.
  - Both `authorization_code` exchange and `refresh_token` rotation re-check active consent and non-banned status via `grantBindingExtension`.

### 3. Stateless MCP Server (`/mcp`, `server/mcp-server/`)

- Mounted outside `/api/*` so browser cookie CSRF never interferes with Bearer/DPoP clients, and OAuth tokens are never accepted on `/api/chat`, `/api/threads`, `/api/memory`, `/api/files`, or `/api/schedules`.
- Rate-limited per user via `RateLimits.take("mcp", userId)` (`120` requests/minute, `3,000` requests/hour).
- Built as one deep Effect service (`server/mcp-server/McpServer.ts` exposing `handle` and `canAccess`, wired in `server/runtime/layer.ts`) using `@modelcontextprotocol/server` (`createMcpHandler` + per-request `SdkMcpServer`), serving both modern `2026-07-28` and `2025`-era Streamable HTTP clients statelessly.
- Implements **Skills over MCP (SEP-2640, `io.modelcontextprotocol/skills`)** in `server/mcp-server/skills.ts` with a per-instance cache, serving the built-in `platform-admin` skill (`skill://platform-admin/SKILL.md`, `references/workflows.md`, `references/safety.md`) via `skills/list`, `skills/get`, and `resources/read` with SHA-256 digests, white-label branding, and dynamic scoping generated from each co-located `ToolsetDef`.
- Supports per-caller narrowing via `?read_only=true` and `?toolsets=reports,people,teams,config,skills`, runtime feature gating (`get_document_log` hidden when RAG is unconfigured; `revoke_user_access` narrowed to `sessions` only when Microsoft SSO is off), and dynamic `initialize.instructions` matching only enabled tools.
- Every `inputSchema` is a flat strict object (`additionalProperties: false` at root and nested objects, no root `anyOf`/`oneOf`) so unknown arguments fail before touching any backend.
- Tool outputs strip null/UI boilerplate (`server/mcp-server/payload.ts`), serialize compact JSON, and enforce a 32 KB response cap (`MAX_MCP_RESPONSE_BYTES`).
- All MCP write actions delegate through domain services (`AdminActions`, `Teams`) with zero raw SQL in `server/mcp-server/`, stamping `via: "mcp"` and `clientId` into `admin_events.after` via `AdminEvents.EventSourceRef`.
- Non-cookie user moderation (`setRoleByActor`, `banByActor`, `unbanByActor`, `signOutByActor`), atomic org-settings patching (`patchOrgSettings`), and audited Platform Skill mutations (`createSkill`, `updateSkill`, `setSkillEnabled`, `deleteSkill`) all live behind `AdminActions` (`server/admin/AdminActions.ts`, `moderation-ops.ts`, `org-settings-patch.ts`, `skill-ops.ts`) and transactional advisory-locked helpers (`server/auth/admin-users.ts`), preserving active-admin `LastAdmin`, no self-ban, session back-channel invalidation, OAuth revocation, and audit logging.
- **24 org-admin tools across 5 toolsets (10 read, 14 write; 23 when RAG is off):**
  - **`reports` (`mcp:read`):** `get_usage_overview`, `list_admin_activity`, `list_org_workspaces`, `get_document_log` _(RAG-gated)_
  - **`people` (`mcp:read` / `mcp:write`):** `list_people`, `get_person`, `list_credit_requests`, `invite_people` (batch up to 100, supports `resendExisting`), `remove_invite` (batch), `adjust_credits` (`daily_limit` / `extra_today` batch), `decide_credit_requests` (batch), `update_user` (role / unban), `ban_user`, `revoke_user_access` (`sessions` / `microsoft` when Microsoft SSO is enabled)
  - **`teams` (`mcp:read` / `mcp:write`):** `get_teams`, `save_team` (create / update / archive / restore), `set_team_members` (batch user IDs or emails), `remove_team_members` (batch user IDs or emails), `delete_team`
  - **`config` (`mcp:read` / `mcp:write`):** `get_org_settings` (settings, sign-in/email status, built-in chat tools, optional `models`), `update_org_settings` (atomic org settings + `chatTools` policies)
  - **`skills` (`mcp:read` / `mcp:write`):** `get_platform_skills`, `save_platform_skill` (create / update / toggle `enabled`), `delete_platform_skill`
- **Intentionally excluded from MCP:**
  - All chat/thread/message/memory/file/schedule actions
  - Private workspace details and private workspace invitations (anonymized totals and coarse error categories only)
  - Raw credential uploads (OpenRouter API key, SMTP password, Microsoft client secret / email sign-in lockout) and binary logo uploads

## Extending to Team Admins & Normal Users Later

1. Add new tool definitions in `server/mcp-server/` with `access: "teams:admin"` or `access: "user"` calling the existing domain services (`Teams`, `Workspaces`, etc.).
2. `REGISTERED_ACCESS_REQUIREMENTS` and `McpServer.canAccess` automatically pick up the new tiers — unlocking `/consent`, `guardOAuthConsent`, and `/mcp` discovery for those users with zero changes to OAuth or permission logic.
