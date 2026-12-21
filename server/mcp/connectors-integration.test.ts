/**
 * Connectors (server/mcp/) against a small MCP server and OAuth server that the test starts
 * on 127.0.0.1: the URL guard, tool names, probing, a server with no sign-in, one with an
 * API key, OAuth with dynamic registration and with a person's own app, refresh one at a
 * time, refused tokens, and that one person can't use another's connection.
 *
 * Runs when TEST_DATABASE_URL is set (vitest.config.ts), in a schema of its own
 * (search_path) with a small `users` table for the connections to reference; the schema
 * is dropped at the end. The connector services run on a runtime of the test's own, with
 * private networks allowed for the test servers. The offline checks of mcp.check.ts; its
 * --live and --serve modes stay there.
 */
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { text as bodyText } from "node:stream/consumers";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, test } from "vitest";
import type { SignedInEnv } from "../auth.ts";
import * as PonderConfig from "../config.ts";
import * as NetGuard from "../net/NetGuard.ts";
import * as Database from "../runtime/Database.ts";
import { dispose } from "../runtime/runtime.ts";
import * as Secrets from "../secrets/Secrets.ts";
import { parseJson } from "../test-json.ts";
import { Catalog } from "./catalog.ts";
import * as ConnectorOAuth from "./ConnectorOAuth.ts";
import * as ConnectorStore from "./ConnectorStore.ts";
import type { Connection, Credentials } from "./ConnectorStore.ts";
import * as Connectors from "./Connectors.ts";
import { catalogFrom, type ConnectorChange, type NewConnector } from "./Connectors.ts";
import * as Mcp from "./layer.ts";
import * as McpClients from "./McpClients.ts";
import { probe as probeEffect } from "./probe.ts";
import { connectorsApi } from "./routes.ts";
import { MAX_RESULT_CHARS, modelToolName, resultText, slugFor, toToolInfo } from "./tools.ts";

const ORIGIN = "http://localhost:3500";
const run = Math.random().toString(36).slice(2, 10);
const schema = `test_mcp_${run}`;
const databaseUrl = process.env.TEST_DATABASE_URL;
const url = databaseUrl && `${databaseUrl}${databaseUrl.includes("?") ? "&" : "?"}options=${encodeURIComponent(`-csearch_path=${schema}`)}`;

// The connector services, with private networks allowed: the test servers are on 127.0.0.1,
// over http. The check of the guard itself builds its own NetGuard, with them refused.
const layer = Mcp.layer.pipe(
	Layer.provideMerge(Layer.mergeAll(Secrets.layer, NetGuard.layer)),
	Layer.provideMerge(Database.layer),
	Layer.provideMerge(
		PonderConfig.layerFromEnv({ ...(url ? { DATABASE_URL: url } : {}), BETTER_AUTH_SECRET: "a-test-secret-that-is-long-enough-for-hkdf", MCP_ALLOW_PRIVATE_NETWORKS: "1" }),
	),
);
const runtime = ManagedRuntime.make(layer);
const runPromise = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) => runtime.runPromise(effect);

// The connector services, on the test's runtime. A failure rejects with the error itself.
const connectors = <A, E>(use: (service: Connectors.Connectors["Service"]) => Effect.Effect<A, E>) => runPromise(Connectors.Connectors.use(use));
const store = <A, E>(use: (service: ConnectorStore.ConnectorStore["Service"]) => Effect.Effect<A, E>) => runPromise(ConnectorStore.ConnectorStore.use(use));
/** The test's own rows and tables, in its schema. */
const database = <A, E>(use: (sql: PgClient.PgClient) => Effect.Effect<A, E>) => runPromise(PgClient.PgClient.use(use));
const addConnector = (user: string, origin: string, input: NewConnector) => connectors((service) => service.addConnector(user, origin, input));
const changeConnector = (user: string, id: string, change: ConnectorChange) => connectors((service) => service.changeConnector(user, id, change));
const completeSignIn = (user: string, params: { state: string; code: string; issuer?: string }) => connectors((service) => service.completeSignIn(user, params));
const callConnectorTool = (id: string, tool: string, input: unknown, user: string, approved: boolean) =>
	connectors((service) => service.callConnectorTool(id, tool, input, user, approved));
const readConnectorSkill = (id: string, uri: string, file: string | undefined, user: string) => connectors((service) => service.readConnectorSkill(id, uri, file, user));
const connectorCatalogFor = (user: string) => connectors((service) => service.connectorCatalogFor(user));
const listConnectors = (user: string) => connectors((service) => service.listConnectors(user));
const removeConnector = (user: string, id: string) => connectors((service) => service.removeConnector(user, id));
const getConnection = async (id: string, user: string) => Option.getOrUndefined(await store((service) => service.getConnection(id, user)));
const readCredentials = (connection: Connection) => store((service) => service.readCredentials(connection));
const freshCredentials = (connection: Connection, credentials: Credentials) =>
	runPromise(ConnectorOAuth.ConnectorOAuth.use((oauth) => oauth.freshCredentials(connection, credentials)));
const forgetClient = (id: string) => runPromise(McpClients.McpClients.use((clients) => clients.forget(id)));
const probe = (address: string) => runPromise(probeEffect(address));

// The test servers: an MCP server at /open/mcp (no sign-in), /key/mcp (x-api-key) and
// /oauth/mcp (OAuth), and an authorization server at /as.

const mock = {
	accessTtl: 3600,
	refreshes: 0,
	clients: new Map<string, { secret?: string }>(),
	codes: new Map<string, { challenge: string; clientId: string; redirectUri: string }>(),
	access: new Set<string>(),
	refresh: new Map<string, string>(),
	revokeAll() {
		this.access.clear();
		this.refresh.clear();
	},
};
let base = "";

const TOOLS = [
	{
		name: "echo",
		title: "Echo",
		description: "Repeats the text.",
		inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
		annotations: { readOnlyHint: true },
	},
	{ name: "create_item", description: "Creates an item.", inputSchema: { type: "object", properties: { title: { type: "string" } } } },
	{ name: "big", description: "Returns a lot of text.", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
];

const sha256 = (text: string) => `sha256:${createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex")}`;

/** Mutable Frappe-style 2026-07-28 MCP skills fixture (resources/list intentionally empty). */
const mockSkills = {
	mainText: "---\nname: refunds\ndescription: Handle customer refunds.\n---\n\n# Refunds\n\nRead `references/policy.md` before issuing a refund.\n",
	refText: "# Refund Policy\n\nFull refund within 30 days.\n",
	reads: 0,
	entry() {
		const mainUri = "skill://frappe/refunds/SKILL.md";
		const refUri = "skill://frappe/refunds/references/policy.md";
		return {
			uri: mainUri,
			frontmatter: { name: "refunds", description: "Handle customer refunds." },
			resources: [
				{ uri: mainUri, digest: sha256(this.mainText), size: Buffer.byteLength(this.mainText, "utf8") },
				{ uri: refUri, digest: sha256(this.refText), size: Buffer.byteLength(this.refText, "utf8") },
			],
		};
	},
};

function rpcSkills(message: { id?: number | string; method: string; params?: Record<string, unknown> }) {
	const reply = (result: Record<string, unknown>) => ({
		jsonrpc: "2.0",
		id: message.id,
		result: {
			...result,
			resultType: "complete",
			_meta: { "io.modelcontextprotocol/serverInfo": { name: "frappe-site", version: "16.0.0" } },
		},
	});
	switch (message.method) {
		case "server/discover":
			return reply({
				supportedVersions: ["2026-07-28", "2025-11-25"],
				capabilities: { tools: {}, resources: {}, extensions: { "io.modelcontextprotocol/skills": { directoryRead: true } } },
				instructions: "Frappe site MCP.",
				ttlMs: 300_000,
				cacheScope: "private",
			});
		case "tools/list":
			return reply({ tools: [TOOLS[0]], ttlMs: 300_000, cacheScope: "private" });
		case "resources/list":
			return reply({ resources: [], ttlMs: 300_000, cacheScope: "private" });
		case "skills/list":
			return reply({ skills: [mockSkills.entry()], ttlMs: 300_000, cacheScope: "private" });
		case "skills/get":
			if (message.params?.uri === "skill://frappe/refunds/SKILL.md") return reply({ skill: mockSkills.entry(), ttlMs: 300_000, cacheScope: "private" });
			return { jsonrpc: "2.0", id: message.id, error: { code: -32602, message: "Unknown skill" } };
		case "resources/read": {
			mockSkills.reads++;
			if (message.params?.uri === "skill://frappe/refunds/SKILL.md") {
				return reply({ contents: [{ uri: "skill://frappe/refunds/SKILL.md", mimeType: "text/markdown", text: mockSkills.mainText }], ttlMs: 300_000, cacheScope: "private" });
			}
			if (message.params?.uri === "skill://frappe/refunds/references/policy.md") {
				return reply({
					contents: [{ uri: "skill://frappe/refunds/references/policy.md", mimeType: "text/markdown", text: mockSkills.refText }],
					ttlMs: 300_000,
					cacheScope: "private",
				});
			}
			return { jsonrpc: "2.0", id: message.id, error: { code: -32602, message: "Unknown resource" } };
		}
		default:
			return { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } };
	}
}

function rpc(message: { id?: number | string; method: string; params?: Record<string, unknown> }) {
	const reply = (result: unknown) => ({ jsonrpc: "2.0", id: message.id, result });
	switch (message.method) {
		case "initialize":
			return reply({
				protocolVersion: (message.params?.protocolVersion as string) ?? "2025-06-18",
				capabilities: { tools: {} },
				serverInfo: { name: "check-server", title: "Check Server", version: "1.0.0" },
				instructions: "Use echo to repeat text.",
			});
		case "ping":
			return reply({});
		case "tools/list":
			return reply({ tools: TOOLS });
		case "tools/call": {
			const args = (message.params?.arguments ?? {}) as Record<string, string>;
			const text = message.params?.name === "echo" ? args.text : message.params?.name === "big" ? "x".repeat(200_000) : `created ${args.title}`;
			return reply({ content: [{ type: "text", text }] });
		}
		default:
			return { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } };
	}
}

function send(response: ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}) {
	response.writeHead(status, { ...(body !== undefined && { "content-type": "application/json" }), ...headers });
	response.end(body === undefined ? undefined : JSON.stringify(body));
}

const s256 = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

function issueTokens(clientId: string) {
	const access = `at-${randomBytes(8).toString("hex")}`;
	const refresh = `rt-${randomBytes(8).toString("hex")}`;
	mock.access.add(access);
	mock.refresh.set(refresh, clientId);
	return { access_token: access, refresh_token: refresh, token_type: "Bearer", expires_in: mock.accessTtl };
}

async function handle(request: IncomingMessage, response: ServerResponse) {
	const url = new URL(request.url!, base);
	const path = url.pathname;
	const body = request.method === "POST" ? await bodyText(request) : "";

	if (path === "/.well-known/oauth-protected-resource/oauth/mcp") return send(response, 200, { resource: `${base}/oauth/mcp`, authorization_servers: [`${base}/as`] });
	if (path === "/.well-known/oauth-authorization-server/as")
		return send(response, 200, {
			issuer: `${base}/as`,
			authorization_endpoint: `${base}/as/authorize`,
			token_endpoint: `${base}/as/token`,
			registration_endpoint: `${base}/as/register`,
			response_types_supported: ["code"],
			grant_types_supported: ["authorization_code", "refresh_token"],
			code_challenge_methods_supported: ["S256"],
			token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
		});
	if (path === "/as/register") {
		const clientId = `dyn-${randomBytes(4).toString("hex")}`;
		mock.clients.set(clientId, {});
		return send(response, 201, { ...parseJson<Record<string, unknown>>(body), client_id: clientId, client_id_issued_at: Math.floor(Date.now() / 1000) });
	}
	if (path === "/as/authorize") {
		const q = url.searchParams;
		if (!mock.clients.has(q.get("client_id")!) || q.get("code_challenge_method") !== "S256") return send(response, 400, { error: "invalid_request" });
		const code = `code-${randomBytes(8).toString("hex")}`;
		mock.codes.set(code, { challenge: q.get("code_challenge")!, clientId: q.get("client_id")!, redirectUri: q.get("redirect_uri")! });
		const back = new URL(q.get("redirect_uri")!);
		back.search = new URLSearchParams({ code, state: q.get("state")!, iss: `${base}/as` }).toString();
		return send(response, 302, undefined, { location: back.toString() });
	}
	if (path === "/as/token") {
		const form = new URLSearchParams(body);
		const basic = request.headers.authorization?.startsWith("Basic ") ? Buffer.from(request.headers.authorization.slice(6), "base64").toString().split(":") : [];
		const clientId = decodeURIComponent(basic[0] ?? form.get("client_id") ?? "");
		const secret = basic[1] !== undefined ? decodeURIComponent(basic[1]) : form.get("client_secret");
		const client = mock.clients.get(clientId);
		if (!client || (client.secret && client.secret !== secret)) return send(response, 401, { error: "invalid_client" });
		if (form.get("grant_type") === "authorization_code") {
			const code = mock.codes.get(form.get("code")!);
			mock.codes.delete(form.get("code")!);
			if (!code || code.clientId !== clientId || s256(form.get("code_verifier") ?? "") !== code.challenge || code.redirectUri !== form.get("redirect_uri"))
				return send(response, 400, { error: "invalid_grant" });
			return send(response, 200, issueTokens(clientId));
		}
		if (form.get("grant_type") === "refresh_token") {
			const owner = mock.refresh.get(form.get("refresh_token")!);
			if (owner !== clientId) return send(response, 400, { error: "invalid_grant" });
			mock.refresh.delete(form.get("refresh_token")!);
			mock.refreshes++;
			return send(response, 200, issueTokens(clientId));
		}
		return send(response, 400, { error: "unsupported_grant_type" });
	}

	if (path === "/open/mcp" || path === "/key/mcp" || path === "/oauth/mcp" || path === "/skills/mcp") {
		if (path === "/key/mcp" && request.headers["x-api-key"] !== "right-key") return send(response, 401, { error: "missing key" });
		if (path === "/oauth/mcp" && !mock.access.has(request.headers.authorization?.replace(/^Bearer /, "") ?? ""))
			return send(response, 401, { error: "unauthorized" }, { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/oauth/mcp"` });
		if (request.method === "DELETE") return send(response, 200);
		if (request.method !== "POST") return send(response, 405);
		const message = parseJson<Parameters<typeof rpc>[0]>(body);
		if (message.id === undefined) return send(response, 202);
		return send(response, 200, path === "/skills/mcp" ? rpcSkills(message) : rpc(message));
	}
	return send(response, 404, { error: "not found" });
}

const server = createServer((request, response) => void handle(request, response).catch((error) => send(response, 500, { error: String(error) })));

// Two test people.
const people = [`check-${randomUUID()}`, `check-${randomUUID()}`] as const;
const [alice, bob] = people;

describe.skipIf(!databaseUrl)("connectors against test MCP and OAuth servers", () => {
	beforeAll(async () => {
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		await database((sql) => sql`create schema ${sql.literal(schema)}`);
		// The part of `users` that the connections reference.
		await database((sql) => sql`create table users (id text primary key, name text not null, email text not null, "emailVerified" boolean not null default true)`);
		await store((service) => service.migrate);
		for (const id of people) await database((sql) => sql`insert into users (id, name, email, "emailVerified") values (${id}, 'Connector check', ${`${id}@example.invalid`}, true)`);
	});

	afterAll(async () => {
		await database((sql) => sql`drop schema if exists ${sql.literal(schema)} cascade`);
		server.close();
		await runtime.dispose();
		// The connectors routes' rate limit runs on the app's runtime (rate-limit.ts).
		await dispose();
	});

	test("a sealed value copied to another row does not decrypt", async () => {
		const sealed = await runPromise(Secrets.Secrets.use((secrets) => secrets.seal("mcp_connections:a:credentials", "secret")));
		assert.equal(await runPromise(Secrets.Secrets.use((secrets) => secrets.unseal("mcp_connections:a:credentials", sealed))), "secret");
		await assert.rejects(runPromise(Secrets.Secrets.use((secrets) => secrets.unseal("mcp_connections:b:credentials", sealed))), Secrets.UnreadableSecret);
	});

	test("private addresses and plain http are refused", async () => {
		// A guard as production has it: MCP_ALLOW_PRIVATE_NETWORKS not set.
		const strict = NetGuard.layer.pipe(Layer.provide(PonderConfig.layerFromEnv({})));
		const checked = NetGuard.NetGuard.use((guard) =>
			Effect.promise(async () => {
				for (const address of ["https://127.0.0.1/mcp", "https://10.0.0.5/mcp", "https://100.100.1.1/mcp", "https://[::1]/mcp", "https://localhost/mcp", "http://example.com/mcp"])
					assert.ok(Option.isSome(guard.mcpUrlProblem(address)), address);
				assert.deepEqual(guard.mcpUrlProblem("https://mcp.example.com/mcp"), Option.none());
				await assert.rejects(guard.fetch(`${base}/open/mcp`), "plain http to 127.0.0.1 was allowed");
				await assert.rejects(guard.fetch("https://127.0.0.1/"), "127.0.0.1 was allowed");
			}),
		);
		await Effect.runPromise(Effect.provide(checked, strict));
	});

	// The rest talks to the test servers on 127.0.0.1.

	test("tool names are unique, short and safe", async () => {
		assert.equal(modelToolName("linear", "create_issue"), "linear__create_issue");
		assert.equal(modelToolName("notion", "notion-search.v2"), "notion__notion-search_v2");
		const long = modelToolName("server", "a".repeat(100));
		assert.ok(long.length <= 64 && /^[a-zA-Z0-9_-]+$/.test(long));
		assert.notEqual(long, modelToolName("server", `${"a".repeat(99)}b`));
		assert.equal(slugFor("Linear", new Set()), "linear");
		assert.equal(slugFor("Linear", new Set(["linear"])), "linear_2");
		assert.equal(slugFor("BWH HQ (Frappe)!", new Set()), "bwh_hq_frappe");
		assert.equal(slugFor("🙂", new Set()), "mcp");
	});

	test("a long result is cut", async () => {
		const { text } = resultText({ content: [{ type: "text", text: "x".repeat(MAX_RESULT_CHARS * 2) }] });
		assert.ok(text.length < MAX_RESULT_CHARS + 200 && text.includes("[Cut:"));
	});

	test("probe tells no sign-in, a key and OAuth apart", async () => {
		assert.deepEqual(await probe(`${base}/open/mcp`), {
			ok: true,
			transport: "http",
			auth: "none",
			name: "Check Server",
			message: "No sign-in needed. Anyone with the address can use this server.",
		});
		const key = await probe(`${base}/key/mcp`);
		assert.ok(key.ok && key.auth === "headers", JSON.stringify(key));
		const oauth = await probe(`${base}/oauth/mcp`);
		assert.ok(oauth.ok && oauth.auth === "oauth", JSON.stringify(oauth));
		const missing = await probe(`${base}/nothing`);
		assert.equal(missing.ok, false);
	});

	test("probe says it could not check the sign-in when no metadata address answers", async () => {
		// A server that asks for a sign-in, then drops the connection on every other request:
		// that is a server it could not check, not a server that wants a key.
		const flaky = createServer((request, response) => {
			if (request.method === "POST" && request.url === "/mcp") return send(response, 401, { error: "unauthorized" });
			request.socket.destroy();
		});
		await new Promise<void>((resolve) => flaky.listen(0, "127.0.0.1", resolve));
		try {
			const probed = await probe(`http://127.0.0.1:${(flaky.address() as AddressInfo).port}/mcp`);
			assert.deepEqual(probed, { ok: false, message: "Could not reach the server to check how it signs in. Try again." });
		} finally {
			flaky.close();
		}
	});

	test("a connectors request whose body is not JSON is a 400 that says so", async () => {
		const app = new Hono<SignedInEnv>()
			.use(async (c, next) => {
				c.set("user", { id: alice } as SignedInEnv["Variables"]["user"]);
				await next();
			})
			.route("/", connectorsApi);
		const response = await app.request("/probe", { method: "POST", headers: { "content-type": "application/json" }, body: "{not json" });
		assert.equal(response.status, 400);
		assert.deepEqual(await response.json(), { error: "The request body is not valid JSON." });
	});

	let openId = "";
	test("a server with no sign-in: add, list tools, call", async () => {
		const added = await addConnector(alice, ORIGIN, { name: "Check Open", url: `${base}/open/mcp`, transport: "http", auth: "none", headers: [] });
		assert.ok("connector" in added);
		openId = added.connector.id;
		assert.deepEqual(
			added.connector.tools.map((tool) => [tool.modelName, tool.rule]),
			[
				["check_open__echo", "allow"],
				["check_open__create_item", "ask"],
				["check_open__big", "allow"],
			],
		);
		assert.equal(await callConnectorTool(openId, "echo", { text: "hello" }, alice, false), "hello");
		const big = await callConnectorTool(openId, "big", {}, alice, false);
		assert.ok(big.length < MAX_RESULT_CHARS + 200);
		await assert.rejects(addConnector(alice, ORIGIN, { name: "Again", url: `${base}/open/mcp`, transport: "http", auth: "none", headers: [] }), /already have/);
	});

	test("the catalog stays within its limits, with the tools that are off counted", async () => {
		const title = "T".repeat(11_000);
		// Each tool on takes about 7,000 characters, so 300 of them pass the 2 MB limit.
		const schema = { type: "object", properties: { note: { type: "string", description: "n".repeat(5_000) } } };
		const listed = (name: string) => ({ name, title, description: "x".repeat(2_000), inputSchema: schema, readOnly: true, destructive: false });
		const off = Array.from({ length: 700 }, (_, i) => listed(`off_${i}`));
		const big = {
			id: "limits",
			userId: alice,
			name: "Big",
			slug: "big",
			url: "https://big.example/mcp",
			transport: "http",
			auth: "none",
			status: "connected",
			enabled: true,
			headerNames: [],
			oauthClientId: null,
			expiresAt: null,
			serverInfo: null,
			toolsCheckedAt: new Date(),
			lastError: null,
			lastUsedAt: null,
			createdAt: new Date(),
			updatedAt: new Date(),
			sealed: null,
			tools: [...off, ...Array.from({ length: 300 }, (_, i) => listed(`on_${i}`))],
			toolRules: Object.fromEntries(off.map((tool) => [tool.name, "off"])),
		} as unknown as Connection;
		const catalog = catalogFrom([big]);
		// The tools that are off: names only, at most 500, in at most 100,000 characters.
		assert.ok(catalog.off!.length <= 500 && JSON.stringify(catalog.off).length <= 100_000, String(JSON.stringify(catalog.off).length));
		assert.ok(catalog.off!.every((tool) => Object.keys(tool).join() === "name"));
		// The whole catalog, off names included, stays near 2,000,000 characters.
		assert.ok(JSON.stringify(catalog).length < 2_010_000, String(JSON.stringify(catalog).length));
		assert.ok(catalog.tools.length > 0 && catalog.leftOut > 0);
		// 200 tools that are off with 11,000-character titles add little.
		const onlyOff = catalogFrom([{ ...big, tools: off.slice(0, 200) } as Connection]);
		assert.ok(JSON.stringify(onlyOff).length < 20_000, String(JSON.stringify(onlyOff).length));
		// The boundary: 499 and 500 tools that are off are all named; of 501, 500 are.
		for (const [count, named] of [
			[499, 499],
			[500, 500],
			[501, 500],
		] as const) {
			const short = Array.from({ length: count }, (_, i) => ({ ...listed(`off_${i}`), title: "Off", description: "" }));
			const offCatalog = catalogFrom([{ ...big, tools: short, toolRules: Object.fromEntries(short.map((tool) => [tool.name, "off"])) } as Connection]);
			assert.equal(offCatalog.off!.length, named, `${count} tools that are off`);
		}
	});

	test("a server's title with a long run of combining marks can't hold up a search", async () => {
		// One read-only tool named x, whose title is a letter and 100,000 marks. NFC sorts a
		// run of marks in time that grows with its square: this took 12.8 s before.
		const title = `a${"\u0301".repeat(50_000)}${"\u0323".repeat(50_000)}`;
		const info = toToolInfo({ name: "x", title, description: "", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } });
		assert.ok((info.title ?? "").length <= 200, "a listed tool keeps at most 200 characters of its title");
		const connection = {
			id: "marks",
			userId: alice,
			name: "Marks",
			slug: "marks",
			url: "https://marks.example/mcp",
			transport: "http",
			auth: "none",
			status: "connected",
			enabled: true,
			headerNames: [],
			oauthClientId: null,
			expiresAt: null,
			serverInfo: { title },
			toolsCheckedAt: new Date(),
			lastError: null,
			lastUsedAt: null,
			createdAt: new Date(),
			updatedAt: new Date(),
			sealed: null,
			toolRules: {},
			// A tool list saved before titles were cut: the catalog cuts it too.
			tools: [info, { ...info, name: "y", title }],
		} as unknown as Connection;
		const started = performance.now();
		const catalog = catalogFrom([connection]);
		new Catalog(catalog).search("z0 z1 z2 z3 z4 z5 z6 z7 z8 z9 z10 z11 z12 z13 z14 z15");
		const took = performance.now() - started;
		assert.ok(took < 1_000, `took ${Math.round(took)} ms`);
		assert.ok(catalog.tools.every((tool) => (tool.title ?? "").length <= 200) && (catalog.connectors[0]!.server ?? "").length <= 200);
	});

	test("the catalog: rules decide which tools are in it and which ask first", async () => {
		await changeConnector(alice, openId, { rules: { big: "off" } });
		const catalog = await connectorCatalogFor(alice);
		assert.deepEqual(
			catalog.tools.map((tool) => [tool.name, tool.ask]),
			[
				["check_open__create_item", true],
				["check_open__echo", false],
			],
		);
		assert.deepEqual(catalog.connectors, [{ slug: "check_open", name: "Check Open", server: "Check Server", notes: "Use echo to repeat text.", tools: 2 }]);
		// A tool that is off is named, so a call to it says so, but it has no schema and never runs.
		assert.deepEqual(catalog.off, [{ name: "check_open__big" }]);
		assert.match(await callConnectorTool(openId, "big", {}, alice, false), /turned .* off/);
		// A tool on "Ask first" runs only when the call says the person approved it.
		assert.match(await callConnectorTool(openId, "create_item", { title: "x" }, alice, false), /did not approve this call, so it did not run/);
		assert.equal(await callConnectorTool(openId, "create_item", { title: "x" }, alice, true), "created x");
		assert.match(await callConnectorTool(openId, "no_such_tool", {}, alice, true), /has no tool named no_such_tool/);
		await changeConnector(alice, openId, { rules: { big: null }, enabled: false });
		assert.deepEqual(await connectorCatalogFor(alice), { tools: [], connectors: [], leftOut: 0, off: [] });
		await changeConnector(alice, openId, { enabled: true });
	});

	test("a server with an API key: a wrong key fails, the right one works", async () => {
		await assert.rejects(
			addConnector(alice, ORIGIN, { name: "Check Key", url: `${base}/key/mcp`, transport: "http", auth: "headers", headers: [{ name: "x-api-key", value: "wrong" }] }),
		);
		await assert.rejects(
			addConnector(alice, ORIGIN, { name: "Check Key", url: `${base}/key/mcp`, transport: "http", auth: "headers", headers: [{ name: "Host", value: "x" }] }),
			/sets the Host header/,
		);
		const added = await addConnector(alice, ORIGIN, {
			name: "Check Key",
			url: `${base}/key/mcp`,
			transport: "http",
			auth: "headers",
			headers: [{ name: "x-api-key", value: "right-key" }],
		});
		assert.ok("connector" in added);
		assert.deepEqual(added.connector.headerNames, ["x-api-key"]);
		assert.ok(!JSON.stringify(await listConnectors(alice)).includes("right-key"), "the key reached the page");
		assert.equal(await callConnectorTool(added.connector.id, "echo", { text: "keyed" }, alice, false), "keyed");
	});

	async function signIn(user: string, input: { name: string; clientId?: string; clientSecret?: string }, query = "") {
		const started = await addConnector(user, ORIGIN, { ...input, url: `${base}/oauth/mcp${query}`, transport: "http", auth: "oauth", headers: [] });
		assert.ok("authorizeUrl" in started);
		const response = await fetch(started.authorizeUrl, { redirect: "manual" });
		const back = new URL(response.headers.get("location")!);
		assert.equal(`${back.origin}${back.pathname}`, `${ORIGIN}/oauth/mcp/callback`);
		const params = { state: back.searchParams.get("state")!, code: back.searchParams.get("code")!, issuer: back.searchParams.get("iss")! };
		return { params, ...(await completeSignIn(user, params)) };
	}

	let oauthId = "";
	test("OAuth with dynamic registration: sign in, call, and the state works once", async () => {
		const { id, params } = await signIn(alice, { name: "Check OAuth" });
		oauthId = id;
		const connection = (await getConnection(id, alice))!;
		assert.equal(connection.status, "connected");
		assert.equal(connection.tools.length, 3);
		assert.ok((await readCredentials(connection)).client?.client_id.startsWith("dyn-"));
		assert.equal(await callConnectorTool(id, "echo", { text: "signed in" }, alice, false), "signed in");
		await assert.rejects(completeSignIn(alice, params), /expired or was used/);
	});

	test("someone else's sign-in state does not work", async () => {
		const started = await addConnector(alice, ORIGIN, { name: "Check OAuth 2", url: `${base}/oauth/mcp?second`, transport: "http", auth: "oauth", headers: [] });
		assert.ok("authorizeUrl" in started);
		const back = new URL((await fetch(started.authorizeUrl, { redirect: "manual" })).headers.get("location")!);
		await assert.rejects(completeSignIn(bob, { state: back.searchParams.get("state")!, code: back.searchParams.get("code")! }), /expired or was used/);
	});

	test("a token about to expire is refreshed once, even by two calls at the same time", async () => {
		mock.accessTtl = 30;
		const { id } = await signIn(bob, { name: "Check Refresh" });
		const connection = (await getConnection(id, bob))!;
		const before = mock.refreshes;
		const [first, second] = await Promise.all([readCredentials(connection), readCredentials(connection)]);
		const [one, two] = await Promise.all([freshCredentials(connection, first), freshCredentials(connection, second)]);
		assert.equal(mock.refreshes, before + 1);
		assert.equal(one.tokens?.access_token, two.tokens?.access_token);
		assert.equal((await readCredentials((await getConnection(id, bob))!)).tokens?.access_token, one.tokens?.access_token, "the new token was not saved");
		mock.accessTtl = 3600;
		await forgetClient(id);
		assert.equal(await callConnectorTool(id, "echo", { text: "refreshed" }, bob, false), "refreshed");
	});

	test("refused tokens: the connection needs a new sign-in, and the model is told", async () => {
		mock.revokeAll();
		await forgetClient(oauthId);
		const text = await callConnectorTool(oauthId, "echo", { text: "x" }, alice, false);
		assert.match(text, /sign in again/);
		assert.equal((await getConnection(oauthId, alice))!.status, "needs_sign_in");
		const catalog = await connectorCatalogFor(alice);
		assert.equal(catalog.tools.filter((tool) => tool.connectionId === oauthId).length, 0);
		assert.ok(catalog.connectors.some((connector) => connector.slug === "check_oauth" && connector.unavailable === "sign-in" && connector.tools === 0));
	});

	test("OAuth with the person's own app and secret", async () => {
		mock.clients.set("own-app", { secret: "own-secret" });
		const { id } = await signIn(bob, { name: "Check Own App", clientId: "own-app", clientSecret: "own-secret" }, "?own");
		const connection = (await getConnection(id, bob))!;
		assert.equal(connection.oauthClientId, "own-app");
		assert.equal(await callConnectorTool(id, "echo", { text: "own app" }, bob, false), "own app");
	});

	test("one person can't read, call, change or remove another's connection", async () => {
		assert.equal(await getConnection(openId, bob), undefined);
		assert.equal(await callConnectorTool(openId, "echo", { text: "x" }, bob, false), "This connector was removed.");
		await assert.rejects(changeConnector(bob, openId, { enabled: false }), /not found/);
		assert.equal(await removeConnector(bob, openId), false);
		assert.ok((await listConnectors(bob)).every((connector) => !connector.url.includes("/open/")));
		assert.equal(await removeConnector(alice, openId), true);
	});

	test("SEP-2640 MCP skills: discovers manifests lazily, reads verified SKILL.md and supporting files, and refreshes stale digests", async () => {
		mockSkills.reads = 0;
		const added = await addConnector(alice, ORIGIN, { name: "Frappe Site", url: `${base}/skills/mcp`, transport: "http", auth: "none", headers: [] });
		assert.ok("connector" in added);
		const { connector } = added;
		// Lazy retrieval: connecting discovers manifests via skills/list without calling resources/read.
		assert.equal(mockSkills.reads, 0);
		assert.deepEqual(connector.skills, [
			{
				name: "refunds",
				description: "Handle customer refunds.",
				uri: "skill://frappe/refunds/SKILL.md",
				files: ["references/policy.md"],
				modelName: "frappe_site/refunds",
			},
		]);
		const catalog = await connectorCatalogFor(alice);
		assert.ok(catalog.skills?.some((skill) => skill.id === "frappe_site/refunds" && skill.files.includes("references/policy.md")));

		const loaded = await readConnectorSkill(connector.id, "skill://frappe/refunds/SKILL.md", undefined, alice);
		assert.match(loaded, /<connector-skill connector="frappe_site" skill="frappe_site\/refunds">/);
		assert.match(loaded, /# Refunds/);
		assert.match(loaded, /references\/policy\.md/);

		const ref = await readConnectorSkill(connector.id, "skill://frappe/refunds/SKILL.md", "references/policy.md", alice);
		assert.match(ref, /<connector-skill-file connector="frappe_site" skill="frappe_site\/refunds" file="references\/policy\.md">/);
		assert.match(ref, /Full refund within 30 days\./);

		// When the server updates the file on a fresh session, digest verification fails against the stored manifest,
		// triggers a skills/get refresh, persists the fresh manifest, and re-verifies.
		mockSkills.refText = "# Refund Policy\n\nFull refund within 60 days.\n";
		await forgetClient(connector.id);
		const refreshedRef = await readConnectorSkill(connector.id, "skill://frappe/refunds/SKILL.md", "references/policy.md", alice);
		assert.match(refreshedRef, /Full refund within 60 days\./);
		const updated = (await getConnection(connector.id, alice))!;
		assert.deepEqual(updated.skills[0]!.resources, mockSkills.entry().resources);

		assert.equal(await removeConnector(alice, connector.id), true);
	});
});
