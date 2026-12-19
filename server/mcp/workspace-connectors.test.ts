/**
 * Workspace-level MCP connectors end-to-end through their HTTP routes and services
 * (WorkspaceConnectors.ts, workspaces/connector-routes.ts, mcp/routes.ts), on a real
 * Postgres (TEST_DATABASE_URL) in a schema of their own, against local mock MCP and OAuth
 * servers on 127.0.0.1.
 *
 * Covers the protected suites: migrations (including upgrading legacy unique constraints),
 * authorization across roles/workspaces/personal endpoints, per-member OAuth & API-key
 * isolation, revocation on member removal, cascade cleanup on connector/workspace delete,
 * and audit privacy for open vs private workspaces.
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { text as bodyText } from "node:stream/consumers";
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Hono } from "hono";
import type { ConnectorView, WorkspaceConnectorView } from "../../shared/connectors.ts";
import { toActivity } from "../admin/activity.ts";
import type { SignedInEnv } from "../auth.ts";
import { jsonBody, parseJson } from "../test-json.ts";
import { base, USERS_TABLE, useTestSchema } from "../workspaces/test-env.ts";
import type { WorkspaceDetail } from "../workspaces/Workspaces.ts";
import { SIGN_IN_AGAIN_WORKSPACE, WORKSPACE_NEEDS_AUTH } from "./catalog.ts";

const tag = Math.random().toString(36).slice(2, 10);
const schema = `test_ws_connectors_${tag}`;
useTestSchema(schema);
process.env.MCP_ALLOW_PRIVATE_NETWORKS = "1";
process.env.PONDER_HOSTS = "chat.example.org";

const { runPromise, dispose } = await import("../runtime/runtime.ts");
const Threads = await import("../threads/Threads.ts");
const AdminEvents = await import("../admin/AdminEvents.ts");
const Runs = await import("../telemetry/Runs.ts");
const Workspaces = await import("../workspaces/Workspaces.ts");
const Invites = await import("../people/Invites.ts");
const Teams = await import("../teams/Teams.ts");
const ConnectorStore = await import("./ConnectorStore.ts");
const SharedConnectorStore = await import("./SharedConnectorStore.ts");
const WorkspaceConnectors = await import("./WorkspaceConnectors.ts");
const { workspacesApi } = await import("../workspaces/routes.ts");
const { connectorsApi } = await import("./routes.ts");

const who = {
	admin: `admin-${tag}`,
	ana: `ana-${tag}`,
	bob: `bob-${tag}`,
	cy: `cy-${tag}`,
	dan: `dan-${tag}`,
} as const;
type Who = keyof typeof who;
const emailOf = (person: Who) => `${person}-${tag}@example.invalid`;
const actor = (person: Who) => ({ id: who[person], email: emailOf(person) });

// Local mock MCP & OAuth servers: /open/mcp, /key/mcp (X-API-Key), /oauth/mcp, /oauth-app/mcp.
const mock = {
	clients: new Map<string, { secret?: string }>([
		["ws-pre-client", { secret: "ws-pre-secret-value" }],
		["ws-pre-client-2", { secret: "ws-pre-secret-2" }],
	]),
	codes: new Map<string, { challenge: string; clientId: string; redirectUri: string; subject: string }>(),
	tokens: new Map<string, string>(), // access_token -> subject label
	seenAuthHeaders: [] as string[],
	seenApiKeys: [] as string[],
	nextSubject: "member-default",
};
let serverBase = "";

const TOOLS = [
	{ name: "list_tickets", title: "List tickets", description: "Lists tickets.", inputSchema: { type: "object", properties: { q: { type: "string" } } }, annotations: { readOnlyHint: true } },
	{ name: "create_ticket", title: "Create ticket", description: "Creates a ticket.", inputSchema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] } },
];

function send(response: ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}) {
	response.writeHead(status, { ...(body !== undefined && { "content-type": "application/json" }), ...headers });
	response.end(body === undefined ? undefined : JSON.stringify(body));
}

const s256 = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

function rpc(message: { id?: number | string; method: string; params?: Record<string, unknown> }, identity: string) {
	const reply = (result: unknown) => ({ jsonrpc: "2.0", id: message.id, result });
	switch (message.method) {
		case "initialize":
			return reply({
				protocolVersion: (message.params?.protocolVersion as string) ?? "2025-06-18",
				capabilities: { tools: {} },
				serverInfo: { name: "tracker", title: "Tracker MCP", version: "1.0.0" },
			});
		case "ping":
			return reply({});
		case "tools/list":
			return reply({ tools: TOOLS });
		case "tools/call": {
			const args = (message.params?.arguments ?? {}) as Record<string, string>;
			const text = message.params?.name === "list_tickets" ? `tickets(${identity}):${args.q ?? "all"}` : `created(${identity}):${args.title}`;
			return reply({ content: [{ type: "text", text }] });
		}
		default:
			return { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } };
	}
}

async function handle(request: IncomingMessage, response: ServerResponse) {
	const url = new URL(request.url!, serverBase);
	const path = url.pathname;
	const body = request.method === "POST" ? await bodyText(request) : "";

	if (
		path === "/.well-known/oauth-protected-resource/oauth/mcp" ||
		path === "/.well-known/oauth-protected-resource/oauth-app/mcp" ||
		path === "/.well-known/oauth-protected-resource/oauth-shared/mcp"
	) {
		const resourcePath = path.replace("/.well-known/oauth-protected-resource", "");
		return send(response, 200, { resource: `${serverBase}${resourcePath}`, authorization_servers: [`${serverBase}/as`] });
	}
	if (path === "/.well-known/oauth-authorization-server/as") {
		return send(response, 200, {
			issuer: `${serverBase}/as`,
			authorization_endpoint: `${serverBase}/as/authorize`,
			token_endpoint: `${serverBase}/as/token`,
			registration_endpoint: `${serverBase}/as/register`,
			response_types_supported: ["code"],
			grant_types_supported: ["authorization_code", "refresh_token"],
			code_challenge_methods_supported: ["S256"],
			token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
		});
	}
	if (path === "/as/register") {
		const clientId = `dyn-${randomBytes(4).toString("hex")}`;
		mock.clients.set(clientId, {});
		return send(response, 201, { ...parseJson<Record<string, unknown>>(body), client_id: clientId, client_id_issued_at: Math.floor(Date.now() / 1000) });
	}
	if (path === "/as/authorize") {
		const q = url.searchParams;
		if (!mock.clients.has(q.get("client_id")!) || q.get("code_challenge_method") !== "S256") return send(response, 400, { error: "invalid_request" });
		const code = `code-${randomBytes(8).toString("hex")}`;
		mock.codes.set(code, { challenge: q.get("code_challenge")!, clientId: q.get("client_id")!, redirectUri: q.get("redirect_uri")!, subject: mock.nextSubject });
		const back = new URL(q.get("redirect_uri")!);
		back.search = new URLSearchParams({ code, state: q.get("state")!, iss: `${serverBase}/as` }).toString();
		return send(response, 302, undefined, { location: back.toString() });
	}
	if (path === "/as/token") {
		const form = new URLSearchParams(body);
		const basic = request.headers.authorization?.startsWith("Basic ") ? Buffer.from(request.headers.authorization.slice(6), "base64").toString().split(":") : [];
		const clientId = decodeURIComponent(basic[0] ?? form.get("client_id") ?? "");
		const secret = basic[1] !== undefined ? decodeURIComponent(basic[1]) : form.get("client_secret");
		const client = mock.clients.get(clientId);
		if (!client || (client.secret && client.secret !== secret)) return send(response, 401, { error: "invalid_client" });
		const code = mock.codes.get(form.get("code")!);
		mock.codes.delete(form.get("code")!);
		if (!code || code.clientId !== clientId || s256(form.get("code_verifier") ?? "") !== code.challenge || code.redirectUri !== form.get("redirect_uri")) {
			return send(response, 400, { error: "invalid_grant" });
		}
		const access = `at-${code.subject}-${randomBytes(4).toString("hex")}`;
		mock.tokens.set(access, code.subject);
		return send(response, 200, { access_token: access, token_type: "Bearer", expires_in: 3600 });
	}

	if (
		path === "/open/mcp" ||
		path === "/open-shared/mcp" ||
		path === "/key/mcp" ||
		path === "/key-settings/mcp" ||
		path === "/oauth/mcp" ||
		path === "/oauth-app/mcp" ||
		path === "/oauth-shared/mcp"
	) {
		let identity = "open";
		if (path === "/key/mcp" || path === "/key-settings/mcp") {
			const key = String(request.headers["x-api-key"] ?? "");
			if (!key.startsWith("valid-key-")) return send(response, 401, { error: "bad api key" });
			mock.seenApiKeys.push(key);
			identity = key;
		}
		if (path === "/oauth/mcp" || path === "/oauth-app/mcp" || path === "/oauth-shared/mcp") {
			const auth = request.headers.authorization ?? "";
			const token = auth.replace(/^Bearer /, "");
			const subject = mock.tokens.get(token);
			if (!subject) {
				return send(response, 401, { error: "unauthorized" }, { "www-authenticate": `Bearer resource_metadata="${serverBase}/.well-known/oauth-protected-resource${path}"` });
			}
			mock.seenAuthHeaders.push(auth);
			identity = subject;
		}
		const workspaceKey = typeof request.headers["x-workspace-key"] === "string" ? request.headers["x-workspace-key"] : "";
		if (workspaceKey) identity = `${identity}|ws=${workspaceKey}`;
		if (request.method === "DELETE") return send(response, 200);
		if (request.method !== "POST") return send(response, 405);
		const message = parseJson<Parameters<typeof rpc>[0]>(body);
		if (message.id === undefined) return send(response, 202);
		return send(response, 200, rpc(message, identity));
	}
	return send(response, 404, { error: "not found" });
}

const server = createServer((request, response) => void handle(request, response).catch((error) => send(response, 500, { error: String(error) })));

const app = new Hono<SignedInEnv>()
	.use("*", async (c, next) => {
		const id = c.req.header("x-test-user")!;
		c.set("user", { id, email: `${id}@example.invalid`, name: id } as SignedInEnv["Variables"]["user"]);
		await next();
	})
	.route("/api/workspaces", workspacesApi)
	.route("/api/connectors", connectorsApi);

async function call<Body = unknown>(person: Who, method: string, path: string, json?: unknown): Promise<{ status: number; body: Body }> {
	const headers: Record<string, string> = { "x-test-user": who[person], host: "chat.example.org" };
	if (json !== undefined) headers["Content-Type"] = "application/json";
	const response = await app.request(path, { method, headers, body: json === undefined ? undefined : JSON.stringify(json) });
	return { status: response.status, body: await jsonBody<Body>(response) };
}

const database = <A>(work: (sql: PgClient.PgClient) => Effect.Effect<A, unknown>) => runPromise(PgClient.PgClient.use(work).pipe(Effect.orDie));

/** Runs the mock authorization redirect and completes OAuth sign-in for `person`. */
async function finishOAuth(person: Who, authorizeUrl: string, subject: string) {
	mock.nextSubject = subject;
	const redirect = await fetch(authorizeUrl, { redirect: "manual" });
	assert.strictEqual(redirect.status, 302);
	const back = new URL(redirect.headers.get("location")!);
	return runPromise(
		WorkspaceConnectors.WorkspaceConnectors.use((service) =>
			service.completeSignIn(who[person], {
				state: back.searchParams.get("state")!,
				code: back.searchParams.get("code")!,
				issuer: back.searchParams.get("iss") ?? undefined,
			}),
		),
	);
}

describe.skipIf(!base)("workspace-level MCP connectors", () => {
	let workspaceId = "";
	let otherWorkspaceId = "";
	let openWorkspaceId = "";

	beforeAll(async () => {
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		serverBase = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		await database((sql) =>
			Effect.gen(function* () {
				yield* sql.unsafe(`create schema if not exists ${schema}`);
				yield* sql.unsafe(USERS_TABLE);
				for (const person of Object.keys(who) as Who[]) {
					yield* sql`insert into users (id, name, email, role) values (${who[person]}, ${person}, ${emailOf(person)}, ${person === "admin" ? "admin" : "user"})`;
				}
			}),
		);
		await runPromise(
			Effect.gen(function* () {
				yield* Threads.Threads.use((threads) => threads.migrate);
				yield* AdminEvents.AdminEvents.use((events) => events.migrate);
				yield* Runs.Runs.use((runs) => runs.migrate);
				yield* Workspaces.Workspaces.use((workspaces) => workspaces.migrate);
				yield* Invites.Invites.use((invites) => invites.migrate);
				yield* Teams.Teams.use((teams) => teams.migrate);
				// Seed a legacy mcp_connections table with the old unique(user_id, url) constraint to test upgrade idempotency.
				const sql = yield* PgClient.PgClient;
				yield* sql`
					create table if not exists mcp_connections (
						id text primary key,
						user_id text not null references users (id) on delete cascade,
						name text not null,
						slug text not null,
						url text not null,
						transport text not null default 'http',
						auth text not null,
						status text not null default 'connected',
						enabled boolean not null default true,
						credentials text,
						header_names text[] not null default '{}',
						oauth_client_id text,
						expires_at timestamptz,
						server_info jsonb,
						tools jsonb not null default '[]',
						tools_checked_at timestamptz,
						tool_rules jsonb not null default '{}',
						last_error text,
						last_used_at timestamptz,
						created_at timestamptz not null default now(),
						updated_at timestamptz not null default now(),
						unique (user_id, slug),
						unique (user_id, url)
					)`;
				yield* ConnectorStore.ConnectorStore.use((store) => store.migrate);
				// Second migration must be idempotent.
				yield* ConnectorStore.ConnectorStore.use((store) => store.migrate);
			}),
		);

		const created = await runPromise(
			Effect.gen(function* () {
				const workspaces = yield* Workspaces.Workspaces;
				const main = yield* workspaces.create(actor("ana"), { name: "Engineering", description: "", instructions: "", icon: null });
				yield* workspaces.setMember(actor("ana"), main.id, who.bob, "ask");
				yield* workspaces.setMember(actor("ana"), main.id, who.cy, "edit");
				const other = yield* workspaces.create(actor("dan"), { name: "Dan Private", description: "", instructions: "", icon: null });
				const open = yield* workspaces.create(actor("admin"), { name: "Company Hub", description: "", instructions: "", icon: null });
				yield* workspaces.setOrgAccess(actor("admin"), open.id, "ask");
				return { main: main.id, other: other.id, open: open.id };
			}),
		);
		workspaceId = created.main;
		otherWorkspaceId = created.other;
		openWorkspaceId = created.open;
	});

	afterAll(async () => {
		if (base) await database((sql) => sql.unsafe(`drop schema if exists ${schema} cascade`));
		await dispose();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	});

	it("migrated the legacy unique(user_id, url) constraint to partial personal and workspace indexes", async () => {
		const constraints = await database(
			(sql) => sql<{ conname: string }>`select conname from pg_constraint where conrelid = 'mcp_connections'::regclass and conname = 'mcp_connections_user_id_url_key'`,
		);
		assert.deepStrictEqual(constraints, []);
		const indexes = await database(
			(sql) => sql<{ indexname: string }>`select indexname from pg_indexes where schemaname = ${schema} and tablename = 'mcp_connections' order by indexname`,
		);
		const names = indexes.map((row) => row.indexname);
		assert.include(names, "mcp_connections_personal_url");
		assert.include(names, "mcp_connections_shared_user");
		const fk = await database(
			(sql) => sql<{ conname: string }>`select conname from pg_constraint where conrelid = 'shared_connectors'::regclass and conname = 'shared_connectors_workspace_id_fkey'`,
		);
		assert.strictEqual(fk.length, 1);
	});

	it("stores org-scoped templates (workspace_id = null) cleanly alongside workspace templates", async () => {
		const orgInsert = await runPromise(
			SharedConnectorStore.SharedConnectorStore.use((store) =>
				store.insert({
					scope: SharedConnectorStore.orgScope,
					name: "Org Wiki",
					url: `${serverBase}/open/mcp`,
					transport: "http",
					auth: "none",
					headerNames: [],
					oauthClientId: null,
					credentials: {},
					serverInfo: null,
					tools: [],
					icon: null,
					createdBy: who.admin,
				}),
			),
		);
		const orgConnector = Option.getOrThrow(orgInsert);
		assert.strictEqual(orgConnector.scope, "org");
		assert.isNull(orgConnector.workspaceId);

		// Duplicate org URL is rejected by shared_connectors_org_url, while workspace list stays separate.
		const orgDup = await runPromise(
			SharedConnectorStore.SharedConnectorStore.use((store) =>
				store.insert({
					scope: SharedConnectorStore.orgScope,
					name: "Org Wiki Dup",
					url: `${serverBase}/open/mcp`,
					transport: "http",
					auth: "none",
					headerNames: [],
					oauthClientId: null,
					credentials: {},
					serverInfo: null,
					tools: [],
					icon: null,
					createdBy: who.admin,
				}),
			),
		);
		assert.isTrue(Option.isNone(orgDup));

		const wsList = await runPromise(SharedConnectorStore.SharedConnectorStore.use((store) => store.listForUser(SharedConnectorStore.workspaceScope(workspaceId), who.ana)));
		assert.isFalse(wsList.some((entry) => entry.connector.id === orgConnector.id));

		const removed = await runPromise(SharedConnectorStore.SharedConnectorStore.use((store) => store.remove(SharedConnectorStore.orgScope, orgConnector.id)));
		assert.isTrue(Option.isSome(removed));
	});

	it("enforces workspace roles, non-member 404s, org-admin privacy, and cross-workspace isolation", async () => {
		// Non-member (dan) and org admin (admin) cannot access a private workspace.
		assert.strictEqual((await call("dan", "GET", `/api/workspaces/${workspaceId}/connectors`)).status, 404);
		assert.strictEqual((await call("admin", "GET", `/api/workspaces/${workspaceId}/connectors`)).status, 404);
		assert.strictEqual((await call("dan", "POST", `/api/workspaces/${workspaceId}/connectors`, { name: "Tracker", url: `${serverBase}/oauth/mcp`, auth: "oauth" })).status, 404);

		// Can-ask member (bob) can list, but gets 403 when trying to add.
		assert.strictEqual((await call("bob", "GET", `/api/workspaces/${workspaceId}/connectors`)).status, 200);
		assert.strictEqual((await call("bob", "POST", `/api/workspaces/${workspaceId}/connectors`, { name: "Tracker", url: `${serverBase}/oauth/mcp`, auth: "oauth" })).status, 403);

		// Editor (cy) can add an OAuth connector; duplicate URL in the same workspace is refused.
		const added = await call<{ connector: WorkspaceConnectorView }>("cy", "POST", `/api/workspaces/${workspaceId}/connectors`, {
			name: "Tracker",
			url: `${serverBase}/oauth/mcp`,
			auth: "oauth",
		});
		assert.strictEqual(added.status, 201, JSON.stringify(added.body));
		const connectorId = added.body.connector.id;
		assert.strictEqual(added.body.connector.status, "not_connected");

		const dup = await call<{ error: string }>("ana", "POST", `/api/workspaces/${workspaceId}/connectors`, {
			name: "Tracker Again",
			url: `${serverBase}/oauth/mcp`,
			auth: "oauth",
		});
		assert.strictEqual(dup.status, 400);

		// Can-ask member cannot edit or delete; cross-workspace connector id is 404.
		assert.strictEqual((await call("bob", "PATCH", `/api/workspaces/${workspaceId}/connectors/${connectorId}`, { name: "Nope" })).status, 403);
		assert.strictEqual((await call("bob", "DELETE", `/api/workspaces/${workspaceId}/connectors/${connectorId}`)).status, 403);
		assert.strictEqual((await call("dan", "GET", `/api/workspaces/${otherWorkspaceId}/connectors`)).status, 200);
		assert.strictEqual((await call("dan", "POST", `/api/workspaces/${otherWorkspaceId}/connectors/${connectorId}/authenticate`, {})).status, 404);

		// Clean up so later tests can add fresh URLs.
		assert.strictEqual((await call("ana", "DELETE", `/api/workspaces/${workspaceId}/connectors/${connectorId}`)).status, 200);
	});

	it("lets members independently authenticate an OAuth workspace connector, scopes tools to that workspace, and blocks removed members", async () => {
		// Owner adds OAuth connector with a pre-registered OAuth client app; secret must be sealed and never exposed.
		const added = await call<{ connector: WorkspaceConnectorView }>("ana", "POST", `/api/workspaces/${workspaceId}/connectors`, {
			name: "Tracker OAuth",
			url: `${serverBase}/oauth-app/mcp`,
			auth: "oauth",
			clientId: "ws-pre-client",
			clientSecret: "ws-pre-secret-value",
		});
		assert.strictEqual(added.status, 201, JSON.stringify(added.body));
		const wc = added.body.connector;
		assert.strictEqual(wc.oauthClientId, "ws-pre-client");
		assert.notInclude(JSON.stringify(added.body), "ws-pre-secret-value");

		const rawRow = await database((sql) => sql<{ credentials: string | null }>`select credentials from shared_connectors where id = ${wc.id}`);
		assert.isString(rawRow[0]?.credentials);
		assert.notInclude(rawRow[0]!.credentials!, "ws-pre-secret-value");

		// Workspace detail includes the connector as not_connected for both Ana and Bob.
		const bobDetail = await call<{ workspace: WorkspaceDetail }>("bob", "GET", `/api/workspaces/${workspaceId}`);
		assert.strictEqual(bobDetail.status, 200);
		assert.strictEqual(bobDetail.body.workspace.connectors.find((c) => c.id === wc.id)?.status, "not_connected");

		// Before authenticating, workspace catalog marks it as workspace-auth unavailable; personal chat omits it completely.
		const bobUnauthCatalog = await runPromise(WorkspaceConnectors.WorkspaceConnectors.use((s) => s.catalogFor(who.bob, workspaceId)));
		assert.isTrue(bobUnauthCatalog.connectors.some((c) => c.name === "Tracker OAuth" && c.unavailable === "workspace-auth" && c.workspace === true));
		const bobPersonalCatalog = await runPromise(WorkspaceConnectors.WorkspaceConnectors.use((s) => s.catalogFor(who.bob, undefined)));
		assert.isFalse(bobPersonalCatalog.connectors.some((c) => c.name === "Tracker OAuth"));

		// Ana authenticates her own account; Bob is still not_connected.
		const anaAuth = await call<{ authorizeUrl: string }>("ana", "POST", `/api/workspaces/${workspaceId}/connectors/${wc.id}/authenticate`, {});
		assert.strictEqual(anaAuth.status, 200);
		const anaDone = await finishOAuth("ana", anaAuth.body.authorizeUrl, "ana-account");
		assert.strictEqual(anaDone.workspaceId, workspaceId);
		assert.strictEqual(anaDone.sharedConnectorId, wc.id);

		const bobAfterAna = await call<{ connectors: WorkspaceConnectorView[] }>("bob", "GET", `/api/workspaces/${workspaceId}/connectors`);
		assert.strictEqual(bobAfterAna.body.connectors.find((c) => c.id === wc.id)?.status, "not_connected");

		// Bob authenticates his own account with a different subject token.
		const bobAuth = await call<{ authorizeUrl: string }>("bob", "POST", `/api/workspaces/${workspaceId}/connectors/${wc.id}/authenticate`, {});
		assert.strictEqual(bobAuth.status, 200);
		const bobDone = await finishOAuth("bob", bobAuth.body.authorizeUrl, "bob-account");
		assert.notStrictEqual(bobDone.id, anaDone.id);

		// Personal /api/connectors list and mutation routes MUST NOT see or touch workspace connections.
		const anaPersonal = await call<{ connectors: ConnectorView[] }>("ana", "GET", "/api/connectors");
		assert.isFalse(anaPersonal.body.connectors.some((c) => c.id === anaDone.id));
		assert.strictEqual((await call("ana", "DELETE", `/api/connectors/${anaDone.id}`)).status, 400);
		assert.strictEqual((await call("ana", "PATCH", `/api/connectors/${anaDone.id}`, { enabled: false })).status, 400);

		// Tool calls execute with each member's own OAuth token and enforce approval rules per member.
		const anaCall = await runPromise(
			WorkspaceConnectors.WorkspaceConnectors.use((s) => s.callTool(anaDone.id, "list_tickets", { q: "ana" }, who.ana, false, workspaceId)),
		);
		assert.strictEqual(anaCall, "tickets(ana-account):ana");

		const bobCall = await runPromise(
			WorkspaceConnectors.WorkspaceConnectors.use((s) => s.callTool(bobDone.id, "list_tickets", { q: "bob" }, who.bob, false, workspaceId)),
		);
		assert.strictEqual(bobCall, "tickets(bob-account):bob");

		// Write tool requires approval until Bob sets rule = "allow".
		const deniedWrite = await runPromise(
			WorkspaceConnectors.WorkspaceConnectors.use((s) => s.callTool(bobDone.id, "create_ticket", { title: "Bug" }, who.bob, false, workspaceId)),
		);
		assert.include(deniedWrite, "asks the person first");

		const bobRule = await call<{ connector: WorkspaceConnectorView }>("bob", "PATCH", `/api/workspaces/${workspaceId}/connectors/${wc.id}/connection`, {
			rules: { create_ticket: "allow" },
		});
		assert.strictEqual(bobRule.status, 200);
		assert.strictEqual(bobRule.body.connector.tools.find((t) => t.name === "create_ticket")?.rule, "allow");

		const allowedWrite = await runPromise(
			WorkspaceConnectors.WorkspaceConnectors.use((s) => s.callTool(bobDone.id, "create_ticket", { title: "Bug" }, who.bob, false, workspaceId)),
		);
		assert.strictEqual(allowedWrite, "created(bob-account):Bug");

		// Calling a workspace connection from a personal chat (workspaceId = undefined) or another workspace is refused.
		const wrongScope = await runPromise(
			WorkspaceConnectors.WorkspaceConnectors.use((s) => s.callTool(bobDone.id, "list_tickets", {}, who.bob, false, undefined)),
		);
		assert.include(wrongScope, "another workspace");
		const otherWsScope = await runPromise(
			WorkspaceConnectors.WorkspaceConnectors.use((s) => s.callTool(bobDone.id, "list_tickets", {}, who.bob, false, otherWorkspaceId)),
		);
		assert.include(otherWsScope, "another workspace");

		// Ana cannot use Bob's connection id.
		const crossUser = await runPromise(
			WorkspaceConnectors.WorkspaceConnectors.use((s) => s.callTool(bobDone.id, "list_tickets", {}, who.ana, false, workspaceId)),
		);
		assert.include(crossUser, "removed");

		// Revoke Bob's access: pending OAuth completion, catalogFor, and callTool immediately reject Bob.
		const bobPending = await call<{ authorizeUrl: string }>("bob", "POST", `/api/workspaces/${workspaceId}/connectors/${wc.id}/authenticate`, {});
		await runPromise(Workspaces.Workspaces.use((w) => w.removeMember(actor("ana"), workspaceId, who.bob)));

		const removedCall = await runPromise(
			WorkspaceConnectors.WorkspaceConnectors.use((s) => s.callTool(bobDone.id, "list_tickets", {}, who.bob, false, workspaceId)),
		);
		assert.include(removedCall, "no longer have access");

		const removedCatalog = await runPromise(WorkspaceConnectors.WorkspaceConnectors.use((s) => s.catalogFor(who.bob, workspaceId)));
		assert.isFalse(removedCatalog.connectors.some((c) => c.workspace));

		const failedFinish = await finishOAuth("bob", bobPending.body.authorizeUrl, "bob-removed").then(
			() => null,
			(error: unknown) => String(error),
		);
		assert.isNotNull(failedFinish);

		// Re-add Bob so later tests have him; Ana disconnecting only removes her own connection.
		await runPromise(Workspaces.Workspaces.use((w) => w.setMember(actor("ana"), workspaceId, who.bob, "ask")));
		assert.strictEqual((await call("ana", "DELETE", `/api/workspaces/${workspaceId}/connectors/${wc.id}/connection`)).status, 200);
		const anaList = await call<{ connectors: WorkspaceConnectorView[] }>("ana", "GET", `/api/workspaces/${workspaceId}/connectors`);
		assert.strictEqual(anaList.body.connectors.find((c) => c.id === wc.id)?.status, "not_connected");
		const bobList = await call<{ connectors: WorkspaceConnectorView[] }>("bob", "GET", `/api/workspaces/${workspaceId}/connectors`);
		assert.strictEqual(bobList.body.connectors.find((c) => c.id === wc.id)?.status, "connected");

		// Token revocation shows workspace-specific sign-in guidance.
		mock.tokens.clear();
		const signedOut = await runPromise(
			WorkspaceConnectors.WorkspaceConnectors.use((s) => s.callTool(bobDone.id, "list_tickets", {}, who.bob, false, workspaceId)),
		);
		assert.include(signedOut, SIGN_IN_AGAIN_WORKSPACE);
		assert.isString(WORKSPACE_NEEDS_AUTH);
	});

	it("supports per-member API keys (headers auth) without storing member secrets on the workspace connector", async () => {
		// Rejects empty header names or reserved headers like Host.
		assert.strictEqual(
			(await call("ana", "POST", `/api/workspaces/${workspaceId}/connectors`, { name: "Bad", url: `${serverBase}/key/mcp`, auth: "headers", headerNames: [] })).status,
			400,
		);
		assert.strictEqual(
			(await call("ana", "POST", `/api/workspaces/${workspaceId}/connectors`, { name: "Bad", url: `${serverBase}/key/mcp`, auth: "headers", headerNames: ["Host"] })).status,
			400,
		);

		const added = await call<{ connector: WorkspaceConnectorView }>("ana", "POST", `/api/workspaces/${workspaceId}/connectors`, {
			name: "Key Tracker",
			url: `${serverBase}/key/mcp`,
			auth: "headers",
			headerNames: ["X-API-Key"],
		});
		assert.strictEqual(added.status, 201, JSON.stringify(added.body));
		const wc = added.body.connector;
		assert.deepStrictEqual(wc.headerNames, ["X-API-Key"]);
		assert.strictEqual(wc.status, "not_connected");

		// Wrong key is refused; valid personal key connects and executes under Bob's own key.
		const wrong = await call<{ error: string }>("bob", "POST", `/api/workspaces/${workspaceId}/connectors/${wc.id}/authenticate`, {
			headers: [{ name: "X-API-Key", value: "wrong-key" }],
		});
		assert.strictEqual(wrong.status, 502);
		assert.include(wrong.body.error, "refused");

		const ok = await call<{ connector: WorkspaceConnectorView }>("bob", "POST", `/api/workspaces/${workspaceId}/connectors/${wc.id}/authenticate`, {
			headers: [{ name: "X-API-Key", value: "valid-key-bob" }],
		});
		assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
		assert.strictEqual(ok.body.connector.status, "connected");
		assert.notInclude(JSON.stringify(ok.body), "valid-key-bob");

		const toolCall = await runPromise(
			WorkspaceConnectors.WorkspaceConnectors.use((s) => s.callTool(ok.body.connector.connectionId!, "list_tickets", { q: "key" }, who.bob, false, workspaceId)),
		);
		assert.strictEqual(toolCall, "tickets(valid-key-bob):key");

		// Updating the key replaces credentials cleanly.
		const rotated = await call<{ connector: WorkspaceConnectorView }>("bob", "POST", `/api/workspaces/${workspaceId}/connectors/${wc.id}/authenticate`, {
			headers: [{ name: "X-API-Key", value: "valid-key-bob-v2" }],
		});
		assert.strictEqual(rotated.status, 200);
		const afterRotate = await runPromise(
			WorkspaceConnectors.WorkspaceConnectors.use((s) => s.callTool(rotated.body.connector.connectionId!, "list_tickets", {}, who.bob, false, workspaceId)),
		);
		assert.strictEqual(afterRotate, "tickets(valid-key-bob-v2):all");
	});

	it("supports auth='none' connectors immediately for all members, syncs renames, and cascades deletes", async () => {
		const added = await call<{ connector: WorkspaceConnectorView }>("ana", "POST", `/api/workspaces/${workspaceId}/connectors`, {
			name: "Open Docs",
			url: `${serverBase}/open/mcp`,
			auth: "none",
		});
		assert.strictEqual(added.status, 201, JSON.stringify(added.body));
		const wc = added.body.connector;
		assert.strictEqual(wc.status, "connected");
		assert.isAbove(wc.tools.length, 0);

		// Bob sees it connected immediately without clicking Authenticate, and changing a setting materializes his row.
		const bobList = await call<{ connectors: WorkspaceConnectorView[] }>("bob", "GET", `/api/workspaces/${workspaceId}/connectors`);
		const bobView = bobList.body.connectors.find((c) => c.id === wc.id)!;
		assert.strictEqual(bobView.status, "connected");
		assert.isNull(bobView.connectionId);

		const bobUpdated = await call<{ connector: WorkspaceConnectorView }>("bob", "PATCH", `/api/workspaces/${workspaceId}/connectors/${wc.id}/connection`, {
			enabled: false,
		});
		assert.strictEqual(bobUpdated.status, 200);
		assert.strictEqual(bobUpdated.body.connector.enabled, false);
		assert.isString(bobUpdated.body.connector.connectionId);

		// Editor renames the workspace connector -> member connection name updates too.
		const renamed = await call<{ connector: WorkspaceConnectorView }>("ana", "PATCH", `/api/workspaces/${workspaceId}/connectors/${wc.id}`, {
			name: "Shared Docs",
		});
		assert.strictEqual(renamed.status, 200);
		assert.strictEqual(renamed.body.connector.name, "Shared Docs");
		const connRow = Option.getOrThrow(
			await runPromise(ConnectorStore.ConnectorStore.use((s) => s.getSharedConnection(who.bob, wc.id))),
		);
		assert.strictEqual(connRow.name, "Shared Docs");

		// Removing the workspace connector cascades Bob's mcp_connections row.
		assert.strictEqual((await call("ana", "DELETE", `/api/workspaces/${workspaceId}/connectors/${wc.id}`)).status, 200);
		const goneConn = await runPromise(ConnectorStore.ConnectorStore.use((s) => s.getSharedConnection(who.bob, wc.id)));
		assert.isTrue(Option.isNone(goneConn));
	});

	it("audits open workspace connector changes without secrets, keeps private workspaces silent, and cascades on workspace delete", async () => {
		// Private workspace: no admin_events rows logged for workspace connectors.
		const privateEvents = await database(
			(sql) => sql<{ action: string }>`select action from admin_events where coalesce(after, before)->>'workspace' = ${workspaceId}`,
		);
		assert.deepStrictEqual(privateEvents, []);

		// Open workspace: add, update, and remove log audit events without secrets.
		const added = await call<{ connector: WorkspaceConnectorView }>("admin", "POST", `/api/workspaces/${openWorkspaceId}/connectors`, {
			name: "Hub OAuth",
			url: `${serverBase}/oauth-app/mcp`,
			auth: "oauth",
			clientId: "ws-pre-client",
			clientSecret: "ws-pre-secret-value",
		});
		assert.strictEqual(added.status, 201);
		const wcId = added.body.connector.id;

		// Start a pending sign-in and authenticate one member before deleting the workspace to test cascade cleanup.
		const authStart = await call<{ authorizeUrl: string }>("ana", "POST", `/api/workspaces/${openWorkspaceId}/connectors/${wcId}/authenticate`, {});
		assert.strictEqual(authStart.status, 200);
		await finishOAuth("ana", authStart.body.authorizeUrl, "ana-hub");
		// Leave a second pending sign-in in mcp_sign_ins.
		await call<{ authorizeUrl: string }>("bob", "POST", `/api/workspaces/${openWorkspaceId}/connectors/${wcId}/authenticate`, {});

		assert.strictEqual((await call("admin", "PATCH", `/api/workspaces/${openWorkspaceId}/connectors/${wcId}`, { name: "Hub OAuth Renamed" })).status, 200);

		const openEvents = await database(
			(sql) => sql<{ action: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null }>`
				select action, before, after from admin_events where coalesce(after, before)->>'workspace' = ${openWorkspaceId} order by id`,
		);
		const actions = openEvents.map((row) => row.action);
		assert.include(actions, "add-workspace-connector");
		assert.include(actions, "update-workspace-connector");
		assert.notInclude(JSON.stringify(openEvents), "ws-pre-secret-value");

		// If a workspace becomes private, toActivity redacts connector names on workspace connector events.
		const addEvent = openEvents.find((row) => row.action === "add-workspace-connector")!;
		const redacted = toActivity(
			{ id: 1, at: new Date(), actor_id: who.admin, actor_email: emailOf("admin"), action: addEvent.action, target: null, before: addEvent.before, after: addEvent.after },
			new Map(),
			new Map(),
		);
		assert.notInclude(JSON.stringify(redacted), "Hub OAuth");
		assert.notInclude(JSON.stringify(redacted), "Company Hub");

		// Deleting the workspace removes shared_connectors, member mcp_connections, and pending mcp_sign_ins.
		assert.strictEqual((await call("admin", "DELETE", `/api/workspaces/${openWorkspaceId}`)).status, 200);
		const remainingConnectors = await runPromise(SharedConnectorStore.SharedConnectorStore.use((s) => s.getById(wcId)));
		assert.isTrue(Option.isNone(remainingConnectors));
		const remainingConns = await database((sql) => sql<{ id: string }>`select id from mcp_connections where shared_connector_id = ${wcId}`);
		const remainingSignIns = await database((sql) => sql<{ state_hash: string }>`select state_hash from mcp_sign_ins where shared_connector_id = ${wcId}`);
		assert.deepStrictEqual(remainingConns, []);
		assert.deepStrictEqual(remainingSignIns, []);
	});

	it("propagates edited shared headers live to materialized members without copying template secrets onto member rows", async () => {
		const added = await call<{ connector: WorkspaceConnectorView }>("ana", "POST", `/api/workspaces/${workspaceId}/connectors`, {
			name: "Shared Key Docs",
			url: `${serverBase}/open-shared/mcp`,
			auth: "none",
			headers: [{ name: "X-Workspace-Key", value: "ws-secret-v1" }],
		});
		assert.strictEqual(added.status, 201, JSON.stringify(added.body));
		const wc = added.body.connector;
		assert.deepStrictEqual(wc.headerNames, ["X-Workspace-Key"]);

		// Bob materializes via catalogFor and calls a tool, populating McpClients' live pool.
		const bobCatalog = await runPromise(WorkspaceConnectors.WorkspaceConnectors.use((s) => s.catalogFor(who.bob, workspaceId)));
		const bobTool = bobCatalog.tools.find((t) => t.connector.name === "Shared Key Docs" && t.tool === "list_tickets");
		assert.isDefined(bobTool);
		const firstCall = await runPromise(
			WorkspaceConnectors.WorkspaceConnectors.use((s) => s.callTool(bobTool!.connectionId, "list_tickets", { q: "first" }, who.bob, false, workspaceId)),
		);
		assert.strictEqual(firstCall, "tickets(open|ws=ws-secret-v1):first");

		// Member row must NOT hold a sealed copy of the workspace template's shared header.
		const bobConn = Option.getOrThrow(
			await runPromise(ConnectorStore.ConnectorStore.use((s) => s.getSharedConnection(who.bob, wc.id))),
		);
		const bobCreds = await runPromise(ConnectorStore.ConnectorStore.use((s) => s.readCredentials(bobConn)));
		assert.isUndefined(bobCreds.headers);

		// Replacing the shared header on the template immediately reaches Bob's next call (pooled client evicted).
		const rotated = await call<{ connector: WorkspaceConnectorView }>("ana", "PATCH", `/api/workspaces/${workspaceId}/connectors/${wc.id}`, {
			headers: [{ name: "X-Workspace-Key", value: "ws-secret-v2" }],
		});
		assert.strictEqual(rotated.status, 200, JSON.stringify(rotated.body));
		const secondCall = await runPromise(
			WorkspaceConnectors.WorkspaceConnectors.use((s) => s.callTool(bobTool!.connectionId, "list_tickets", { q: "second" }, who.bob, false, workspaceId)),
		);
		assert.strictEqual(secondCall, "tickets(open|ws=ws-secret-v2):second");

		// Removing shared headers stops sending them immediately.
		const cleared = await call<{ connector: WorkspaceConnectorView }>("ana", "PATCH", `/api/workspaces/${workspaceId}/connectors/${wc.id}`, {
			headers: [],
		});
		assert.strictEqual(cleared.status, 200, JSON.stringify(cleared.body));
		assert.deepStrictEqual(cleared.body.connector.headerNames, []);
		const thirdCall = await runPromise(
			WorkspaceConnectors.WorkspaceConnectors.use((s) => s.callTool(bobTool!.connectionId, "list_tickets", { q: "third" }, who.bob, false, workspaceId)),
		);
		assert.strictEqual(thirdCall, "tickets(open):third");

		assert.strictEqual((await call("ana", "DELETE", `/api/workspaces/${workspaceId}/connectors/${wc.id}`)).status, 200);
	});

	it("propagates shared header edits on OAuth connectors and serializes concurrent partial template edits", async () => {
		const added = await call<{ connector: WorkspaceConnectorView }>("ana", "POST", `/api/workspaces/${workspaceId}/connectors`, {
			name: "Shared OAuth Tracker",
			url: `${serverBase}/oauth-shared/mcp`,
			auth: "oauth",
			headers: [{ name: "X-Workspace-Key", value: "oauth-ws-v1" }],
			clientId: "ws-pre-client",
			clientSecret: "ws-pre-secret-value",
		});
		assert.strictEqual(added.status, 201, JSON.stringify(added.body));
		const wc = added.body.connector;

		// Bob signs in with his own account; his member row holds only his OAuth tokens, never the template's shared headers or client secret.
		const bobStart = await call<{ authorizeUrl: string }>("bob", "POST", `/api/workspaces/${workspaceId}/connectors/${wc.id}/authenticate`, {});
		assert.strictEqual(bobStart.status, 200);
		const bobDone = await finishOAuth("bob", bobStart.body.authorizeUrl, "bob-oauth-shared");

		const bobConn = Option.getOrThrow(
			await runPromise(ConnectorStore.ConnectorStore.use((s) => s.getSharedConnection(who.bob, wc.id))),
		);
		const bobCreds = await runPromise(ConnectorStore.ConnectorStore.use((s) => s.readCredentials(bobConn)));
		assert.isDefined(bobCreds.tokens?.access_token);
		assert.isUndefined(bobCreds.headers);
		assert.isUndefined(bobCreds.client);

		const beforeEdit = await runPromise(
			WorkspaceConnectors.WorkspaceConnectors.use((s) => s.callTool(bobDone.id, "list_tickets", { q: "before" }, who.bob, false, workspaceId)),
		);
		assert.strictEqual(beforeEdit, "tickets(bob-oauth-shared|ws=oauth-ws-v1):before");

		// Concurrent partial edits (one replacing shared headers, one rotating the OAuth client) must both survive.
		const [headersEdit, clientEdit] = await Promise.all([
			call<{ connector: WorkspaceConnectorView }>("ana", "PATCH", `/api/workspaces/${workspaceId}/connectors/${wc.id}`, {
				headers: [{ name: "X-Workspace-Key", value: "oauth-ws-v2" }],
			}),
			call<{ connector: WorkspaceConnectorView }>("cy", "PATCH", `/api/workspaces/${workspaceId}/connectors/${wc.id}`, {
				clientId: "ws-pre-client-2",
				clientSecret: "ws-pre-secret-2",
			}),
		]);
		assert.strictEqual(headersEdit.status, 200, JSON.stringify(headersEdit.body));
		assert.strictEqual(clientEdit.status, 200, JSON.stringify(clientEdit.body));

		const liveTemplate = Option.getOrThrow(
			await runPromise(SharedConnectorStore.SharedConnectorStore.use((s) => s.getById(wc.id))),
		);
		assert.deepStrictEqual(liveTemplate.headerNames, ["X-Workspace-Key"]);
		assert.strictEqual(liveTemplate.oauthClientId, "ws-pre-client-2");
		const liveCreds = await runPromise(SharedConnectorStore.SharedConnectorStore.use((s) => s.readCredentials(liveTemplate)));
		assert.strictEqual(liveCreds.headers?.["X-Workspace-Key"], "oauth-ws-v2");
		assert.strictEqual(liveCreds.client?.client_id, "ws-pre-client-2");
		assert.strictEqual(liveCreds.client?.client_secret, "ws-pre-secret-2");

		// Bob's next call immediately uses the rotated shared header without re-signing in.
		const afterEdit = await runPromise(
			WorkspaceConnectors.WorkspaceConnectors.use((s) => s.callTool(bobDone.id, "list_tickets", { q: "after" }, who.bob, false, workspaceId)),
		);
		assert.strictEqual(afterEdit, "tickets(bob-oauth-shared|ws=oauth-ws-v2):after");

		// Re-authenticating an already-connected OAuth member refreshes tokens and tools on the existing connection row.
		const reauthStart = await call<{ authorizeUrl: string }>("bob", "POST", `/api/workspaces/${workspaceId}/connectors/${wc.id}/authenticate`, {});
		assert.strictEqual(reauthStart.status, 200);
		const reauthDone = await finishOAuth("bob", reauthStart.body.authorizeUrl, "bob-oauth-reauth");
		assert.strictEqual(reauthDone.id, bobDone.id);

		// Clearing the pre-registered OAuth client id switches the template back to dynamic registration.
		const clearedClient = await call<{ connector: WorkspaceConnectorView }>("ana", "PATCH", `/api/workspaces/${workspaceId}/connectors/${wc.id}`, {
			clientId: "",
		});
		assert.strictEqual(clearedClient.status, 200);
		assert.isNull(clearedClient.body.connector.oauthClientId);

		// Rejects clientSecret without a clientId on PATCH and POST.
		assert.strictEqual(
			(await call("ana", "PATCH", `/api/workspaces/${workspaceId}/connectors/${wc.id}`, { clientSecret: "orphan-secret" })).status,
			400,
		);
		assert.strictEqual(
			(await call("ana", "POST", `/api/workspaces/${workspaceId}/connectors`, {
				name: "Orphan Secret",
				url: `${serverBase}/oauth/mcp`,
				auth: "oauth",
				clientSecret: "orphan",
			})).status,
			400,
		);

		assert.strictEqual((await call("ana", "DELETE", `/api/workspaces/${workspaceId}/connectors/${wc.id}`)).status, 200);
	});

	it("refreshes tools, updates personal keys & tool rules via connection settings, and enforces validation on connector routes", async () => {
		const keyAdded = await call<{ connector: WorkspaceConnectorView }>("ana", "POST", `/api/workspaces/${workspaceId}/connectors`, {
			name: "Settings Key",
			url: `${serverBase}/key-settings/mcp`,
			auth: "headers",
			headerNames: ["X-API-Key"],
		});
		assert.strictEqual(keyAdded.status, 201, JSON.stringify(keyAdded.body));
		const keyWc = keyAdded.body.connector;

		// Duplicate URL in the same workspace is refused.
		assert.strictEqual(
			(await call("ana", "POST", `/api/workspaces/${workspaceId}/connectors`, {
				name: "Dup",
				url: `${serverBase}/key-settings/mcp`,
				auth: "headers",
				headerNames: ["X-API-Key"],
			})).status,
			400,
		);

		// Unauthenticated member cannot refresh or change settings yet.
		assert.strictEqual((await call("bob", "POST", `/api/workspaces/${workspaceId}/connectors/${keyWc.id}/refresh`)).status, 400);
		assert.strictEqual((await call("bob", "PATCH", `/api/workspaces/${workspaceId}/connectors/${keyWc.id}/connection`, { enabled: false })).status, 400);

		// Missing or empty personal header values are rejected before connecting.
		assert.strictEqual((await call("bob", "POST", `/api/workspaces/${workspaceId}/connectors/${keyWc.id}/authenticate`, { headers: [] })).status, 400);
		assert.strictEqual(
			(await call("bob", "POST", `/api/workspaces/${workspaceId}/connectors/${keyWc.id}/authenticate`, {
				headers: [{ name: "X-Other", value: "v" }],
			})).status,
			400,
		);

		// Editor updates required header names (rejects empty list, accepts valid update).
		assert.strictEqual((await call("ana", "PATCH", `/api/workspaces/${workspaceId}/connectors/${keyWc.id}`, { headerNames: [] })).status, 400);
		const updatedHeaderNames = await call<{ connector: WorkspaceConnectorView }>("ana", "PATCH", `/api/workspaces/${workspaceId}/connectors/${keyWc.id}`, {
			headerNames: ["X-API-Key"],
		});
		assert.strictEqual(updatedHeaderNames.status, 200);

		// Bob connects with a valid key, then rotates it via PATCH /connection and resets a tool rule to default (null).
		const connected = await call<{ connector: WorkspaceConnectorView }>("bob", "POST", `/api/workspaces/${workspaceId}/connectors/${keyWc.id}/authenticate`, {
			headers: [{ name: "X-API-Key", value: "valid-key-one" }],
		});
		assert.strictEqual(connected.status, 200);

		const changed = await call<{ connector: WorkspaceConnectorView }>("bob", "PATCH", `/api/workspaces/${workspaceId}/connectors/${keyWc.id}/connection`, {
			headers: [{ name: "X-API-Key", value: "valid-key-two" }],
			rules: { create_ticket: "allow", unknown_tool: "off" },
		});
		assert.strictEqual(changed.status, 200, JSON.stringify(changed.body));
		assert.strictEqual(changed.body.connector.tools.find((t) => t.name === "create_ticket")?.rule, "allow");

		const resetRule = await call<{ connector: WorkspaceConnectorView }>("bob", "PATCH", `/api/workspaces/${workspaceId}/connectors/${keyWc.id}/connection`, {
			rules: { create_ticket: null },
		});
		assert.strictEqual(resetRule.status, 200);
		assert.strictEqual(resetRule.body.connector.tools.find((t) => t.name === "create_ticket")?.rule, "ask");

		// Refreshing tools succeeds and updates toolsCheckedAt.
		const refreshed = await call<{ connector: WorkspaceConnectorView }>("bob", "POST", `/api/workspaces/${workspaceId}/connectors/${keyWc.id}/refresh`);
		assert.strictEqual(refreshed.status, 200);
		assert.isAbove(refreshed.body.connector.tools.length, 0);

		// No-auth connector supports authenticate + refresh directly, refuses personal headers in PATCH /connection, and refuses unknown connector ids with 404.
		const openAdded = await call<{ connector: WorkspaceConnectorView }>("ana", "POST", `/api/workspaces/${workspaceId}/connectors`, {
			name: "Refreshable Open",
			url: `${serverBase}/open-shared/mcp`,
			auth: "none",
		});
		assert.strictEqual(openAdded.status, 201, JSON.stringify(openAdded.body));
		const openWc = openAdded.body.connector;
		assert.strictEqual((await call("bob", "POST", `/api/workspaces/${workspaceId}/connectors/${openWc.id}/authenticate`, {})).status, 200);
		assert.strictEqual((await call("bob", "POST", `/api/workspaces/${workspaceId}/connectors/${openWc.id}/refresh`)).status, 200);
		assert.strictEqual(
			(await call("bob", "PATCH", `/api/workspaces/${workspaceId}/connectors/${openWc.id}/connection`, {
				headers: [{ name: "X-API-Key", value: "ignored" }],
			})).status,
			400,
		);
		assert.strictEqual((await call("bob", "POST", `/api/workspaces/${workspaceId}/connectors/does-not-exist/refresh`)).status, 404);

		// Personal OAuth sign-in completion through WorkspaceConnectors.completeSignIn (shared = undefined) creates and refreshes personal connections.
		const personalAdd = await call<{ authorizeUrl: string }>("ana", "POST", "/api/connectors", {
			name: "Personal OAuth",
			url: `${serverBase}/oauth/mcp`,
			auth: "oauth",
		});
		assert.strictEqual(personalAdd.status, 200, JSON.stringify(personalAdd.body));
		const personalDone = await finishOAuth("ana", personalAdd.body.authorizeUrl, "ana-personal");
		assert.isUndefined(personalDone.workspaceId);
		const personalReauth = await call<{ authorizeUrl: string }>("ana", "POST", `/api/connectors/${personalDone.id}/sign-in`);
		assert.strictEqual(personalReauth.status, 200);
		const personalReauthDone = await finishOAuth("ana", personalReauth.body.authorizeUrl, "ana-personal-v2");
		assert.strictEqual(personalReauthDone.id, personalDone.id);
		assert.strictEqual((await call("ana", "DELETE", `/api/connectors/${personalDone.id}`)).status, 200);

		// Rejects unsafe URLs on add, handles template deletion mid-OAuth, and marks failed refreshes as error.
		assert.strictEqual(
			(await call("ana", "POST", `/api/workspaces/${workspaceId}/connectors`, { name: "Bad Scheme", url: "ftp://example.com/mcp", auth: "none" })).status,
			400,
		);
		const ephemeral = await call<{ connector: WorkspaceConnectorView }>("ana", "POST", `/api/workspaces/${workspaceId}/connectors`, {
			name: "Ephemeral OAuth",
			url: `${serverBase}/oauth-shared/mcp`,
			auth: "oauth",
		});
		assert.strictEqual(ephemeral.status, 201);
		const pendingSignIn = await call<{ authorizeUrl: string }>("bob", "POST", `/api/workspaces/${workspaceId}/connectors/${ephemeral.body.connector.id}/authenticate`, {});
		assert.strictEqual(pendingSignIn.status, 200);
		assert.strictEqual((await call("ana", "DELETE", `/api/workspaces/${workspaceId}/connectors/${ephemeral.body.connector.id}`)).status, 200);
		const removedMidSignIn = await finishOAuth("bob", pendingSignIn.body.authorizeUrl, "bob-gone").then(
			() => null,
			(error: unknown) => String(error),
		);
		assert.isNotNull(removedMidSignIn);

		// Stale toolsCheckedAt triggers background refresh on catalogFor without blocking.
		await database((sql) => sql`update mcp_connections set tools_checked_at = now() - interval '48 hours' where shared_connector_id = ${keyWc.id}`);
		const refreshedCatalog = await runPromise(WorkspaceConnectors.WorkspaceConnectors.use((s) => s.catalogFor(who.bob, workspaceId)));
		assert.isAbove(refreshedCatalog.tools.length, 0);

		assert.strictEqual((await call("ana", "DELETE", `/api/workspaces/${workspaceId}/connectors/${keyWc.id}`)).status, 200);
		assert.strictEqual((await call("ana", "DELETE", `/api/workspaces/${workspaceId}/connectors/${openWc.id}`)).status, 200);
	});
});
