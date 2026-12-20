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

A Frappe site can give MCP tokens a scope of their own. When the site sets `additional_mcp_roles`, Frappe issues OAuth tokens with `scope="mcp"`, and accepts them only for its MCP endpoint. Such a token works for the Connector's tools, but Frappe refuses it for pages and `/api/` calls.

Ponder can't fix this for the site. When Frappe answers 401 or 403 to `get_logged_user` and the answer names the scope (`scope` or `mcp`), the launch says `scope_restricted`, and the message asks the person to ask the site's admin. Any other 401 or 403 is `needs_sign_in`. The match on the answer's text is a heuristic: it was not checked against every Frappe version.

## Consequences

- Each person must sign in to the Connector once before they see its Dashboards. Until then, the Dashboard says "Connect <Connector> first".
- A person who turns the Connector off for themselves, or signs out of it, closes its Dashboards for themselves too.
- Removing a person from the Workspace, or banning their account, closes the frames that they have open at their next request.
- Ponder has one token for each person and Connector. The tools and the Dashboard use the same token, so they see the same records.

## Alternatives that were not taken

- **One service account for the site.** Everyone would see the records of one account. That leaks records past Frappe's own permissions.
- **Sign in to Frappe with a password, and keep its `sid` cookie.** Ponder would keep passwords or sessions of another system, and Frappe's own session rules (expiry, sign-out) would not apply.
- **A second OAuth client only for pages.** That works around `scope="mcp"`, but gives each person two sign-ins for one site. It stays possible later, if many sites set `additional_mcp_roles`.
