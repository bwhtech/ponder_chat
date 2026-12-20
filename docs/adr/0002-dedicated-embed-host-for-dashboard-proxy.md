# 2. A dedicated embed host for the Dashboard proxy

Date: 2026-12-19. Status: accepted.

## Context

A Dashboard shows a page of a Frappe site in a frame on Ponder's page. Frappe's pages can't go in the frame directly:

- Frappe sends `X-Frame-Options: SAMEORIGIN`, so browsers refuse to frame it on another site.
- The frame must sign each request with the person's OAuth token (ADR 0001). A browser can't add an `Authorization` header to a frame's requests.
- The browser must never get the token, and the Frappe site must never get Ponder's cookies.

## Decision

Ponder serves Dashboards' frames from one host of their own, `PONDER_EMBED_HOST`, through a proxy to the Frappe site.

1. **One host, for Dashboards only.** `app.ts` sends each request for the embed host to `server/embed/app.ts` before any other route. So no Ponder route (`/api`, `/admin`, `/_internal`, the pages) answers on it, and Ponder's session cookie (on `PONDER_HOSTS`) never reaches it. The embed host must not be one of `PONDER_HOSTS`: if it is, Dashboards are off. Without `PONDER_EMBED_HOST`, Dashboards are off: their routes answer 404, and Ponder's pages may frame no address (`frame-src 'none'`). With it, Ponder's pages may frame only the embed host, and the Frappe sites of ADR 0003.
2. **A launch.** `POST /api/workspaces/:id/dashboards/:dashboardId/launch` checks the person and their token, and gives a URL on the embed host with a token that is good once, for 60 seconds. Only the token's SHA-256 is kept (`dashboard_embed_launches`). `GET /_ponder/launch` takes the token in one statement, checks everything again, sets the cookies, and answers with a small page that sends the frame on to the Dashboard's path (`location.replace`). A redirect would keep the Ponder page as the initiator, and the browser would then call the first request cross-site (rule 4).
3. **A session.** The `ponder_embed` cookie holds the person, the Workspace, the Dashboard, its Connector, the Frappe origin, the Ponder page's origin and the id of the Ponder session that launched it, sealed with `Secrets.seal`. It is HttpOnly, Secure, and lasts 8 hours. Each request is checked again: the Ponder session is still live, the account is active, the person can still ask in the Workspace, the Dashboard and its Connector are the same, and the person's token is good. If one check fails, the frame gets a 404, or a page that sends it back to Ponder.
   - **Bound to the Ponder session.** Ponder's sign-out runs on Ponder's own host, so it can't clear a cookie of the embed host. Without a tie between the two, `ponder_embed` would stay good for up to 8 hours after the person signs out, even from the address bar (`Sec-Fetch-Site: none`). So the launch keeps the id of the person's Better Auth session (`ponder_session_id` in `dashboard_embed_launches`), and the cookie holds it. Each request reads Better Auth's `sessions` table itself, never the session cache in memory (`server/auth/session-cache.ts`): the row must be there, belong to the person, and not have ended. Sign-out, an admin's "sign out everywhere" (revoke sessions) and a ban delete that row, so the frame ends at its next request. A launch from a session that has ended opens nothing.
4. **The proxy.** Each request goes to the same path on the Frappe site, through `NetGuard` (no private addresses in production, no redirects followed), with the person's token. These rules apply in both directions (`server/embed/proxy.ts`):
   - The browser's cookies, `Origin`, `Referer`, `Sec-Fetch-*` and the forwarding headers stay behind.
   - The site's `Set-Cookie`, `X-Frame-Options`, `Content-Security-Policy` and `WWW-Authenticate` stay behind.
   - Each answer gets `Content-Security-Policy: frame-ancestors <the Ponder page's origin>`.
   - A redirect on the site stays on the embed host. A redirect to another site is refused (403).
   - A 401 from the site gives a page that tells the Ponder page to sign in again (`ponder:dashboard-auth-required`).
   - A request that the browser says another site started (`Sec-Fetch-Site` other than `same-origin` or `none`) is refused (403) before it reaches the site. The session cookie can be `SameSite=None`, so the browser sends it with any site's request, such as a form that posts to the embed host. Without this rule, the proxy would sign that request with the person's token. A request without `Sec-Fetch-Site` comes from a client that is not a browser, or from a browser too old to send it. It is refused when its `Origin` is another site's. A request that may change something (any method but `GET` and `HEAD`) must also show the embed host's `Origin`, or else its `Referer`.
   - The hop-by-hop headers (`Upgrade`, `TE`, `Trailer`) and Cloudflare's own (`CF-IPCountry`, `CF-Ray`, `CDN-Loop`) stay behind too.
   - A page bigger than 5 MB, or a download (`Content-Disposition: attachment`), goes through as it came, without the route script. The proxy waits at most 30 seconds for a page it reads whole.
   - Request bodies up to 10 MB (`MAX_REQUEST_BODY_BYTES`) are buffered before forwarding so Node sends an exact `Content-Length` instead of `Transfer-Encoding: chunked`: WSGI/Frappe drops chunked `application/x-www-form-urlencoded` `POST` bodies. Larger uploads stream through.
5. **Messages to the Ponder page.** The frame tells the Ponder page which page it shows (`ponder:dashboard-route`, with the path), so a chat from the Dashboard knows it. Messages go only to the Ponder page's origin. A link to another site opens in a new tab.
6. **One origin for every Frappe site.** All Dashboards share the embed origin, whatever their Frappe site. A page of one site could leave something there that a page of another site later runs or reads: a Service Worker, which sees every later request of the origin, or values in `localStorage` and IndexedDB. Three rules limit what carries over:
   - The proxy sends `Cache-Control: no-store` on every response, including assets and redirects, and strips upstream CDN cache overrides. Two sites can serve different scripts at the same path. Each request must use the current session, even if a response from the previous site finishes after the switch.
   - A request to install a Service Worker (`Service-Worker: script`, or `Sec-Fetch-Dest: serviceworker`) is refused (403) on every address, before it reaches a site. The proxy also drops `Service-Worker` from requests and `Service-Worker-Allowed` from answers. Desk and Frappe's pages work without a worker.
   - A launch sends `Clear-Site-Data: "storage"` when the browser has no valid `ponder_embed` cookie, or when the cookie is for another person, another Ponder session, or another Frappe origin. The browser then clears the origin's `localStorage`, `sessionStorage`, IndexedDB and Service Worker registrations. `"storage"` leaves cookies alone, so the cookies of the same answer stay (the e2e suite checks this in Chromium). A launch of the same site keeps the storage, so a reload keeps Desk's own settings.
   - What is left: a popup that a Dashboard opens on the embed origin (`allow-popups`) can go on running after the pause of rule 7, and share the origin with the next site's frames. All the frames and popups are the same person's, from Frappe sites that their Workspace's editors chose. To isolate sites that are not trusted, the next step is a host for each Frappe site under a wildcard (`<site>.embed.<domain>`), with a wildcard certificate and DNS record. Each site then gets an origin of its own.
7. **One Dashboard at a time for each browser.** The embed host has one `ponder_embed` cookie, so the newest launch decides which Dashboard and which Frappe site the frames get. In another tab, an older frame then gets the newer Dashboard's site. The Ponder page (Slice 2) tells its other tabs on a `BroadcastChannel` when it launches a Dashboard. The other tabs then pause their frames, and launch again when the person comes back to them. All the frames belong to the same person, so this is a matter of correct pages, not of access.

## What the proof of concept found

Four things broke in the proof of concept against real Frappe sites. Each has a rule:

1. **SameSite.** Inside a cross-site frame, browsers drop `SameSite=Lax` cookies. Chromium counts `localhost` as a public suffix, so `localhost` and `embed.localhost` are two sites. The cookies are `SameSite=Lax` only when the embed host and the Ponder page are on the same registrable domain over https. They are `SameSite=None` in every other case, and `Secure` always (`embedSameSite` in `server/config.ts`). The check uses a short list of public suffixes, not the full Public Suffix List. When it can't tell, it uses `None`.
   - `SameSite=None` does **not** work in every browser. A `SameSite=None` cookie in a cross-site frame is a third-party cookie, and Safari, Brave and Firefox in its strict mode block those by default. The frame then never keeps its session. So in production, `PONDER_EMBED_HOST` **must** be on the same registrable domain as `PONDER_HOSTS` (for example `chat.example.org` and `embed.example.org`), which gives `SameSite=Lax`. Outside development, Ponder logs a warning at start-up when one of `PONDER_HOSTS` would get `SameSite=None`. `SameSite=None` is for development on `localhost` only.
2. **`user_id` and `system_user` cookies.** Frappe's pages read these two cookies in script. Without `user_id`, Desk shows "Session Expired", and Frappe Builder loops back to its sign-in page. The launch sets them from the site's own answer (`get_logged_user`, and `user_type` for `system_user`). They are not HttpOnly, and they say nothing secret. Ponder never sets `sid`: the proxy signs each request with the token instead.
3. **`X-Frappe-Site-Name`.** frappe-ui sends this header with the page's host name, which is the embed host. A multi-tenant Frappe then answers 404, because it has no site of that name. The proxy drops the header, and sets `Host` to the Frappe site's host.
4. **The route script.** The proxy adds a small script to HTML pages, so the frame can say which page it shows. It goes only into pages, never into `/api/` answers, because Frappe's HTML error bodies must stay as they are. Frappe's router calls `replaceState` many times for one page. So the script sends a path only when it changes.

## Consequences

- An operator who wants Dashboards needs a second host name, its certificate, and a Caddy block for it (the commented block at the end of `deploy/Caddyfile`), and sets `PONDER_EMBED_HOST`.
- Each proxied request reads the database a few times to check the session again, Better Auth's `sessions` row included. There is no cache yet, so a removal or a sign-out takes effect at the next request.
- Ponder's page frames the Dashboard with `sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals"`. It leaves out top navigation, so a Frappe page can't send the Ponder tab to another address.
- Caddy keeps no access log for the embed host (`deploy/Caddyfile`): each line would keep a Frappe path and its query.
- WebSocket upgrades are not proxied, so Frappe's realtime updates (socket.io) do not reach the frame. Pages still load and work.
- The proxy streams answers, except HTML pages up to 5 MB, which it reads whole to add the route script.

## Alternatives that were not taken

- **The frame on Ponder's own host, under a path.** Frappe's pages use absolute paths (`/app`, `/assets`, `/api`), so they would collide with Ponder's routes. Ponder's cookies would also reach the frame.
- **A host for each Frappe site, or for each Dashboard.** That needs a wildcard certificate and wildcard DNS for each install. One host covers it, with the rules of rule 6 and the pause of rule 7. It stays the way to isolate Frappe sites that are not trusted (rule 6).
- **Frappe's own frame settings.** They would need a change on each site, and still give no way to sign requests with the person's token.
