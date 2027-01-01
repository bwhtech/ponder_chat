/**
 * Workspace Dashboards end to end (Dashboards.ts, routes.ts, server/embed/), on a real
 * Postgres (TEST_DATABASE_URL) in a schema of their own, against a fake Frappe site on
 * 127.0.0.1: its MCP server, its OAuth server (sign-in, refresh with rotating refresh
 * tokens), its whoami and ping methods, and a few pages.
 *
 * Covers the protected suites: migrations (keys, idempotency), authorization (roles, teams,
 * open workspaces, non-members, banned people, every request to the embed host checked
 * again, signing out of Ponder ends the frame), privacy (what reaches the Frappe site and what comes back, the audit log keeps no
 * path, the admin report names no private Dashboard), and concurrency (one refresh for many
 * requests at once, a launch token good once).
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { text as bodyText } from "node:stream/consumers";
import { gzipSync } from "node:zlib";
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Hono } from "hono";
import type { DashboardLaunchResult, WorkspaceDashboardView } from "../../../shared/dashboards.ts";
import type { SignedInEnv } from "../../auth.ts";
import { jsonBody, parseJson } from "../../test-json.ts";
import { base, USERS_TABLE, useTestSchema } from "../test-env.ts";
import type { WorkspaceDetail, WorkspaceSummary } from "../Workspaces.ts";

const tag = Math.random().toString(36).slice(2, 10);
const schema = `test_dashboards_${tag}`;
useTestSchema(schema);
process.env.MCP_ALLOW_PRIVATE_NETWORKS = "1";
process.env.PONDER_HOSTS = "chat.example.org,ponder.other.test";
process.env.PONDER_EMBED_HOST = "embed.example.org";

const { runPromise, dispose } = await import("../../runtime/runtime.ts");
const Threads = await import("../../threads/Threads.ts");
const AdminEvents = await import("../../admin/AdminEvents.ts");
const Runs = await import("../../telemetry/Runs.ts");
const Workspaces = await import("../Workspaces.ts");
const Invites = await import("../../people/Invites.ts");
const Teams = await import("../../teams/Teams.ts");
const ConnectorStore = await import("../../mcp/ConnectorStore.ts");
const WorkspaceConnectors = await import("../../mcp/WorkspaceConnectors.ts");
const AdminWorkspaces = await import("../admin.ts");
const Dashboards = await import("./Dashboards.ts");
const { workspacesApi } = await import("../routes.ts");
const { default: ponder } = await import("../../app.ts");

const EMBED = "https://embed.example.org";
const CHAT = "https://chat.example.org";

const who = { admin: `admin-${tag}`, ana: `ana-${tag}`, bob: `bob-${tag}`, cy: `cy-${tag}`, dan: `dan-${tag}`, eve: `eve-${tag}`, fay: `fay-${tag}` } as const;
type Who = keyof typeof who;
const emailOf = (person: Who) => `${person}-${tag}@example.invalid`;
const actor = (person: Who) => ({ id: who[person], email: emailOf(person), origin: CHAT });

/** What one fake Frappe site knows and saw. Each test signs in subjects of its own. */
type Site = {
	base: string;
	server: Server;
	tokens: Map<string, string>;
	refreshTokens: Map<string, string>;
	codes: Map<string, { challenge: string; redirectUri: string; subject: string }>;
	/** Subjects whose tokens last 30 seconds, so every use refreshes them (ConnectorOAuth refreshes a minute early). */
	shortLived: Set<string>;
	/** Subjects the site accepts only for MCP (Frappe's scope "mcp"). */
	restricted: Map<string, string>;
	/** Subjects the site takes for Guest. */
	guests: Set<string>;
	/** Subjects that are Website Users. */
	websiteUsers: Set<string>;
	/**
	 * Subjects whose tokens the OAuth server gives the scope "mcp", and which the site then
	 * refuses outside MCP with a bare 401, as stock Frappe does (no word of the scope in it).
	 */
	mcpScoped: Set<string>;
	/** System Users without the role to read User: `frappe.client.get_value` on User answers 403. */
	cannotReadUser: Set<string>;
	refreshes: string[];
	seen: { method: string; path: string; headers: IncomingMessage["headers"]; body: string }[];
	nextSubject: string;
};

const sha = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

function send(response: ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}) {
	response.writeHead(status, { ...(body !== undefined && { "content-type": "application/json" }), ...headers });
	response.end(body === undefined ? undefined : JSON.stringify(body));
}

function rpc(message: { id?: number | string; method: string; params?: Record<string, unknown> }) {
	const reply = (result: unknown) => ({ jsonrpc: "2.0", id: message.id, result });
	if (message.method === "initialize")
		return reply({ protocolVersion: (message.params?.protocolVersion as string) ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "frappe", version: "1" } });
	if (message.method === "tools/list")
		return reply({ tools: [{ name: "get_list", description: "Lists records.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } }] });
	return reply({});
}

/** A fake Frappe site. `frappe: false` makes /api/method/ping answer as another kind of server. */
async function fakeSite({ frappe = true, mcpOnly = false } = {}): Promise<Site> {
	const site = {
		tokens: new Map(),
		refreshTokens: new Map(),
		codes: new Map(),
		shortLived: new Set(),
		restricted: new Map(),
		guests: new Set(),
		websiteUsers: new Set(),
		mcpScoped: new Set(),
		cannotReadUser: new Set(),
		refreshes: [],
		seen: [],
		nextSubject: "nobody",
	} as unknown as Site;

	const mcpClients = new Set<string>();
	const siteClients = new Set<string>();
	const mcpTokens = new Set<string>();
	const issue = (subject: string, client: string) => {
		const access = `at-${subject}-${randomBytes(4).toString("hex")}`;
		const refresh = `rt-${subject}-${randomBytes(4).toString("hex")}`;
		if (mcpClients.has(client)) mcpTokens.add(access);
		site.tokens.set(access, subject);
		site.refreshTokens.set(refresh, subject);
		return {
			access_token: access,
			refresh_token: refresh,
			token_type: "Bearer",
			expires_in: site.shortLived.has(subject) ? 30 : 3600,
			...(site.mcpScoped.has(subject) && { scope: "openid mcp" }),
			...(mcpTokens.has(access) && { scope: "mcp" }),
		};
	};

	async function handle(request: IncomingMessage, response: ServerResponse) {
		const url = new URL(request.url!, site.base);
		const path = url.pathname;
		const body = request.method === "POST" || request.method === "PUT" ? await bodyText(request) : "";
		const token = (request.headers.authorization ?? "").replace(/^Bearer /, "");
		const subject = site.tokens.get(token);

		// Frappe always publishes MCP-only metadata at this path, even when its challenge points to the site root.
		if (path === "/.well-known/oauth-protected-resource/api/v2/mcp")
			return send(response, 200, { resource: `${site.base}/api/v2/mcp`, authorization_servers: [`${site.base}/as`], scopes_supported: ["mcp"] });
		if (path === "/.well-known/oauth-protected-resource") return send(response, 200, { resource: site.base, authorization_servers: [`${site.base}/as`] });
		if (path === "/.well-known/oauth-protected-resource/mcp") return send(response, 200, { resource: `${site.base}/mcp`, authorization_servers: [`${site.base}/as`] });
		if (path === "/.well-known/oauth-authorization-server/as")
			return send(response, 200, {
				issuer: `${site.base}/as`,
				authorization_endpoint: `${site.base}/as/authorize`,
				token_endpoint: `${site.base}/as/token`,
				registration_endpoint: `${site.base}/as/register`,
				response_types_supported: ["code"],
				grant_types_supported: ["authorization_code", "refresh_token"],
				code_challenge_methods_supported: ["S256"],
				token_endpoint_auth_methods_supported: ["none"],
			});
		if (path === "/as/register") {
			const client = parseJson<Record<string, unknown>>(body);
			const id = `dyn-${randomBytes(4).toString("hex")}`;
			if (client.scope === "mcp") mcpClients.add(id);
			return send(response, 201, { ...client, client_id: id });
		}
		if (path === "/as/authorize") {
			const q = url.searchParams;
			const client = q.get("client_id")!;
			if (q.get("scope") === "mcp") mcpClients.add(client);
			if (q.get("resource") === site.base) siteClients.add(client);
			const code = `code-${randomBytes(8).toString("hex")}`;
			site.codes.set(code, { challenge: q.get("code_challenge")!, redirectUri: q.get("redirect_uri")!, subject: site.nextSubject });
			const back = new URL(q.get("redirect_uri")!);
			back.search = new URLSearchParams({ code, state: q.get("state")!, iss: `${site.base}/as` }).toString();
			return send(response, 302, undefined, { location: back.toString() });
		}
		if (path === "/as/token") {
			const form = new URLSearchParams(body);
			const client = form.get("client_id")!;
			if (siteClients.has(client) && form.get("resource") !== site.base) return send(response, 400, { error: "invalid_target" });
			if (form.get("grant_type") === "refresh_token") {
				// Slow, so that requests at once overlap the refresh. A refresh token is good once (rotation).
				await new Promise((resolve) => setTimeout(resolve, 300));
				const owner = site.refreshTokens.get(form.get("refresh_token") ?? "");
				if (!owner) return send(response, 400, { error: "invalid_grant" });
				site.refreshTokens.delete(form.get("refresh_token")!);
				site.refreshes.push(owner);
				return send(response, 200, issue(owner, client));
			}
			const code = site.codes.get(form.get("code") ?? "");
			site.codes.delete(form.get("code") ?? "");
			if (!code || sha(form.get("code_verifier") ?? "") !== code.challenge || code.redirectUri !== form.get("redirect_uri")) return send(response, 400, { error: "invalid_grant" });
			return send(response, 200, issue(code.subject, client));
		}
		if (path === "/open") {
			if (request.method !== "POST") return send(response, 405);
			const message = parseJson<Parameters<typeof rpc>[0]>(body);
			return message.id === undefined ? send(response, 202) : send(response, 200, rpc(message));
		}
		if (path === "/api/v2/mcp" && !subject) {
			const resource = `${site.base}/.well-known/oauth-protected-resource`;
			const challenge = mcpOnly ? `Bearer resource_metadata="${resource}/api/v2/mcp", scope="mcp"` : `Bearer resource_metadata="${resource}"`;
			return send(response, 401, { error: "unauthorized" }, { "www-authenticate": challenge });
		}
		if (path === "/mcp" || path === "/api/v2/mcp") {
			if (!subject)
				return send(response, 401, { error: "unauthorized" }, { "www-authenticate": `Bearer resource_metadata="${site.base}/.well-known/oauth-protected-resource/mcp"` });
			if (request.method !== "POST") return send(response, 405);
			const message = parseJson<Parameters<typeof rpc>[0]>(body);
			return message.id === undefined ? send(response, 202) : send(response, 200, rpc(message));
		}

		if (path === "/api/method/ping") return frappe ? send(response, 200, { message: "pong" }) : send(response, 404, { detail: "Not Found" });
		site.seen.push({ method: request.method ?? "GET", path: `${path}${url.search}`, headers: request.headers, body });
		if (!subject) return send(response, 401, { exc_type: "AuthenticationError" });
		if (path === "/api/method/frappe.auth.get_logged_user") {
			if (site.restricted.has(subject)) return send(response, 403, { exc_type: "PermissionError", exception: site.restricted.get(subject) });
			if (mcpTokens.has(token) || site.mcpScoped.has(subject)) return send(response, 401, { exc_type: "AuthenticationError" });
			return send(response, 200, { message: site.guests.has(subject) ? "Guest" : `${subject}@site.test` });
		}
		if (path === "/api/method/frappe.client.get_value" && site.cannotReadUser.has(subject)) return send(response, 403, { exc_type: "PermissionError" });
		if (path === "/api/method/frappe.client.get_value") return send(response, 200, { message: { user_type: site.websiteUsers.has(subject) ? "Website User" : "System User" } });
		if (path === "/api/method/whoami") return send(response, 200, { message: subject, token: request.headers.authorization });
		if (path === "/api/method/echo") return send(response, 200, { method: request.method, body, contentType: request.headers["content-type"] ?? null });
		if (path === "/api/method/error-page") {
			response.writeHead(417, { "content-type": "text/html; charset=utf-8" });
			return response.end("<html><head></head><body>Frappe error</body></html>");
		}
		if (path === "/app/old") return send(response, 302, undefined, { location: `${site.base}/app/new?x=1` });
		if (path === "/app/away") return send(response, 302, undefined, { location: "https://evil.example/steal" });
		if (path === "/app/empty") return send(response, 204);
		if (path === "/app/sw-scope") {
			response.writeHead(200, { "content-type": "application/javascript", "service-worker-allowed": "/" });
			return response.end("self.addEventListener('fetch', () => {})");
		}
		if (path === "/app/big") {
			response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
			return response.end(BIG_PAGE);
		}
		if (path === "/app/report") {
			response.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-disposition": 'attachment; filename="report.html"' });
			return response.end("<html><head></head><body>Report</body></html>");
		}
		if (path === "/app/compressed") {
			const html = `<!doctype html><html><head><title>Gzip</title></head><body>Gzipped ${subject}</body></html>`;
			const gz = gzipSync(Buffer.from(html));
			response.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-encoding": "gzip", "content-length": String(gz.byteLength) });
			return response.end(gz);
		}
		if (path.startsWith("/app")) {
			response.writeHead(200, {
				"content-type": "text/html; charset=utf-8",
				"x-frame-options": "SAMEORIGIN",
				"content-security-policy": "frame-ancestors 'self'",
				"set-cookie": "sid=frappe-session; Path=/; HttpOnly",
				"x-page": "desk",
			});
			return response.end(`<!doctype html><html><head><title>Desk</title></head><body>Hello ${subject}</body></html>`);
		}
		if (path === "/assets/bundle.js") {
			const etag = '"bundle-v1"';
			if (request.headers["if-none-match"] === etag) {
				response.writeHead(304, { etag, "content-type": "application/javascript" });
				return response.end();
			}
			const gz = gzipSync(Buffer.from("console.log('bundled-desk')"));
			response.writeHead(200, {
				"content-type": "application/javascript",
				"content-encoding": "gzip",
				"content-length": String(gz.byteLength),
				etag,
			});
			return response.end(gz);
		}
		if (path === "/assets/app.js") {
			response.writeHead(200, { "content-type": "application/javascript" });
			return response.end("console.log('desk')");
		}
		return send(response, 404, { error: "not found" });
	}

	site.server = createServer((request, response) => void handle(request, response).catch((error) => send(response, 500, { error: String(error) })));
	await new Promise<void>((resolve) => site.server.listen(0, "127.0.0.1", resolve));
	site.base = `http://127.0.0.1:${(site.server.address() as AddressInfo).port}`;
	return site;
}

/** A page past the proxy's limit for adding the route script (MAX_ROUTE_SCRIPT_BYTES): it goes through as it came. */
const BIG_PAGE = `<!doctype html><html><head><title>Big</title></head><body>${"x".repeat(5 * 1024 * 1024 + 1024)}</body></html>`;

let site: Site;
let notFrappe: Site;
/** A second Frappe site, on an origin of its own. */
let otherSite: Site;

/** Each person's Ponder session, as Better Auth's `sessions` row has it: the launch keeps its id. */
const sessionIdOf = (userId: string) => `session-${userId}`;

const api = new Hono<SignedInEnv>()
	.use("*", async (c, next) => {
		const id = c.req.header("x-test-user")!;
		c.set("user", { id, email: `${id}@example.invalid`, name: id } as SignedInEnv["Variables"]["user"]);
		c.set("sessionId", c.req.header("x-test-session") ?? sessionIdOf(id));
		await next();
	})
	.route("/api/workspaces", workspacesApi);

async function call<Body = unknown>(
	person: Who,
	method: string,
	path: string,
	json?: unknown,
	host = "chat.example.org",
	sessionId?: string,
): Promise<{ status: number; body: Body; headers: Headers }> {
	const headers: Record<string, string> = { "x-test-user": who[person], host, ...(sessionId !== undefined && { "x-test-session": sessionId }) };
	if (json !== undefined) headers["Content-Type"] = "application/json";
	const response = await api.request(path, { method, headers, body: json === undefined ? undefined : JSON.stringify(json) });
	return { status: response.status, headers: response.headers, body: await jsonBody<Body>(response) };
}

const database = <A>(work: (sql: PgClient.PgClient) => Effect.Effect<A, unknown>) => runPromise(PgClient.PgClient.use(work).pipe(Effect.orDie));
const workspaces = <A, E>(work: (service: typeof Workspaces.Workspaces.Service) => Effect.Effect<A, E>) => runPromise(Workspaces.Workspaces.use(work));
const connectors = <A, E>(work: (service: typeof WorkspaceConnectors.WorkspaceConnectors.Service) => Effect.Effect<A, E>) =>
	runPromise(WorkspaceConnectors.WorkspaceConnectors.use(work));
const dashboards = <A, E>(work: (service: typeof Dashboards.Dashboards.Service) => Effect.Effect<A, E>) => runPromise(Dashboards.Dashboards.use(work));

/** Signs `person` in to the workspace Connector on the fake site, as `subject`. */
async function signIn(person: Who, workspaceId: string, connectorId: string, subject: string, on: Site = site, options?: { forDashboard?: boolean; viaHttp?: boolean }) {
	const started =
		options?.forDashboard || options?.viaHttp
			? (
					await call<{ authorizeUrl: string }>(
						person,
						"POST",
						`/api/workspaces/${workspaceId}/connectors/${connectorId}/authenticate`,
						options.forDashboard ? { forDashboard: true } : {},
					)
				).body
			: await connectors((s) => s.authenticate(who[person], CHAT, workspaceId, connectorId));
	assert.isTrue("authorizeUrl" in started);
	on.nextSubject = subject;
	const redirect = await fetch((started as { authorizeUrl: string }).authorizeUrl, { redirect: "manual" });
	const back = new URL(redirect.headers.get("location")!);
	await connectors((s) =>
		s.completeSignIn(who[person], { state: back.searchParams.get("state")!, code: back.searchParams.get("code")!, issuer: back.searchParams.get("iss") ?? undefined }),
	);
}

type Setup = { workspaceId: string; connectorId: string; dashboard: WorkspaceDashboardView };

/**
 * A private workspace of Ana's, with Bob who can ask and Cy who can edit, an OAuth Connector
 * on the fake site, Ana signed in as `<prefix>-ana`, and one Dashboard on /app/home.
 */
async function setup(prefix: string, { path = "/app/home", signInAna = true } = {}): Promise<Setup> {
	const workspace = await workspaces((s) =>
		Effect.gen(function* () {
			const made = yield* s.create(actor("ana"), { name: `${prefix} workspace`, description: "", instructions: "", icon: null });
			yield* s.setMember(actor("ana"), made.id, who.bob, "ask");
			yield* s.setMember(actor("ana"), made.id, who.cy, "edit");
			return made;
		}),
	);
	const connector = await connectors((s) => s.add(actor("ana"), workspace.id, { name: "ERP", url: `${site.base}/mcp`, transport: "http", auth: "oauth" }));
	if (signInAna) await signIn("ana", workspace.id, connector.id, `${prefix}-ana`);
	const dashboard = await dashboards((s) =>
		s.create(actor("ana"), workspace.id, { title: `${prefix} sales`, description: "Unpaid invoices", sharedConnectorId: connector.id, path }),
	);
	return { workspaceId: workspace.id, connectorId: connector.id, dashboard };
}

const launchPath = (workspaceId: string, dashboardId: string) => `/api/workspaces/${workspaceId}/dashboards/${dashboardId}/launch`;

/** POST .../launch as `person`, through the route, from their own Ponder session or the one given. */
async function launch(person: Who, workspaceId: string, dashboardId: string, host = "chat.example.org", sessionId?: string) {
	return call<DashboardLaunchResult>(person, "POST", launchPath(workspaceId, dashboardId), {}, host, sessionId);
}

/** Opens the launch URL on the embed host (through the whole app), and gives the cookies it set as one Cookie header. `prior`: the Cookie header the browser had. */
async function open(launchUrl: string, prior?: string) {
	const response = await ponder.request(launchUrl, prior === undefined ? undefined : { headers: { cookie: prior } });
	const setCookies = response.headers.getSetCookie();
	const cookie = setCookies.map((each) => each.split(";")[0]).join("; ");
	return { response, setCookies, cookie };
}

/** A launched and opened Dashboard for `person`: the embed host's cookies. */
async function session(person: Who, workspaceId: string, dashboardId: string, host = "chat.example.org") {
	const launched = await launch(person, workspaceId, dashboardId, host);
	assert.strictEqual(launched.status, 200, JSON.stringify(launched.body));
	assert.isTrue(launched.body.ok, JSON.stringify(launched.body));
	const opened = await open((launched.body as { launchUrl: string }).launchUrl);
	assert.strictEqual(opened.response.status, 200);
	return opened.cookie;
}

const embed = (path: string, cookie: string, init: Omit<RequestInit, "headers"> & { headers?: Record<string, string> } = {}) =>
	ponder.request(`${EMBED}${path}`, { ...init, headers: { cookie, ...init.headers } });

describe.skipIf(!base)("workspace Dashboards", () => {
	beforeAll(async () => {
		site = await fakeSite();
		notFrappe = await fakeSite({ frappe: false });
		otherSite = await fakeSite({ mcpOnly: true });
		await database((sql) =>
			Effect.gen(function* () {
				yield* sql.unsafe(`create schema if not exists ${schema}`);
				yield* sql.unsafe(USERS_TABLE);
				// Better Auth's sessions, with only the columns Ponder reads.
				yield* sql.unsafe(`create table sessions (id text primary key, token text not null unique, "userId" text not null, "expiresAt" timestamptz not null)`);
				for (const person of Object.keys(who) as Who[]) {
					yield* sql`insert into users (id, name, email, role) values (${who[person]}, ${person}, ${emailOf(person)}, ${person === "admin" ? "admin" : "user"})`;
					yield* sql`insert into sessions (id, token, "userId", "expiresAt") values (${sessionIdOf(who[person])}, ${`token-${who[person]}`}, ${who[person]}, now() + interval '1 day')`;
				}
			}),
		);
		await runPromise(
			Effect.gen(function* () {
				yield* Threads.Threads.use((threads) => threads.migrate);
				yield* AdminEvents.AdminEvents.use((events) => events.migrate);
				yield* Runs.Runs.use((runs) => runs.migrate);
				yield* Workspaces.Workspaces.use((service) => service.migrate);
				yield* Invites.Invites.use((invites) => invites.migrate);
				yield* Teams.Teams.use((teams) => teams.migrate);
				yield* ConnectorStore.ConnectorStore.use((store) => store.migrate);
			}),
		);
	});

	afterAll(async () => {
		if (base) await database((sql) => sql.unsafe(`drop schema if exists ${schema} cascade`));
		await dispose();
		await Promise.all([site, notFrappe, otherSite].map((each) => new Promise<void>((resolve) => each.server.close(() => resolve()))));
	});

	describe("migrations", () => {
		const keys = () =>
			database(
				(sql) => sql<{ conname: string; confdeltype: string }>`
					select conname, confdeltype from pg_constraint
					where conname in ('workspace_dashboards_shared_connector_id_fkey', 'dashboard_embed_launches_shared_connector_id_fkey')
						and connamespace = ${schema}::regnamespace
					order by conname`,
			);

		it("keys both tables to the Connector: a Dashboard holds it, a launch goes with it", async () => {
			assert.deepStrictEqual(await keys(), [
				{ conname: "dashboard_embed_launches_shared_connector_id_fkey", confdeltype: "c" },
				{ conname: "workspace_dashboards_shared_connector_id_fkey", confdeltype: "r" },
			]);
		});

		it("runs again without change, and puts the keys back from either migration", async () => {
			await database((sql) =>
				Effect.gen(function* () {
					yield* sql`alter table workspace_dashboards drop constraint workspace_dashboards_shared_connector_id_fkey`;
					yield* sql`alter table dashboard_embed_launches drop constraint dashboard_embed_launches_shared_connector_id_fkey`;
				}),
			);
			await runPromise(Workspaces.Workspaces.use((service) => service.migrate));
			assert.strictEqual((await keys()).length, 2);
			await database((sql) => sql`alter table workspace_dashboards drop constraint workspace_dashboards_shared_connector_id_fkey`);
			await runPromise(ConnectorStore.ConnectorStore.use((store) => store.migrate));
			await runPromise(Workspaces.Workspaces.use((service) => service.migrate));
			assert.deepStrictEqual(
				(await keys()).map((key) => key.confdeltype),
				["c", "r"],
			);
		});
	});

	describe("who can do what", () => {
		it("lets everyone who can ask see and launch, editors change, and nobody else know it is there", async () => {
			const { workspaceId, connectorId, dashboard } = await setup("roles");
			const one = `/api/workspaces/${workspaceId}/dashboards/${dashboard.id}`;

			// Bob can ask: he reads it, by id or slug, and launches it; he can't add, change or remove one.
			assert.strictEqual((await call("bob", "GET", one)).status, 200);
			assert.strictEqual(
				(await call<{ dashboard: WorkspaceDashboardView }>("bob", "GET", `/api/workspaces/${workspaceId}/dashboards/${dashboard.slug}`)).body.dashboard.id,
				dashboard.id,
			);
			assert.strictEqual((await call("bob", "POST", `/api/workspaces/${workspaceId}/dashboards`, { title: "Mine", sharedConnectorId: connectorId, path: "/app" })).status, 403);
			assert.strictEqual((await call("bob", "PATCH", one, { title: "Renamed" })).status, 403);
			assert.strictEqual((await call("bob", "DELETE", one)).status, 403);

			// Dan is no member, and the org admin has no role in a private workspace: both 404, to every route.
			for (const person of ["dan", "admin"] as const) {
				assert.strictEqual((await call(person, "GET", one)).status, 404);
				assert.strictEqual((await launch(person, workspaceId, dashboard.id)).status, 404);
				assert.strictEqual((await call(person, "PATCH", one, { title: "Mine" })).status, 404);
				assert.strictEqual((await call(person, "DELETE", one)).status, 404);
			}

			// Cy can edit: adds one, renames it, removes it. A slug is kept on a rename.
			const added = await call<{ dashboard: WorkspaceDashboardView }>("cy", "POST", `/api/workspaces/${workspaceId}/dashboards`, {
				title: "Stock levels",
				sharedConnectorId: connectorId,
				path: `${site.base}/app/stock?warehouse=Main#top`,
			});
			assert.strictEqual(added.status, 201, JSON.stringify(added.body));
			assert.strictEqual(added.body.dashboard.slug, "stock-levels");
			assert.strictEqual(added.body.dashboard.path, "/app/stock?warehouse=Main#top");
			assert.strictEqual(added.body.dashboard.status, "not_connected");
			const renamed = await call<{ dashboard: WorkspaceDashboardView }>("cy", "PATCH", `/api/workspaces/${workspaceId}/dashboards/${added.body.dashboard.id}`, { title: "Stock" });
			assert.strictEqual(renamed.body.dashboard.title, "Stock");
			assert.strictEqual(renamed.body.dashboard.slug, "stock-levels");
			assert.strictEqual((await call("cy", "DELETE", `/api/workspaces/${workspaceId}/dashboards/${added.body.dashboard.id}`)).status, 200);
			assert.strictEqual((await call("cy", "GET", `/api/workspaces/${workspaceId}/dashboards/${added.body.dashboard.id}`)).status, 404);
		});

		it("shows each person their own status for the Connector, in the workspace and its sidebar entry", async () => {
			const { workspaceId, dashboard } = await setup("status");
			const forAna = await call<{ workspace: WorkspaceDetail }>("ana", "GET", `/api/workspaces/${workspaceId}`);
			const forBob = await call<{ workspace: WorkspaceDetail }>("bob", "GET", `/api/workspaces/${workspaceId}`);
			const mine = forAna.body.workspace.dashboards.find((each) => each.id === dashboard.id)!;
			assert.strictEqual(mine.status, "connected");
			assert.strictEqual(mine.connectorName, "ERP");
			assert.strictEqual(mine.frappeOrigin, site.base);
			assert.isString(mine.connectorSlug);
			const bobs = forBob.body.workspace.dashboards.find((each) => each.id === dashboard.id)!;
			assert.strictEqual(bobs.status, "not_connected");
			assert.isNull(bobs.connectorSlug);

			const list = await call<{ workspaces: WorkspaceSummary[] }>("bob", "GET", "/api/workspaces");
			const entry = list.body.workspaces.find((each) => each.id === workspaceId)!;
			assert.deepStrictEqual(entry.dashboards, [
				{ id: dashboard.id, slug: dashboard.slug, title: dashboard.title, icon: null, sharedConnectorId: dashboard.sharedConnectorId, path: dashboard.path },
			]);
		});

		it("follows a team's grant, and stops when the team is archived", async () => {
			const { workspaceId, dashboard } = await setup("teams");
			const team = await runPromise(Teams.Teams.use((teams) => teams.create(actor("admin"), { name: `Sales ${tag}`, description: "", adminUserId: who.ana })));
			await runPromise(Teams.Teams.use((teams) => teams.setMember(actor("admin"), team.id, who.eve, "member")));
			const one = `/api/workspaces/${workspaceId}/dashboards/${dashboard.id}`;
			assert.strictEqual((await call("eve", "GET", one)).status, 404);
			await workspaces((s) => s.setTeam(actor("ana"), workspaceId, team.id, "ask"));
			assert.strictEqual((await call("eve", "GET", one)).status, 200);
			assert.strictEqual((await call("eve", "PATCH", one, { title: "Team's" })).status, 403);
			await runPromise(Teams.Teams.use((teams) => teams.archive(actor("admin"), team.id)));
			assert.strictEqual((await call("eve", "GET", one)).status, 404);
		});

		it("lets everyone in the organisation see the Dashboards of a workspace open to them, and only its editors change them", async () => {
			const workspace = await workspaces((s) =>
				Effect.gen(function* () {
					const made = yield* s.create(actor("admin"), { name: "Company hub", description: "", instructions: "", icon: null });
					yield* s.setOrgAccess(actor("admin"), made.id, "ask");
					return made;
				}),
			);
			const connector = await connectors((s) => s.add(actor("admin"), workspace.id, { name: "ERP", url: `${site.base}/mcp`, transport: "http", auth: "oauth" }));
			const dashboard = await dashboards((s) => s.create(actor("admin"), workspace.id, { title: "Hub", description: "", sharedConnectorId: connector.id, path: "/app" }));
			const one = `/api/workspaces/${workspace.id}/dashboards/${dashboard.id}`;
			assert.strictEqual((await call("dan", "GET", one)).status, 200);
			assert.strictEqual((await call("dan", "PATCH", one, { title: "Dan's" })).status, 403);
			// Dan has not signed in to its Connector: the launch says so, and opens nothing.
			const launched = await launch("dan", workspace.id, dashboard.id);
			assert.deepStrictEqual(launched.body, { ok: false, reason: "not_connected", message: Dashboards.blockedMessage("not_connected", "ERP") });
		});
	});

	describe("what an editor may save", () => {
		it("takes only an OAuth Connector of the workspace itself, and a path on its site that answers as Frappe", async () => {
			const { workspaceId, connectorId } = await setup("checks", { signInAna: false });
			const create = (input: Record<string, unknown>) =>
				call<{ error: string }>("ana", "POST", `/api/workspaces/${workspaceId}/dashboards`, { title: "Check", sharedConnectorId: connectorId, path: "/app", ...input });

			const open = await connectors((s) => s.add(actor("ana"), workspaceId, { name: "Open", url: `${site.base}/open`, transport: "http", auth: "none" }));
			const refused = await create({ sharedConnectorId: open.id });
			assert.strictEqual(refused.status, 400);
			assert.match(refused.body.error, /signs in with OAuth/);

			const other = await setup("checks-other", { signInAna: false });
			assert.match((await create({ sharedConnectorId: other.connectorId })).body.error, /Choose one of this workspace's connectors/);
			assert.match((await create({ sharedConnectorId: "nope" })).body.error, /Choose one of this workspace's connectors/);

			assert.match((await create({ path: "https://evil.example/app" })).body.error, /another site/);
			assert.match((await create({ path: "//evil.example/app" })).body.error, /starts with \//);
			assert.match((await create({ path: "javascript:alert(1)" })).body.error, /starts with \//);
			assert.strictEqual((await create({ path: `/${"a".repeat(1_500)}` })).status, 400);
			assert.strictEqual((await create({ title: "" })).status, 400);
			assert.strictEqual((await create({ icon: "not-an-icon" })).status, 400);

			const wrongSite = await connectors((s) => s.add(actor("ana"), workspaceId, { name: "Other", url: `${notFrappe.base}/mcp`, transport: "http", auth: "oauth" }));
			const notOne = await create({ sharedConnectorId: wrongSite.id });
			assert.strictEqual(notOne.status, 400);
			assert.match(notOne.body.error, /did not answer as a Frappe site/);

			// A change of path is checked as on create; a change of title alone is not.
			const made = await dashboards((s) => s.create(actor("ana"), workspaceId, { title: "Fine", description: "", sharedConnectorId: connectorId, path: "/app" }));
			const one = `/api/workspaces/${workspaceId}/dashboards/${made.id}`;
			assert.match((await call<{ error: string }>("ana", "PATCH", one, { path: "https://evil.example/" })).body.error, /another site/);
			assert.match((await call<{ error: string }>("ana", "PATCH", one, { sharedConnectorId: wrongSite.id })).body.error, /did not answer as a Frappe site/);
			assert.strictEqual((await call("ana", "PATCH", one, { title: "Still fine" })).status, 200);
		});

		it("gives each Dashboard a slug of its own in the workspace", async () => {
			const { workspaceId, connectorId, dashboard } = await setup("slugs");
			const again = await dashboards((s) => s.create(actor("ana"), workspaceId, { title: dashboard.title, description: "", sharedConnectorId: connectorId, path: "/app" }));
			assert.notStrictEqual(again.slug, dashboard.slug);
			const symbols = await dashboards((s) => s.create(actor("ana"), workspaceId, { title: "!!!", description: "", sharedConnectorId: connectorId, path: "/app" }));
			assert.strictEqual(symbols.slug, "dashboard");
		});
	});

	describe("launching", () => {
		it("uses Frappe's site resource once a Connector has a Dashboard, including replacing an older MCP-only client", async () => {
			const { workspaceId } = await setup("discovery");
			const connector = await connectors((s) => s.add(actor("ana"), workspaceId, { name: "Frappe", url: `${site.base}/api/v2/mcp`, transport: "http", auth: "oauth" }));
			await signIn("ana", workspaceId, connector.id, "discovery-member", site, { viaHttp: true });
			const dashboard = await dashboards((s) => s.create(actor("ana"), workspaceId, { title: "Desk", description: "", sharedConnectorId: connector.id, path: "/app" }));
			const first = await launch("ana", workspaceId, dashboard.id);
			assert.strictEqual(first.body.ok === false && first.body.reason, "needs_sign_in");
			await signIn("ana", workspaceId, connector.id, "discovery-member", site, { viaHttp: true });
			const cookie = await session("ana", workspaceId, dashboard.id);
			assert.include(await (await embed("/app", cookie)).text(), "Hello discovery-member");
			site.shortLived.add("new-member");
			await signIn("bob", workspaceId, connector.id, "new-member", site, { viaHttp: true });
			const bobCookie = await session("bob", workspaceId, dashboard.id);
			assert.include(await (await embed("/app", bobCookie)).text(), "Hello new-member");
		});

		it("grants the site resource before a Dashboard is saved only for editors, preserves it on reconnect, and does not loop if refused", async () => {
			const { workspaceId } = await setup("scoped-site");
			const connector = await connectors((s) => s.add(actor("ana"), workspaceId, { name: "Scoped", url: `${otherSite.base}/api/v2/mcp`, transport: "http", auth: "oauth" }));
			// Before a Dashboard exists, a non-editor cannot opt into the site resource; an editor preparing a Dashboard can.
			await signIn("bob", workspaceId, connector.id, "scoped-viewer", otherSite, { forDashboard: true });
			await signIn("ana", workspaceId, connector.id, "scoped-editor", otherSite, { forDashboard: true });
			const dashboard = await dashboards((s) => s.create(actor("ana"), workspaceId, { title: "Desk", description: "", sharedConnectorId: connector.id, path: "/app" }));
			const viewerLaunch = await launch("bob", workspaceId, dashboard.id);
			assert.strictEqual(viewerLaunch.body.ok === false && viewerLaunch.body.reason, "needs_sign_in");
			const editorCookie = await session("ana", workspaceId, dashboard.id);
			assert.include(await (await embed("/app", editorCookie)).text(), "Hello scoped-editor");

			// Re-authenticating from settings preserves an existing site-resource grant even if the Dashboard was removed temporarily.
			await dashboards((s) => s.remove(actor("ana"), workspaceId, dashboard.id));
			await signIn("ana", workspaceId, connector.id, "scoped-editor", otherSite, { viaHttp: true });
			const restored = await dashboards((s) => s.create(actor("ana"), workspaceId, { title: "Desk", description: "", sharedConnectorId: connector.id, path: "/app" }));
			const restoredCookie = await session("ana", workspaceId, restored.id);
			assert.include(await (await embed("/app", restoredCookie)).text(), "Hello scoped-editor");

			// A site can still refuse page access after a fresh consent. Don't loop.
			otherSite.restricted.set("scoped-editor", "Not permitted with scope mcp");
			const refused = await launch("ana", workspaceId, restored.id);
			assert.strictEqual(refused.body.ok === false && refused.body.reason, "scope_restricted");
			assert.notInclude(JSON.stringify(refused.body), "additional_mcp_roles");
		});

		it("checks the person with the Frappe site and gives a launch URL on the embed host, good once", async () => {
			const { workspaceId, dashboard } = await setup("launch");
			const launched = await launch("ana", workspaceId, dashboard.id);
			assert.strictEqual(launched.status, 200);
			assert.strictEqual(launched.headers.get("cache-control"), "no-store");
			assert.isTrue(launched.body.ok);
			const ok = launched.body as Extract<DashboardLaunchResult, { ok: true }>;
			assert.strictEqual(ok.embedOrigin, EMBED);
			assert.strictEqual(ok.frappeOrigin, site.base);
			assert.match(ok.launchUrl, /^https:\/\/embed\.example\.org\/_ponder\/launch\?token=[\w-]{40,}$/);
			// Only the token's hash is kept.
			const token = new URL(ok.launchUrl).searchParams.get("token")!;
			const kept = await database((sql) => sql<{ token_hash: string }>`select token_hash from dashboard_embed_launches where dashboard_id = ${dashboard.id}`);
			assert.deepStrictEqual(
				kept.map((row) => row.token_hash),
				[Dashboards.hashLaunchToken(token)],
			);

			// A page of the embed host's own sends the frame on, so its first request to the site is from the embed host (proxy.ts launchPage).
			const first = await open(ok.launchUrl);
			assert.strictEqual(first.response.status, 200);
			assert.isNull(first.response.headers.get("location"));
			assert.include(await first.response.text(), '<script>location.replace("/app/home")</script>');
			const replay = await open(ok.launchUrl);
			assert.strictEqual(replay.response.status, 401);
			assert.deepStrictEqual(replay.setCookies, []);
		});

		it("refuses a launch URL after its minute", async () => {
			const { workspaceId, dashboard } = await setup("expiry");
			const launched = (await launch("ana", workspaceId, dashboard.id)).body as Extract<DashboardLaunchResult, { ok: true }>;
			await database((sql) => sql`update dashboard_embed_launches set expires_at = now() - interval '1 second' where dashboard_id = ${dashboard.id}`);
			const late = await open(launched.launchUrl);
			assert.strictEqual(late.response.status, 401);
			assert.deepStrictEqual(late.setCookies, []);
		});

		it("says why it can't open: not connected, turned off, Guest, or a token only for MCP", async () => {
			const { workspaceId, connectorId, dashboard } = await setup("blocked");
			assert.deepStrictEqual((await launch("bob", workspaceId, dashboard.id)).body, {
				ok: false,
				reason: "not_connected",
				message: Dashboards.blockedMessage("not_connected", "ERP"),
			});

			await signIn("bob", workspaceId, connectorId, "blocked-bob");
			site.guests.add("blocked-bob");
			assert.deepStrictEqual((await launch("bob", workspaceId, dashboard.id)).body, {
				ok: false,
				reason: "needs_sign_in",
				message: Dashboards.blockedMessage("needs_sign_in", "ERP"),
			});
			site.guests.delete("blocked-bob");

			site.restricted.set("blocked-bob", "No permission for this scope. Contact the MCP administrator.");
			const unrelated = await launch("bob", workspaceId, dashboard.id);
			assert.strictEqual(unrelated.body.ok === false && unrelated.body.reason, "needs_sign_in");
			site.restricted.set("blocked-bob", "frappe.exceptions.PermissionError: Not permitted with scope mcp");
			const scoped = await launch("bob", workspaceId, dashboard.id);
			assert.strictEqual(scoped.body.ok === false && scoped.body.reason, "scope_restricted");
			assert.match((scoped.body as { message: string }).message, /scope "mcp"/);
			site.restricted.delete("blocked-bob");

			// A bare 401, as stock Frappe gives: the token's own scope "mcp" says why, not the answer.
			site.mcpScoped.add("blocked-cy");
			await signIn("cy", workspaceId, connectorId, "blocked-cy");
			const bare = await launch("cy", workspaceId, dashboard.id);
			assert.strictEqual(bare.body.ok === false && bare.body.reason, "scope_restricted", JSON.stringify(bare.body));
			// The same bare 401 for a token with no such scope: a sign-in the site no longer takes.
			site.tokens.forEach((subject, token) => subject === "blocked-bob" && site.tokens.delete(token));
			const refused = await launch("bob", workspaceId, dashboard.id);
			assert.strictEqual(refused.body.ok === false && refused.body.reason, "needs_sign_in", JSON.stringify(refused.body));

			await database((sql) => sql`update mcp_connections set enabled = false where user_id = ${who.bob} and shared_connector_id = ${connectorId}`);
			const off = await launch("bob", workspaceId, dashboard.id);
			assert.strictEqual(off.body.ok === false && off.body.reason, "disabled");
			const nothing = await database((sql) => sql<{ count: number }>`select count(*)::int as count from dashboard_embed_launches where user_id = ${who.bob}`);
			assert.strictEqual(nothing[0]?.count, 0);
		});
	});

	describe("the embed host", () => {
		it("sets its session and the two cookies Frappe's pages read, never sid, for the launching page only", async () => {
			const { workspaceId, dashboard } = await setup("cookies");
			const launched = (await launch("ana", workspaceId, dashboard.id)).body as Extract<DashboardLaunchResult, { ok: true }>;
			const { response, setCookies } = await open(launched.launchUrl);
			assert.strictEqual(response.headers.get("content-security-policy"), `frame-ancestors ${CHAT}`);
			assert.strictEqual(response.headers.get("cache-control"), "no-store");
			const byName = Object.fromEntries(setCookies.map((each) => [each.split("=")[0], each]));
			assert.deepStrictEqual(Object.keys(byName).sort(), ["ponder_embed", "system_user", "user_id"]);
			assert.match(byName.ponder_embed, /; Path=\/; Max-Age=28800; SameSite=Lax; Secure; HttpOnly$/);
			assert.notInclude(byName.ponder_embed, who.ana);
			assert.strictEqual(byName.user_id, "user_id=cookies-ana%40site.test; Path=/; Max-Age=28800; SameSite=Lax; Secure");
			assert.strictEqual(byName.system_user, "system_user=yes; Path=/; Max-Age=28800; SameSite=Lax; Secure");
		});

		it("takes a System User who can't read User for a System User, and only a Website User for one", async () => {
			const { workspaceId, connectorId, dashboard } = await setup("usertype");
			await signIn("bob", workspaceId, connectorId, "usertype-bob");
			site.cannotReadUser.add("usertype-bob");
			const desk = (await launch("bob", workspaceId, dashboard.id)).body as Extract<DashboardLaunchResult, { ok: true }>;
			const { setCookies } = await open(desk.launchUrl);
			assert.isTrue(
				setCookies.some((each) => each.startsWith("system_user=yes;")),
				setCookies.join("\n"),
			);

			site.cannotReadUser.delete("usertype-bob");
			site.websiteUsers.add("usertype-bob");
			const portal = (await launch("bob", workspaceId, dashboard.id)).body as Extract<DashboardLaunchResult, { ok: true }>;
			assert.isTrue((await open(portal.launchUrl)).setCookies.some((each) => each.startsWith("system_user=no;")));
		});

		it("sets SameSite=None for a Ponder host on another site, and lets only that page frame it", async () => {
			const { workspaceId, connectorId, dashboard } = await setup("samesite");
			await signIn("bob", workspaceId, connectorId, "samesite-bob");
			site.websiteUsers.add("samesite-bob");
			const launched = (await launch("bob", workspaceId, dashboard.id, "ponder.other.test")).body as Extract<DashboardLaunchResult, { ok: true }>;
			const { response, setCookies, cookie } = await open(launched.launchUrl);
			assert.strictEqual(response.headers.get("content-security-policy"), "frame-ancestors https://ponder.other.test");
			for (const each of setCookies) assert.include(each, "; SameSite=None; Secure");
			assert.isTrue(setCookies.some((each) => each.startsWith("system_user=no;")));
			const page = await embed("/app/home", cookie);
			assert.strictEqual(page.headers.get("content-security-policy"), "frame-ancestors https://ponder.other.test");
			assert.include(await page.text(), '"https://ponder.other.test"');
		});

		it("answers only for Dashboards: no session is a 401, and Ponder's own routes are not there", async () => {
			const me = await ponder.request(`${EMBED}/api/me`);
			assert.strictEqual(me.status, 401);
			assert.strictEqual(await me.text(), "Open this Dashboard again from Ponder.");
			const page = await ponder.request(`${EMBED}/app/home`, { headers: { "sec-fetch-dest": "iframe" } });
			assert.strictEqual(page.status, 401);
			assert.include(await page.text(), "ponder:dashboard-auth-required");
			assert.strictEqual((await ponder.request(`${EMBED}/_ponder/anything`)).status, 404);
			assert.strictEqual((await ponder.request(`${EMBED}/_ponder/launch`)).status, 401);
			// A forged cookie opens nothing.
			assert.strictEqual((await embed("/app/home", "ponder_embed=s1.forged.value")).status, 401);
			// Ponder's pages may frame the embed host, and no other address.
			const health = await ponder.request(`${CHAT}/health`);
			assert.include(health.headers.get("content-security-policy") ?? "", `frame-src ${EMBED}`);
		});

		it("sends the person's token and none of the browser's cookies or embed-host headers, and strips the site's cookies and frame rules", async () => {
			const { workspaceId, dashboard } = await setup("proxy");
			const cookie = await session("ana", workspaceId, dashboard.id);
			const page = await embed("/app/home?x=1", `${cookie}; sid=stolen`, {
				headers: {
					"sec-fetch-dest": "iframe",
					origin: EMBED,
					referer: `${EMBED}/app`,
					"x-frappe-site-name": "embed.example.org",
					"x-forwarded-for": "203.0.113.9",
					"x-frappe-csrf-token": "csrf-1",
				},
			});
			assert.strictEqual(page.status, 200);
			const seen = site.seen.filter((each) => each.path === "/app/home?x=1").at(-1)!;
			assert.match(String(seen.headers.authorization), /^Bearer at-proxy-ana-/);
			assert.strictEqual(seen.headers.host, new URL(site.base).host);
			for (const name of ["cookie", "origin", "referer", "x-frappe-site-name", "x-forwarded-for"]) assert.isUndefined(seen.headers[name], name);
			assert.strictEqual(seen.headers["x-frappe-csrf-token"], "csrf-1");

			assert.isNull(page.headers.get("x-frame-options"));
			assert.deepStrictEqual(page.headers.getSetCookie(), []);
			assert.strictEqual(page.headers.get("content-security-policy"), `frame-ancestors ${CHAT}`);
			assert.strictEqual(page.headers.get("x-page"), "desk");
			const html = await page.text();
			assert.include(html, "Hello proxy-ana");
			assert.match(html, /<script data-ponder-embed="1">.*"https:\/\/chat\.example\.org".*<\/script><\/head>/s);
		});

		it("adds the route script to pages only, and passes the rest through as it came", async () => {
			const { workspaceId, dashboard } = await setup("passthrough");
			const cookie = await session("ana", workspaceId, dashboard.id);
			const errorPage = await embed("/api/method/error-page", cookie);
			assert.strictEqual(errorPage.status, 417);
			assert.strictEqual(await errorPage.text(), "<html><head></head><body>Frappe error</body></html>");
			const script = await embed("/assets/app.js", cookie);
			assert.strictEqual(await script.text(), "console.log('desk')");
			const whoami = await embed("/api/method/whoami", cookie);
			assert.strictEqual(((await whoami.json()) as { message: string }).message, "passthrough-ana");
			const posted = await embed("/api/method/echo", cookie, { method: "POST", body: JSON.stringify({ a: 1 }), headers: { "content-type": "application/json", origin: EMBED } });
			assert.deepStrictEqual(await posted.json(), { method: "POST", body: '{"a":1}', contentType: "application/json" });
			// WSGI/Frappe drops chunked form-encoded POST bodies: the proxy must send an exact Content-Length instead.
			const formBody = "routes=%5B%7B%22route%22%3A%22List%2FUser%2FList%22%7D%5D";
			const form = await embed("/api/method/echo", cookie, {
				method: "POST",
				body: formBody,
				headers: { "content-type": "application/x-www-form-urlencoded", origin: EMBED },
			});
			assert.deepStrictEqual(await form.json(), { method: "POST", body: formBody, contentType: "application/x-www-form-urlencoded" });
			const seenForm = site.seen.filter((each) => each.path === "/api/method/echo").at(-1)!;
			assert.strictEqual(seenForm.headers["content-length"], String(Buffer.byteLength(formBody)));
			assert.isUndefined(seenForm.headers["transfer-encoding"]);
			const empty = await embed("/app/empty", cookie);
			assert.strictEqual(empty.status, 204);
			const head = await embed("/app/home", cookie, { method: "HEAD" });
			assert.strictEqual(head.status, 200);
			assert.strictEqual(await head.text(), "");
		});

		it("refuses a request that another site started, before it reaches the Frappe site", async () => {
			const { workspaceId, dashboard } = await setup("cross-site");
			const cookie = await session("ana", workspaceId, dashboard.id);
			const before = site.seen.length;
			for (const from of ["cross-site", "same-site"]) {
				const posted = await embed("/api/method/echo", cookie, { method: "POST", body: "{}", headers: { "sec-fetch-site": from, "content-type": "application/json" } });
				assert.strictEqual(posted.status, 403, from);
				const framed = await embed("/app/home", cookie, { headers: { "sec-fetch-site": from, "sec-fetch-dest": "iframe" } });
				assert.strictEqual(framed.status, 403, from);
			}
			// Without Sec-Fetch-Site: another site's Origin is refused, and so is a change that shows no Origin or Referer of the embed host.
			assert.strictEqual((await embed("/api/method/echo", cookie, { method: "POST", body: "{}", headers: { origin: "https://evil.example" } })).status, 403);
			assert.strictEqual((await embed("/api/method/whoami", cookie, { headers: { origin: "https://evil.example" } })).status, 403);
			assert.strictEqual((await embed("/api/method/echo", cookie, { method: "POST", body: "{}" })).status, 403);
			assert.strictEqual((await embed("/api/method/echo", cookie, { method: "POST", body: "{}", headers: { referer: "https://evil.example/x" } })).status, 403);
			assert.strictEqual(site.seen.length, before);
			assert.strictEqual((await embed("/api/method/echo", cookie, { method: "POST", body: "{}", headers: { referer: `${EMBED}/app/home` } })).status, 200);
			// The frame's own requests, and the person's own address bar, go through.
			assert.strictEqual((await embed("/api/method/whoami", cookie, { headers: { "sec-fetch-site": "same-origin" } })).status, 200);
			assert.strictEqual((await embed("/app/home", cookie, { headers: { "sec-fetch-site": "none", "sec-fetch-dest": "document" } })).status, 200);
		});

		it("keeps a redirect on the site inside the embed host, and refuses one to another site", async () => {
			const { workspaceId, dashboard } = await setup("redirects");
			const cookie = await session("ana", workspaceId, dashboard.id);
			const moved = await embed("/app/old", cookie);
			assert.strictEqual(moved.status, 302);
			assert.strictEqual(moved.headers.get("location"), `${EMBED}/app/new?x=1`);
			const away = await embed("/app/away", cookie);
			assert.strictEqual(away.status, 403);
			assert.isNull(away.headers.get("location"));
		});

		it("refreshes the person's token once for many requests at once", async () => {
			site.shortLived.add("refresh-ana");
			const { workspaceId, dashboard } = await setup("refresh", { signInAna: false });
			const connectorId = dashboard.sharedConnectorId;
			await signIn("ana", workspaceId, connectorId, "refresh-ana");
			const cookie = await session("ana", workspaceId, dashboard.id);
			const before = site.refreshes.length;
			const answers = await Promise.all(Array.from({ length: 6 }, async () => await embed("/api/method/whoami", cookie)));
			assert.deepStrictEqual(
				answers.map((each) => each.status),
				[200, 200, 200, 200, 200, 200],
			);
			const tokens = new Set(await Promise.all(answers.map(async (each) => ((await each.json()) as { token: string }).token)));
			// One refresh gave one token to all six; a second refresh with the same refresh token would have been refused.
			assert.strictEqual(tokens.size, 1);
			assert.strictEqual(site.refreshes.length - before, 1);
		});

		it("sends the frame back to Ponder when the site refuses the token", async () => {
			const { workspaceId, dashboard } = await setup("revoked");
			const cookie = await session("ana", workspaceId, dashboard.id);
			for (const [token, subject] of site.tokens) if (subject === "revoked-ana") site.tokens.delete(token);
			const page = await embed("/app/home", cookie, { headers: { "sec-fetch-dest": "iframe" } });
			assert.strictEqual(page.status, 401);
			const html = await page.text();
			assert.include(html, '{type:"ponder:dashboard-auth-required",reason:"needs_sign_in"},"https://chat.example.org"');
			const call = await embed("/api/method/whoami", cookie);
			assert.strictEqual(call.status, 401);
			assert.isNull(call.headers.get("www-authenticate"));
			assert.strictEqual(await call.text(), "");
		});

		it("checks the person on every request: a removed member, a removed Dashboard and a banned account open nothing", async () => {
			const { workspaceId, connectorId, dashboard } = await setup("recheck");
			await signIn("bob", workspaceId, connectorId, "recheck-bob");
			const bob = await session("bob", workspaceId, dashboard.id);
			await signIn("cy", workspaceId, connectorId, "recheck-cy");
			const cy = await session("cy", workspaceId, dashboard.id);
			const ana = await session("ana", workspaceId, dashboard.id);
			assert.strictEqual((await embed("/app/home", bob)).status, 200);

			await workspaces((s) => s.removeMember(actor("ana"), workspaceId, who.bob));
			assert.strictEqual((await embed("/app/home", bob)).status, 404);

			await database((sql) => sql`update users set banned = true where id = ${who.cy}`);
			assert.strictEqual((await embed("/app/home", cy)).status, 404);
			await database((sql) => sql`update users set banned = false where id = ${who.cy}`);

			// Turning the Connector off for oneself closes the frame too.
			await database((sql) => sql`update mcp_connections set enabled = false where user_id = ${who.ana} and shared_connector_id = ${connectorId}`);
			const off = await embed("/app/home", ana, { headers: { "sec-fetch-dest": "iframe" } });
			assert.strictEqual(off.status, 401);
			assert.include(await off.text(), 'reason:"disabled"');
			await database((sql) => sql`update mcp_connections set enabled = true where user_id = ${who.ana} and shared_connector_id = ${connectorId}`);

			await dashboards((s) => s.remove(actor("ana"), workspaceId, dashboard.id));
			assert.strictEqual((await embed("/app/home", ana)).status, 404);
		});
	});

	describe("the embed host's session and origin", () => {
		it("ends the frame when the person signs out of Ponder, even for a request from the address bar", async () => {
			const { workspaceId, dashboard } = await setup("signout");
			const laptop = `laptop-${tag}`;
			await database((sql) => sql`insert into sessions (id, token, "userId", "expiresAt") values (${laptop}, ${`token-${laptop}`}, ${who.ana}, now() + interval '1 day')`);
			const launched = (await launch("ana", workspaceId, dashboard.id, "chat.example.org", laptop)).body as Extract<DashboardLaunchResult, { ok: true }>;
			const { cookie } = await open(launched.launchUrl);
			const addressBar = { "sec-fetch-site": "none", "sec-fetch-dest": "document" };
			assert.strictEqual((await embed("/app/home", cookie, { headers: addressBar })).status, 200);

			// Sign-out deletes the session's row (Better Auth) and notifies embed authz invalidation immediately.
			await database((sql) => sql`delete from sessions where id = ${laptop}`);
			await dashboards((s) => s.invalidateAuthz({ kind: "session", sessionId: laptop }));
			const before = site.seen.length;
			const page = await embed("/app/home", cookie, { headers: addressBar });
			assert.strictEqual(page.status, 401);
			assert.include(await page.text(), 'reason:"needs_sign_in"');
			assert.strictEqual((await embed("/api/method/whoami", cookie, { headers: { "sec-fetch-site": "none" } })).status, 401);
			assert.strictEqual(site.seen.length, before);
			// Ana's other session goes on, and its own frames with it.
			assert.strictEqual((await embed("/app/home", await session("ana", workspaceId, dashboard.id), { headers: addressBar })).status, 200);
		});

		it("deduplicates identity lookup between launch and openLaunch, and still supports legacy null rows", async () => {
			const { workspaceId, dashboard } = await setup("dedup");
			const beforeIdentity = site.seen.filter((each) => each.path === "/api/method/frappe.auth.get_logged_user").length;
			const launched = (await launch("ana", workspaceId, dashboard.id)).body as Extract<DashboardLaunchResult, { ok: true }>;
			const afterLaunch = site.seen.filter((each) => each.path === "/api/method/frappe.auth.get_logged_user").length;
			assert.strictEqual(afterLaunch - beforeIdentity, 1);

			const opened = await open(launched.launchUrl);
			assert.strictEqual(opened.response.status, 200);
			assert.isTrue(opened.setCookies.some((each) => each.startsWith("user_id=dedup-ana%40site.test;")));
			assert.isTrue(opened.setCookies.some((each) => each.startsWith("system_user=yes;")));
			// openLaunch reused the persisted identity without calling Frappe again.
			assert.strictEqual(site.seen.filter((each) => each.path === "/api/method/frappe.auth.get_logged_user").length, afterLaunch);

			// Legacy launch row with null frappe_user/system_user falls back to identity().
			const legacyLaunched = (await launch("ana", workspaceId, dashboard.id)).body as Extract<DashboardLaunchResult, { ok: true }>;
			await database((sql) => sql`update dashboard_embed_launches set frappe_user = null, "system_user" = null where dashboard_id = ${dashboard.id}`);
			const beforeFallback = site.seen.filter((each) => each.path === "/api/method/frappe.auth.get_logged_user").length;
			const fallbackOpened = await open(legacyLaunched.launchUrl);
			assert.strictEqual(fallbackOpened.response.status, 200);
			assert.isTrue(fallbackOpened.setCookies.some((each) => each.startsWith("user_id=dedup-ana%40site.test;")));
			assert.strictEqual(site.seen.filter((each) => each.path === "/api/method/frappe.auth.get_logged_user").length - beforeFallback, 1);
		});

		it("invalidates warmed embed authz cache immediately on upstream 401, ban, dashboard update/delete, and workspace removal", async () => {
			const { workspaceId, connectorId, dashboard } = await setup("cache-evict");
			await signIn("bob", workspaceId, connectorId, "cache-evict-bob");
			const anaCookie = await session("ana", workspaceId, dashboard.id);
			const bobCookie = await session("bob", workspaceId, dashboard.id);

			// Warm both sessions in the in-process embed authz cache.
			assert.strictEqual((await embed("/api/method/whoami", anaCookie)).status, 200);
			assert.strictEqual((await embed("/api/method/whoami", bobCookie)).status, 200);

			// Ban Bob + Auth invalidation takes effect immediately on the warmed session.
			await database((sql) => sql`update users set banned = true where id = ${who.bob}`);
			await dashboards((s) => s.invalidateAuthz({ kind: "user", userId: who.bob }));
			assert.strictEqual((await embed("/api/method/whoami", bobCookie)).status, 404);
			await database((sql) => sql`update users set banned = false where id = ${who.bob}`);
			assert.strictEqual((await embed("/api/method/whoami", bobCookie)).status, 200);

			// Upstream 401 evicts Ana's cached token immediately so the next request re-checks Postgres.
			for (const [token, subject] of site.tokens) if (subject === "cache-evict-ana") site.tokens.delete(token);
			await database((sql) => sql`update mcp_connections set status = 'needs_sign_in' where user_id = ${who.ana} and shared_connector_id = ${connectorId}`);
			assert.strictEqual((await embed("/api/method/whoami", anaCookie)).status, 401);
			const hitsAfter401 = site.seen.length;
			// Next request fails locally at authorizeSession without hitting Frappe again.
			assert.strictEqual((await embed("/api/method/whoami", anaCookie)).status, 401);
			assert.strictEqual(site.seen.length, hitsAfter401);

			// Removing Bob from the workspace via Workspaces evicts his warmed session immediately.
			assert.strictEqual((await embed("/api/method/whoami", bobCookie)).status, 200);
			await workspaces((s) => s.removeMember(actor("ana"), workspaceId, who.bob));
			assert.strictEqual((await embed("/api/method/whoami", bobCookie)).status, 404);
		});

		it("passes compressed static assets through with conditional caching and decompresses gzipped HTML pages for route injection", async () => {
			const { workspaceId, dashboard } = await setup("compress");
			const cookie = await session("ana", workspaceId, dashboard.id);

			// Non-HTML static asset: forwards sanitized Accept-Encoding, preserves gzip bytes + Content-Length + ETag, uses private no-cache.
			const asset = await embed("/assets/bundle.js", cookie, { headers: { "accept-encoding": "gzip, zstd, br" } });
			assert.strictEqual(asset.status, 200);
			assert.strictEqual(asset.headers.get("content-encoding"), "gzip");
			assert.strictEqual(asset.headers.get("cache-control"), "private, no-cache");
			assert.strictEqual(asset.headers.get("etag"), '"bundle-v1"');
			const expectedGz = gzipSync(Buffer.from("console.log('bundled-desk')"));
			assert.strictEqual(asset.headers.get("content-length"), String(expectedGz.byteLength));
			assert.deepStrictEqual(Buffer.from(await asset.arrayBuffer()), expectedGz);
			const seenAsset = site.seen.filter((each) => each.path === "/assets/bundle.js").at(-1)!;
			assert.strictEqual(seenAsset.headers["accept-encoding"], "gzip, br");

			// Conditional revalidation returns 304 Not Modified.
			const revalidated = await embed("/assets/bundle.js", cookie, { headers: { "if-none-match": '"bundle-v1"' } });
			assert.strictEqual(revalidated.status, 304);
			assert.strictEqual(revalidated.headers.get("cache-control"), "private, no-cache");
			assert.strictEqual(revalidated.headers.get("etag"), '"bundle-v1"');

			// Gzipped HTML page: decompressed to inject the route script, strips content-encoding/content-length, keeps no-store.
			const htmlRes = await embed("/app/compressed", cookie, { headers: { "accept-encoding": "gzip" } });
			assert.strictEqual(htmlRes.status, 200);
			assert.isNull(htmlRes.headers.get("content-encoding"));
			assert.isNull(htmlRes.headers.get("content-length"));
			assert.strictEqual(htmlRes.headers.get("cache-control"), "no-store");
			const html = await htmlRes.text();
			assert.include(html, "Gzipped compress-ana");
			assert.include(html, 'data-ponder-embed="1"');

			// API responses stay no-store.
			const apiRes = await embed("/api/method/whoami", cookie);
			assert.strictEqual(apiRes.headers.get("cache-control"), "no-store");
		});

		it("opens nothing for a launch from a session that ended, or that is not the person's", async () => {
			const { workspaceId, dashboard } = await setup("deadsession");
			const ended = `ended-${tag}`;
			await database((sql) => sql`insert into sessions (id, token, "userId", "expiresAt") values (${ended}, ${`token-${ended}`}, ${who.ana}, now() - interval '1 second')`);
			const late = (await launch("ana", workspaceId, dashboard.id, "chat.example.org", ended)).body as Extract<DashboardLaunchResult, { ok: true }>;
			assert.strictEqual((await open(late.launchUrl)).response.status, 401);
			const borrowed = (await launch("ana", workspaceId, dashboard.id, "chat.example.org", sessionIdOf(who.bob))).body as Extract<DashboardLaunchResult, { ok: true }>;
			assert.strictEqual((await open(borrowed.launchUrl)).response.status, 401);
			const none = (await launch("ana", workspaceId, dashboard.id, "chat.example.org", "")).body as Extract<DashboardLaunchResult, { ok: true }>;
			assert.strictEqual((await open(none.launchUrl)).response.status, 401);
		});

		it("never lets a Service Worker onto the embed origin, and strips Service-Worker-Allowed", async () => {
			const { workspaceId, dashboard } = await setup("worker");
			const cookie = await session("ana", workspaceId, dashboard.id);
			const before = site.seen.length;
			const workers: Record<string, string>[] = [{ "service-worker": "script" }, { "Service-Worker": "SCRIPT" }, { "sec-fetch-dest": "serviceworker" }];
			for (const headers of workers) {
				const refused = await embed("/app/sw-scope", cookie, { headers: { "sec-fetch-site": "same-origin", ...headers } });
				assert.strictEqual(refused.status, 403, JSON.stringify(headers));
				assert.strictEqual((await ponder.request(`${EMBED}/_ponder/launch?token=x`, { headers })).status, 403);
			}
			assert.strictEqual(site.seen.length, before);
			const script = await embed("/app/sw-scope", cookie, { headers: { "sec-fetch-site": "same-origin", "sec-fetch-dest": "script" } });
			assert.strictEqual(script.status, 200);
			assert.isNull(script.headers.get("service-worker-allowed"));
		});

		it("clears the origin's storage on a new session or another site, and keeps it on the same site", async () => {
			const { workspaceId, connectorId, dashboard } = await setup("clear");
			const other = await connectors((s) => s.add(actor("ana"), workspaceId, { name: "Other ERP", url: `${otherSite.base}/mcp`, transport: "http", auth: "oauth" }));
			await signIn("ana", workspaceId, other.id, "clear-ana-other", otherSite);
			const elsewhere = await dashboards((s) => s.create(actor("ana"), workspaceId, { title: "clear other", description: "", sharedConnectorId: other.id, path: "/app/home" }));
			assert.notStrictEqual(connectorId, other.id);
			const launchUrl = async (dashboardId: string) => ((await launch("ana", workspaceId, dashboardId)).body as Extract<DashboardLaunchResult, { ok: true }>).launchUrl;

			const fresh = await open(await launchUrl(dashboard.id));
			assert.strictEqual(fresh.response.headers.get("clear-site-data"), '"cache", "storage"');
			const reload = await open(await launchUrl(dashboard.id), fresh.cookie);
			assert.strictEqual(reload.response.status, 200);
			assert.isNull(reload.response.headers.get("clear-site-data"));
			// A forged or ended cookie counts as none.
			assert.strictEqual((await open(await launchUrl(dashboard.id), "ponder_embed=s1.forged")).response.headers.get("clear-site-data"), '"cache", "storage"');
			const switched = await open(await launchUrl(elsewhere.id), reload.cookie);
			assert.strictEqual(switched.response.status, 200);
			assert.strictEqual(switched.response.headers.get("clear-site-data"), '"cache", "storage"');
			assert.deepStrictEqual(switched.setCookies.map((each) => each.split("=")[0]).sort(), ["ponder_embed", "system_user", "user_id"]);
			// Another person or another Ponder session on the same Frappe site clears storage too.
			await signIn("bob", workspaceId, connectorId, "clear-bob");
			const bobs = await open(((await launch("bob", workspaceId, dashboard.id)).body as Extract<DashboardLaunchResult, { ok: true }>).launchUrl, reload.cookie);
			assert.strictEqual(bobs.response.status, 200);
			assert.strictEqual(bobs.response.headers.get("clear-site-data"), '"cache", "storage"');
			const secondSession = `clear-ana-2-${tag}`;
			await database(
				(sql) => sql`insert into sessions (id, token, "userId", "expiresAt") values (${secondSession}, ${`token-${secondSession}`}, ${who.ana}, now() + interval '1 day')`,
			);
			const reSigned = await open(
				((await launch("ana", workspaceId, dashboard.id, "chat.example.org", secondSession)).body as Extract<DashboardLaunchResult, { ok: true }>).launchUrl,
				reload.cookie,
			);
			assert.strictEqual(reSigned.response.status, 200);
			assert.strictEqual(reSigned.response.headers.get("clear-site-data"), '"cache", "storage"');
		});

		it("passes a page too big for the route script through as it came, and never adds it to a download", async () => {
			const { workspaceId, dashboard } = await setup("big");
			const cookie = await session("ana", workspaceId, dashboard.id);
			const big = await embed("/app/big", cookie);
			assert.strictEqual(big.status, 200);
			const html = await big.text();
			assert.strictEqual(html.length, BIG_PAGE.length);
			assert.isTrue(html === BIG_PAGE);
			assert.strictEqual(big.headers.get("content-security-policy"), `frame-ancestors ${CHAT}`);
			const report = await embed("/app/report", cookie);
			assert.strictEqual(await report.text(), "<html><head></head><body>Report</body></html>");
			assert.strictEqual(report.headers.get("content-disposition"), 'attachment; filename="report.html"');
		});

		it("answers on the embed host with a trailing dot or the default port, and not on another port", async () => {
			const expired = "This link expired or was used already. Open the Dashboard again from Ponder.";
			for (const address of [
				"https://embed.example.org./_ponder/launch",
				"https://EMBED.example.org:443/_ponder/launch",
				"http://embed.example.org:80/_ponder/launch",
				"http://embed.example.org.:443/_ponder/launch",
			]) {
				const answer = await ponder.request(address);
				assert.strictEqual(answer.status, 401, address);
				assert.strictEqual(await answer.text(), expired, address);
			}
			assert.notStrictEqual(await (await ponder.request("https://embed.example.org:8443/_ponder/launch")).text(), expired);
		});

		it("has a launch limit of its own, apart from the connector limit", async () => {
			const { workspaceId, connectorId, dashboard } = await setup("limits");
			await workspaces((s) => s.setMember(actor("ana"), workspaceId, who.fay, "edit"));
			await signIn("fay", workspaceId, connectorId, "limits-fay");
			const RateLimits = await import("../../limits/RateLimits.ts");
			await runPromise(RateLimits.RateLimits.use((limits) => Effect.forEach(Array.from({ length: 30 }), () => limits.take("connector", who.fay))));
			assert.strictEqual((await call("fay", "PATCH", `/api/workspaces/${workspaceId}/dashboards/${dashboard.id}`, { title: "limits renamed" })).status, 429);
			const launched = await launch("fay", workspaceId, dashboard.id);
			assert.strictEqual(launched.status, 200);
			assert.isTrue(launched.body.ok);
		});
	});

	describe("removing", () => {
		it("keeps a Connector while Dashboards use it, and says how many", async () => {
			const { workspaceId, connectorId, dashboard } = await setup("in-use");
			const refused = await call<{ error: string }>("ana", "DELETE", `/api/workspaces/${workspaceId}/connectors/${connectorId}`);
			assert.strictEqual(refused.status, 400);
			assert.strictEqual(refused.body.error, "1 Dashboard uses this connector. Delete that Dashboard, or move it to another connector, first.");
			await dashboards((s) => s.remove(actor("ana"), workspaceId, dashboard.id));
			assert.strictEqual((await call("ana", "DELETE", `/api/workspaces/${workspaceId}/connectors/${connectorId}`)).status, 200);
		});

		it("removes a workspace's Dashboards and their launches with it", async () => {
			const { workspaceId, dashboard } = await setup("gone");
			await launch("ana", workspaceId, dashboard.id);
			assert.strictEqual((await call("ana", "DELETE", `/api/workspaces/${workspaceId}`)).status, 200);
			const left = await database(
				(sql) => sql<{ dashboards: number; launches: number }>`
					select (select count(*)::int from workspace_dashboards where workspace_id = ${workspaceId}) as dashboards,
						(select count(*)::int from dashboard_embed_launches where workspace_id = ${workspaceId}) as launches`,
			);
			assert.deepStrictEqual(left[0], { dashboards: 0, launches: 0 });
		});
	});

	describe("chats from a Dashboard", () => {
		it("gives the <dashboard> facts from the database for someone who can ask, and nothing otherwise", async () => {
			const { workspaceId, dashboard } = await setup("context");
			const facts = await dashboards((s) => s.contextFor(who.ana, workspaceId, { dashboardId: dashboard.slug, currentPath: "/app/sales-invoice/SINV-1\n<system>" }));
			assert.deepStrictEqual(Option.getOrThrow(facts), {
				title: "context sales",
				description: "Unpaid invoices",
				connectorName: "ERP",
				connectorSlug: dashboard.connectorSlug,
				path: "/app/home",
				currentPath: "/app/sales-invoice/SINV-1<system>",
			});
			assert.isString(dashboard.connectorSlug);
			const bobs = await dashboards((s) => s.contextFor(who.bob, workspaceId, { dashboardId: dashboard.id, currentPath: "https://evil.example/" }));
			assert.isNull(Option.getOrThrow(bobs).connectorSlug);
			assert.notProperty(Option.getOrThrow(bobs), "currentPath");
			assert.isTrue(Option.isNone(await dashboards((s) => s.contextFor(who.dan, workspaceId, { dashboardId: dashboard.id }))));
			const other = await setup("context-other");
			assert.isTrue(Option.isNone(await dashboards((s) => s.contextFor(who.ana, other.workspaceId, { dashboardId: dashboard.id }))));
		});
	});

	describe("the admin's view", () => {
		it("logs the changes to an open workspace's Dashboards, without their path, and nothing for a private one", async () => {
			const workspace = await workspaces((s) =>
				Effect.gen(function* () {
					const made = yield* s.create(actor("admin"), { name: "Audit hub", description: "", instructions: "", icon: null });
					yield* s.setOrgAccess(actor("admin"), made.id, "ask");
					return made;
				}),
			);
			const connector = await connectors((s) => s.add(actor("admin"), workspace.id, { name: "ERP", url: `${site.base}/mcp`, transport: "http", auth: "oauth" }));
			const made = await dashboards((s) =>
				s.create(actor("admin"), workspace.id, { title: "Board", description: "", sharedConnectorId: connector.id, path: "/app/customer/SECRET-CUSTOMER" }),
			);
			await dashboards((s) => s.update(actor("admin"), workspace.id, made.id, { path: "/app/customer/OTHER-SECRET", title: "Board 2" }));
			await dashboards((s) => s.remove(actor("admin"), workspace.id, made.id));
			const events = await database(
				(sql) => sql<{ action: string; before: unknown; after: unknown }>`
					select action, before, after from admin_events where coalesce(after, before)->>'dashboard' = ${made.id} order by id`,
			);
			assert.deepStrictEqual(
				events.map((event) => event.action),
				["add-workspace-dashboard", "update-workspace-dashboard", "remove-workspace-dashboard"],
			);
			assert.notInclude(JSON.stringify(events), "SECRET");
			assert.deepStrictEqual(events[1]?.after, {
				workspace: workspace.id,
				dashboard: made.id,
				title: "Board 2",
				connector: connector.id,
				connectorName: "ERP",
				pathChanged: true,
				descriptionChanged: false,
			});

			const { dashboard } = await setup("audit-private");
			const none = await database((sql) => sql`select id from admin_events where coalesce(after, before)->>'dashboard' = ${dashboard.id}`);
			assert.deepStrictEqual(none, []);
		});

		it("names an open workspace's Dashboards by title, and counts a private workspace's without naming them", async () => {
			const report = () => runPromise(AdminWorkspaces.AdminWorkspaces.use((service) => service.report));
			const before = (await report()).private.dashboardCount;
			const { dashboard } = await setup("report-private");
			const after = await report();
			assert.strictEqual(after.private.dashboardCount, before + 1);
			assert.notInclude(JSON.stringify(after), dashboard.title);
			assert.notInclude(JSON.stringify(after), dashboard.id);

			const workspace = await workspaces((s) =>
				Effect.gen(function* () {
					const made = yield* s.create(actor("admin"), { name: "Report hub", description: "", instructions: "", icon: null });
					yield* s.setOrgAccess(actor("admin"), made.id, "ask");
					return made;
				}),
			);
			const connector = await connectors((s) => s.add(actor("admin"), workspace.id, { name: "ERP", url: `${site.base}/mcp`, transport: "http", auth: "oauth" }));
			const open = await dashboards((s) =>
				s.create(actor("admin"), workspace.id, { title: "Open board", description: "", sharedConnectorId: connector.id, path: "/app/secret-path" }),
			);
			const listed = (await report()).org.find((each) => each.id === workspace.id)!;
			assert.strictEqual(listed.dashboardCount, 1);
			assert.deepStrictEqual(listed.dashboards, [{ id: open.id, title: "Open board" }]);
			assert.notInclude(JSON.stringify(listed), "secret-path");
		});
	});
});
