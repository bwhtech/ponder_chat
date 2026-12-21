import express, { type Express, type Request, type Response } from "express";

/**
 * A stand-in for a stock Frappe site, on the same origin as an OAuth MCP server
 * (server.ts), as Frappe serves its MCP endpoint and its pages from one site. Workspace
 * Dashboards (docs/adr/0001 and 0002) frame its pages through Ponder's embed host, and
 * workspace-dashboards*.spec.ts check what the frame and the site see.
 *
 * It answers as Frappe does where Ponder depends on it:
 * - GET /api/method/ping: 200 {"message":"pong"}, which tells Ponder it is a Frappe site.
 * - GET /api/method/frappe.auth.get_logged_user: the token's Frappe user, or 401
 *   {"exc_type":"AuthenticationError"}. A token with the scope "mcp" works for /mcp only, as
 *   on a site that sets additional_mcp_roles.
 * - GET /api/method/frappe.client.get_value: {"message":{"user_type":"System User"}}.
 * - POST /api/method/demo.query: the token's user and the site's host, or 404 when the
 *   request names another site in X-Frappe-Site-Name, as a multi-tenant Frappe answers.
 * - Pages (/insights/…, /desk/…): with Frappe's own X-Frame-Options and Guest cookies, which
 *   the proxy must drop. Their script checks the cookies as Desk does ("Session Expired"
 *   without user_id), calls demo.query with frappe-ui's X-Frappe-Site-Name, changes its route
 *   with pushState, and links to another site. Without a token, they redirect to /login.
 *
 * Nothing here loads from the network. GET /__frappe/requests lists what reached the site.
 */
export type FrappeGrant = { user: string; scope?: string };
export type FrappeRequest = { at: number; method: string; path: string; user: string | null; cookie: string | null; siteName: string | null; origin: string | null };

/** The Frappe user of a request's bearer token, or undefined: no token, an unknown or expired one, or one only for MCP. */
type Verify = (token: string) => FrappeGrant | undefined;

const GUEST_COOKIES = ["sid=Guest; Path=/; HttpOnly", "user_id=Guest; Path=/", "system_user=no; Path=/", "full_name=Guest; Path=/"];

export function addFrappe(app: Express, verify: Verify) {
	const requests: FrappeRequest[] = [];

	const grantOf = (req: Request) => {
		const match = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "");
		const grant = match ? verify(match[1]) : undefined;
		return grant && !(grant.scope ?? "").split(/\s+/).includes("mcp") ? grant : undefined;
	};

	app.use(["/api/method", "/insights", "/desk"], (req, _res, next) => {
		requests.push({
			at: Date.now(),
			method: req.method,
			path: req.originalUrl,
			user: grantOf(req)?.user ?? null,
			cookie: req.headers.cookie ?? null,
			siteName: header(req, "x-frappe-site-name"),
			origin: header(req, "origin"),
		});
		next();
	});

	const refused = (res: Response) => void res.status(401).json({ exc_type: "AuthenticationError" });

	// Both sites serve this path with a long cache lifetime, but different contents.
	app.get("/assets/site.txt", (req, res) => {
		res.set("Cache-Control", "public, max-age=31536000, immutable").type("text").send(req.headers.host);
	});

	app.get("/api/method/ping", (_req, res) => void res.json({ message: "pong" }));

	app.get("/api/method/frappe.auth.get_logged_user", (req, res) => {
		const grant = grantOf(req);
		if (!grant) return refused(res);
		res.json({ message: grant.user });
	});

	app.get("/api/method/frappe.client.get_value", (req, res) => {
		if (!grantOf(req)) return refused(res);
		res.json({ message: { user_type: "System User" } });
	});

	app.post("/api/method/demo.query", express.json(), (req, res) => {
		const grant = grantOf(req);
		if (!grant) return refused(res);
		const siteName = header(req, "x-frappe-site-name");
		if (siteName && siteName !== req.hostname) return void res.status(404).json({ exc_type: "IncorrectSitePath", message: `${siteName} does not exist` });
		const body: unknown = req.body;
		const path = typeof body === "object" && body !== null && "path" in body && typeof body.path === "string" ? body.path : null;
		res.json({ ok: true, user: grant.user, site: req.headers.host ?? "", path });
	});

	app.get("/login", (_req, res) => void res.type("html").send(`<!doctype html><html><head><title>Login</title></head><body><h1>Login to Frappe</h1></body></html>`));

	app.get(["/insights{/*rest}", "/desk{/*rest}"], (req, res) => {
		if (!grantOf(req)) return void res.redirect(302, `/login?redirect-to=${encodeURIComponent(req.originalUrl)}`);
		res.set("X-Frame-Options", "SAMEORIGIN");
		res.append("Set-Cookie", GUEST_COOKIES);
		res.type("html").send(page(req.path));
	});

	app.get("/__frappe/requests", (req, res) => {
		const since = Number(req.query.since ?? 0);
		const path = String(req.query.path ?? "");
		res.json(requests.filter((each) => each.at >= since && each.path.includes(path)));
	});
}

function header(req: Request, name: string) {
	const value = req.headers[name];
	return typeof value === "string" ? value : null;
}

/** A Frappe page: what its script found is in data-state attributes and text, for the tests to read through the frame. */
function page(path: string) {
	const title = path.split("/").filter(Boolean).join(" / ");
	return `<!doctype html>
<html>
<head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>body{font:14px system-ui,sans-serif;margin:24px;color:#171717;background:#fff}pre{background:#f3f3f3;padding:8px;white-space:pre-wrap}</style>
</head>
<body>
<h1 id="title">${escapeHtml(title)}</h1>
<p id="session" data-state="loading">Loading…</p>
<p>Route: <span id="route"></span></p>
<pre id="query" data-state="loading"></pre>
<button id="q4" type="button">Q4 in APAC</button>
<a id="external" href="https://example.invalid/external">Frappe docs</a>
<script>
(function () {
	var route = document.getElementById("route");
	var session = document.getElementById("session");
	var query = document.getElementById("query");
	function where() { route.textContent = location.pathname + location.search; }
	where();
	document.getElementById("q4").addEventListener("click", function () {
		history.pushState({}, "", "/insights/sales/q4?region=apac");
		where();
	});
	var user = /(?:^|;\\s*)user_id=([^;]*)/.exec(document.cookie);
	if (!user || decodeURIComponent(user[1]) === "Guest") {
		session.textContent = "Session Expired";
		session.dataset.state = "expired";
		return;
	}
	if (/(?:^|;\\s*)(sid|ponder_embed|better-auth\\.[\\w.]+)=/.test(document.cookie)) {
		session.textContent = "A session cookie is readable here";
		session.dataset.state = "leaked";
		return;
	}
	session.textContent = "Signed in as " + decodeURIComponent(user[1]);
	session.dataset.state = "ok";
	fetch("/api/method/demo.query", {
		method: "POST",
		headers: { "Content-Type": "application/json", "X-Frappe-Site-Name": location.hostname },
		body: JSON.stringify({ path: location.pathname + location.search }),
	})
		.then(function (response) {
			return response.json().then(function (body) {
				query.textContent = JSON.stringify(body);
				query.dataset.state = String(response.status);
			});
		})
		.catch(function (error) {
			query.textContent = String(error);
			query.dataset.state = "failed";
		});
})();
</script>
</body>
</html>`;
}

function escapeHtml(text: string) {
	return text.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char] ?? char);
}
