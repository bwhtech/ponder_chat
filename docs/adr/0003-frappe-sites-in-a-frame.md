# 3. Frappe sites in a frame, with the browser's own sign-in

Date: 2026-12-20. Status: accepted.

## Context

A Dashboard (ADR 0001 and 0002) shows a page of a Frappe site through Ponder's proxy, signed with the person's OAuth token. It needs an OAuth Connector to the site, and each person signs in to it once.

Some organisations run Ponder and their Frappe sites under one parent domain, such as `ponder.example.org` and `erp.example.org`. There the browser already sends the site's session cookie to a frame, so the site can open in Ponder with no proxy, no token and no second sign-in. This also works for Frappe versions that the Connector's OAuth sign-in does not support.

## Decision

1. An operator lists the sites in `PONDER_FRAPPE_SITES`, a JSON list of `{ "name", "url", "hideTop"? }`, one entry for each host. Each is a row in the sidebar for everyone who is signed in. Without the setting, nothing changes.
2. The frame opens `url` itself. Ponder sends the site nothing, keeps nothing of it, and sees nothing inside the frame.
3. Ponder's page policy (`frame-src` in `server/app.ts`) adds those sites' origins, and no other. This is the one exception to ADR 0002's rule that Ponder's pages frame only the embed host.
4. The frame's sandbox leaves out top navigation, so a site can't move the Ponder tab.
5. `hideTop` is the height in pixels of the site's own top bar, 56 for a standard Desk. The frame starts that much higher, so the bar is out of view.

## What a site needs

- **A parent domain shared with Ponder.** Frappe's session cookie is `SameSite=Lax`: a browser does not send it to a frame on an unrelated site, and the person sees "Not Permitted".
- **Leave to frame it.** Bench's nginx sends `X-Frame-Options: SAMEORIGIN`. Replace it with `Content-Security-Policy: frame-ancestors 'self' https://ponder.example.org`.

## Consequences

- A chat does not know which page the frame shows, and can't read it. For that, use a Dashboard.
- An HTML artifact runs script in its own frame, and could send that frame to a listed site with data in the address. List only sites that you trust.
- `hideTop` hides the bar's search, notifications and account menu, and the same strip of pages without the bar, such as sign-in.
