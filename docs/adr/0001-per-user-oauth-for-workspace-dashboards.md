# 1. Per-person OAuth for Workspace Dashboards

Date: 2026-12-19. Status: accepted.

## Context

A Dashboard shows a page of a Frappe site inside a Workspace. Frappe shows each person only the records that their roles allow. The Dashboard must show each person what Frappe shows them, not what one shared account sees.

A Workspace already has Connectors (PR #185). An editor adds a Connector to the Workspace (`shared_connectors`, with `workspace_id`). Each member signs in to it as themselves, and gets a connection of their own (`mcp_connections`, with `shared_connector_id` and `user_id`). Frappe's MCP server signs in with OAuth.

## Decision

1. A Dashboard has one Connector of its own Workspace: `workspace_dashboards.shared_connector_id`. That Connector must sign in with OAuth. A Connector of the organisation, or of another Workspace, is refused.
2. The frame's requests carry the person's own access token for that Connector, from their own `mcp_connections` row. Ponder keeps no other sign-in for the Frappe site: no password, no `sid` cookie, no account of its own.
3. Sign-in is the Connector's sign-in: `WorkspaceConnectors.authenticate`, then the OAuth callback. Both kinds of OAuth client work:
   - Dynamic client registration (DCR), when the site supports it.
   - A client that the site's admin registered first. The editor gives its ID and secret when they add the Connector. The secret is sealed (`Secrets.seal`) in `shared_connectors.credentials`.
4. Tokens are refreshed as for tool calls: `McpClients.targetFor`, which refreshes a token in its last minute, one refresh for each connection at a time (`ConnectorOAuth`). Many frame requests at once cause one refresh.
5. Before a launch, and when the frame opens, Ponder asks the site who the token is for (`frappe.auth.get_logged_user`). A launch that can't work says why: `not_connected`, `disabled`, `needs_sign_in`, `scope_restricted` or `error`.
6. While a Dashboard uses a Connector, the Connector can't be removed: the remove is refused with the number of Dashboards (`in-use-by-dashboards`), and the database key is `on delete restrict`.

## The Frappe `scope="mcp"` caveat

Frappe accepts a token with `scope="mcp"` only on its MCP endpoint. Its path-specific metadata at `/.well-known/oauth-protected-resource/api/v2/mcp` advertises that scope even when the site has no additional MCP roles. The token alone says nothing about the site's role settings.

When a Workspace Connector has a Dashboard, when an editor authenticates it while creating a Dashboard, or when a member re-authenticates an existing site-resource connection, Ponder checks Frappe's root OAuth metadata for `/api/v2/mcp`. If the site advertises a same-origin site resource and authorization server without an MCP-only scope, Ponder uses that resource for the new authorization, code exchange and refresh. Frappe decides what the member may authorize. Connectors with no Dashboards keep MCP discovery.

If Frappe refuses a member's MCP-only token and offers site sign-in, Ponder prompts the member to sign in again. Changing resources requires a fresh dynamic registration because Frappe fixes the client's scopes at registration. Ponder keeps any client supplied by the editor. If the restriction remains, the member can open the dashboard directly in Frappe.

![Dashboard prompting a member to sign in again for site pages and tools](../images/dashboard-site-sign-in.webp)

## Consequences

- Each person must sign in to the Connector once before they see its Dashboards. Until then, the Dashboard says "Connect <Connector> first".
- A person who turns the Connector off for themselves, or signs out of it, closes its Dashboards for themselves too.
- Removing a person from the Workspace, or banning their account, closes the frames that they have open at their next request.
- Ponder has one token for each person and Connector. The tools and the Dashboard use the same token, so they see the same records.

## Alternatives that were not taken

- **One service account for the site.** Everyone would see the records of one account. That leaks records past Frappe's own permissions.
- **Sign in to Frappe with a password, and keep its `sid` cookie.** Ponder would keep passwords or sessions of another system, and Frappe's own session rules (expiry, sign-out) would not apply.
- **A second OAuth client only for pages.** That works around `scope="mcp"`, but gives each person two sign-ins for one site. It stays possible later for sites that require separate sign-ins.
