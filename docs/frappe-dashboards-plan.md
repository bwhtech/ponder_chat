# Ponder Chat: Frappe dashboards (POC)

Goal: a person sees a Frappe site's workspace (its number cards, shortcuts and link cards) inside Ponder, with live numbers, under their own Frappe login. View only. Chatting about a dashboard comes later.

## How it works

1. An admin lists the sites in `PONDER_FRAPPE_SITES` (JSON: `[{ "name", "url", "clientId" }]`). Each site has an OAuth Client made by its own admin, with Ponder's `/oauth/frappe/callback` as a redirect URI.
2. A person opens Dashboards and connects a site: OAuth authorization code with PKCE (S256), in a popup, as connectors do. The tokens are sealed in `frappe_connections`, bound to the row.
3. Opening a dashboard, Ponder's server calls the site with the person's token, every time: nothing but the person's choice of site is saved, so the numbers are always the site's numbers now.
4. The server turns Frappe's answer into Ponder's own blocks (`shared/frappe-dashboards.ts`); the page draws them with Ponder's components. No desk JavaScript runs, and no HTML from the site is drawn.

## Decisions

| Topic | Choice | Why |
| --- | --- | --- |
| Transport | Frappe's REST API from Ponder's server, not MCP | Every site is Frappe, so one adapter serves all of them, with nothing to install on the sites. MCP gives data to the model; a view needs none. |
| Not an embed | No iframe, no shadow DOM | Shadow DOM isolates CSS, not scripts: desk JS would run with Ponder's cookies. An iframe of desk cannot carry a bearer token, and the session cookie is `SameSite=Lax`. |
| Sign-in | Per person OAuth, authorization code + PKCE; tokens refreshed a minute early, one refresh at a time per person and site (Frappe rotates the refresh token) | Frappe permissions follow the person. Frappe has no dynamic client registration (no RFC 8414 metadata), so each site's client ID is configured. Frappe never checks a client secret (`frappe/oauth.py` `authenticate_client`), so none is kept. |
| View only | The server calls a fixed list of read methods | A Frappe token can do anything its user can; Frappe has no read-only scope. The token never reaches the browser. |
| Methods | `frappe.desk.desktop.get_workspace_sidebar_items`, `frappe.desk.desktop.get_desktop_page`, `/api/resource/Number Card/<name>`, `frappe.desk.doctype.number_card.number_card.get_result` | What desk itself calls to draw a workspace. Each checks the person's permissions. |
| Number cards | Document Type cards with static filters are computed. Custom (a site method), Report cards and cards with dynamic filters (JavaScript expressions desk evaluates) link to desk instead | A Custom card runs any method the site names, which could write. Dynamic filters need desk's JavaScript. |
| Site text | Plain text only; header HTML is reduced to its text, links are built by Ponder on the site's origin, URL shortcuts must be http(s) | Labels and names come from the site and are untrusted. |
| Outbound | Through `NetGuard.fetch`: https and public addresses, or anything with `MCP_ALLOW_PRIVATE_NETWORKS=1` (local development) | The same guard as connectors. |

## Setting up a site

On the Frappe site, as its admin: a new OAuth Client with Grant Type "Authorization Code", Response Type "Code", Scopes `all openid`, and Ponder's callback in Redirect URIs (space separated, one per host Ponder answers on, such as `https://ponder.example.org/oauth/frappe/callback`). "Skip Authorization" saves people a consent page. Then add `{ "name", "url", "clientId" }` to `PONDER_FRAPPE_SITES` and restart Ponder.

## Not in the POC

- Dashboard charts, quick lists, custom HTML blocks, onboarding: shown as a link to desk.
- "Since yesterday" percentages on number cards.
- A Ponder-side cache. Each open costs two calls (the sidebar, the page) and two for each computed number card.
- An admin screen for sites; the list is in the environment.
- Revoking the token at the site when a person disconnects.
- The model seeing dashboards.
