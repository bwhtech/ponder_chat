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
- **Intersection rule (`server/mcp-server/tool.ts`, `server/mcp-server/handler.ts`):**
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
  - Because every JWT is bound to `grant_id = oauthConsent.id` (checked on every `/mcp` request) and tokens without `offline_access` also bind to the browser session ID (`sid`), disconnecting, banning, or forcing sign-out (`sign_out_user` / `/admin/revoke-user-sessions` / `/revoke-sessions`) invalidates existing JWTs immediately and prevents replay even after unbanning or reconnecting the same client.
  - Both `authorization_code` exchange and `refresh_token` rotation re-check active consent and non-banned status via `grantBindingExtension`.

### 3. Stateless MCP Server (`/mcp`, `server/mcp-server/`)

- Mounted outside `/api/*` so browser cookie CSRF never interferes with Bearer/DPoP clients, and OAuth tokens are never accepted on `/api/chat`, `/api/threads`, `/api/memory`, `/api/files`, or `/api/schedules`.
- Rate-limited per user via `RateLimits.take("mcp", userId)` (`120` requests/minute, `3,000` requests/hour).
- Uses `@modelcontextprotocol/server` (`createMcpHandler` + per-request `McpServer`), serving both modern `2026-07-28` and `2025`-era Streamable HTTP clients statelessly.
- All MCP write actions stamp `via: "mcp"` and `clientId` into `admin_events.after` via `AdminEvents.EventSourceRef`.
- Non-cookie user moderation runs through transactional advisory-locked helpers (`server/auth/admin-users.ts` + `server/admin/actor-moderation.ts`), preserving active-admin `LastAdmin`, no self-ban, session back-channel invalidation, OAuth revocation, and audit logging.
- **42 org-admin tools included (16 read, 26 write):**
  - **Reports (`mcp:read`):** `get_admin_summary`, `get_usage_overview`, `list_people`, `get_person`, `list_credit_requests`, `list_admin_activity`, `list_org_workspaces`, `get_org_workspace_document_log`
  - **People, invites, credits & moderation (`mcp:write`):** `invite_people` (batch up to 100), `resend_invite`, `remove_invite`, `set_daily_credits` (batch), `grant_extra_credits` (batch), `decide_credit_requests` (batch), `set_user_role`, `ban_user`, `unban_user`, `sign_out_user`, `unlink_user_microsoft`
  - **Teams (`mcp:read` / `mcp:write`):** `list_teams`, `get_team`, `create_team`, `update_team`, `set_team_members` (batch), `remove_team_members` (batch), `invite_to_team` (batch), `cancel_team_invite`, `archive_team`, `restore_team`, `delete_team`
  - **Settings, tools & skills (`mcp:read` / `mcp:write`):** `get_org_settings`, `get_sign_in_status`, `get_email_status`, `update_org_settings`, `list_tools`, `update_tool_policy`, `list_skills`, `get_skill`, `create_skill`, `update_skill`, `set_skill_enabled`, `delete_skill`
- **Intentionally excluded from MCP:**
  - All chat/thread/message/memory/file/schedule actions
  - Private workspace details and private workspace invitations (anonymized totals and coarse error categories only)
  - Raw credential uploads (OpenRouter API key, SMTP password, Microsoft client secret / email sign-in lockout) and binary logo uploads

## Extending to Team Admins & Normal Users Later

1. Add new tool definitions in `server/mcp-server/` with `access: "teams:admin"` or `access: "user"` calling the existing domain services (`Teams`, `Workspaces`, etc.).
2. `REGISTERED_ACCESS_REQUIREMENTS` and `canUseAnyMcpTool` automatically pick up the new tiers — unlocking `/consent`, `guardOAuthConsent`, and `/mcp` discovery for those users with zero changes to OAuth or permission logic.
