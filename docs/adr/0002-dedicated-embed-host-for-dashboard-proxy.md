# 2. A dedicated embed host for the Dashboard proxy

Date: 2026-12-19. Status: accepted.

## Context

A Dashboard shows a page of a Frappe site in a frame on Ponder's page. Frappe's pages can't go in the frame directly:

- Frappe sends `X-Frame-Options: SAMEORIGIN`, so browsers refuse to frame it on another site.
- The frame must sign each request with the person's OAuth token (ADR 0001). A browser can't add an `Authorization` header to a frame's requests.
- The browser must never get the token, and the Frappe site must never get Ponder's cookies.

## Decision

Ponder serves Dashboards' frames from one host of their own, `PONDER_EMBED_HOST`, through a proxy to the Frappe site.

1. **One host, for Dashboards only.** `app.ts` sends each request for the embed host to `server/embed/app.ts` before any other route. So no Ponder route (`/api`, `/admin`, `/_internal`, the pages) answers on it, and Ponder's session cookie (on `PONDER_HOSTS`) never reaches it. The embed host must not be one of `PONDER_HOSTS`: if it is, Dashboards are off. Without `PONDER_EMBED_HOST`, Dashboards are off: their routes answer 404, and Ponder's pages may frame no address (`frame-src 'none'`). With it, Ponder's pages may frame only the embed host.
2. **A launch.** `POST /api/workspaces/:id/dashboards/:dashboardId/launch` checks the person and their token, and gives a URL on the embed host with a token that is good once, for 60 seconds. Only the token's SHA-256 is kept (`dashboard_embed_launches`). `GET /_ponder/launch` takes the token in one statement, checks everything again, sets the cookies, and answers with a small page that sends the frame on to the Dashboard's path (`location.replace`). A redirect would keep the Ponder page as the initiator, and the browser would then call the first request cross-site (rule 4).
3. **A session.** The `ponder_embed` cookie holds the person, the Workspace, the Dashboard, its Connector, the Frappe origin and the Ponder page's origin, sealed with `Secrets.seal`. It is HttpOnly, Secure, and lasts 8 hours. Each request is checked again: the account is active, the person can still ask in the Workspace, the Dashboard and its Connector are the same, and the person's token is good. If one check fails, the frame gets a 404, or a page that sends it back to Ponder.
4. **The proxy.** Each request goes to the same path on the Frappe site, through `NetGuard` (no private addresses in production, no redirects followed), with the person's token. These rules apply in both directions (`server/embed/proxy.ts`):
   - The browser's cookies, `Origin`, `Referer`, `Sec-Fetch-*` and the forwarding headers stay behind.
   - The site's `Set-Cookie`, `X-Frame-Options`, `Content-Security-Policy` and `WWW-Authenticate` stay behind.
   - Each answer gets `Content-Security-Policy: frame-ancestors <the Ponder page's origin>`.
   - A redirect on the site stays on the embed host. A redirect to another site is refused (403).
   - A 401 from the site gives a page that tells the Ponder page to sign in again (`ponder:dashboard-auth-required`).
   - A request that the browser says another site started (`Sec-Fetch-Site` other than `same-origin` or `none`) is refused (403) before it reaches the site. The session cookie is `SameSite=None`, so the browser sends it with any site's request, such as a form that posts to the embed host. Without this rule, the proxy would sign that request with the person's token. A request without `Sec-Fetch-Site` comes from a client that is not a browser, or from a browser too old to send it, and goes through.
5. **Messages to the Ponder page.** The frame tells the Ponder page which page it shows (`ponder:dashboard-route`, with the path), so a chat from the Dashboard knows it. Messages go only to the Ponder page's origin. A link to another site opens in a new tab.
6. **One Dashboard at a time for each browser.** The embed host has one `ponder_embed` cookie, so the newest launch decides which Dashboard and which Frappe site the frames get. In another tab, an older frame then gets the newer Dashboard's site. The Ponder page (Slice 2) tells its other tabs on a `BroadcastChannel` when it launches a Dashboard. The other tabs then pause their frames, and launch again when the person comes back to them. All the frames belong to the same person, so this is a matter of correct pages, not of access.

## What the proof of concept found

Four things broke in the proof of concept against real Frappe sites. Each has a rule:

1. **SameSite.** Inside a cross-site frame, browsers drop `SameSite=Lax` cookies. Chromium counts `localhost` as a public suffix, so `localhost` and `embed.localhost` are two sites. The cookies are `SameSite=Lax` only when the embed host and the Ponder page are on the same registrable domain over https. They are `SameSite=None` in every other case, and `Secure` always (`embedSameSite` in `server/config.ts`). The check uses a short list of public suffixes, not the full Public Suffix List. When it can't tell, it uses `None`, which works in every case.
2. **`user_id` and `system_user` cookies.** Frappe's pages read these two cookies in script. Without `user_id`, Desk shows "Session Expired", and Frappe Builder loops back to its sign-in page. The launch sets them from the site's own answer (`get_logged_user`, and `user_type` for `system_user`). They are not HttpOnly, and they say nothing secret. Ponder never sets `sid`: the proxy signs each request with the token instead.
3. **`X-Frappe-Site-Name`.** frappe-ui sends this header with the page's host name, which is the embed host. A multi-tenant Frappe then answers 404, because it has no site of that name. The proxy drops the header, and sets `Host` to the Frappe site's host.
4. **The route script.** The proxy adds a small script to HTML pages, so the frame can say which page it shows. It goes only into pages, never into `/api/` answers, because Frappe's HTML error bodies must stay as they are. Frappe's router calls `replaceState` many times for one page. So the script sends a path only when it changes.

## Consequences

- An operator who wants Dashboards needs a second host name, its certificate, and a Caddy block for it (the commented block at the end of `deploy/Caddyfile`), and sets `PONDER_EMBED_HOST`.
- Each proxied request reads the database a few times to check the session again. There is no cache yet, so a removal takes effect at the next request.
- WebSocket upgrades are not proxied, so Frappe's realtime updates (socket.io) do not reach the frame. Pages still load and work.
- The proxy streams answers, except HTML pages, which it reads whole to add the route script.

## Alternatives that were not taken

- **The frame on Ponder's own host, under a path.** Frappe's pages use absolute paths (`/app`, `/assets`, `/api`), so they would collide with Ponder's routes. Ponder's cookies would also reach the frame.
- **A host for each Frappe site, or for each Dashboard.** That needs a wildcard certificate and wildcard DNS for each install. One host covers it, with the pause of rule 6.
- **Frappe's own frame settings.** They would need a change on each site, and still give no way to sign requests with the person's token.
