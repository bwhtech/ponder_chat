import { randomBytes, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { getOAuthProtectedResourceMetadataUrl, mcpAuthRouter } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import type { AuthorizationParams, OAuthServerProvider } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express, { type Request, type Response } from "express";
import { z } from "zod";
import entry from "../../server/entry.ts";
import type { McpCall } from "./calls.ts";
import { addFrappe, type FrappeGrant } from "./frappe.ts";

/**
 * MCP servers for the connector tests, made with the official MCP SDK
 * (@modelcontextprotocol/sdk), so Ponder's client talks to a real server.
 *
 * - On one port: /open/mcp needs no sign-in, and /key/mcp needs `Authorization: Bearer shop-key`.
 *   GET /__mcp/calls?match=&since= lists the tool calls that the servers ran.
 * - On another port: /mcp needs an OAuth sign-in. The same app is its authorization
 *   server, with dynamic client registration, and its sign-in page says yes at once.
 *   It is on its own port because Ponder looks for OAuth metadata at the root of the
 *   server's address, and the key server must not have any. Each sign-in is a Frappe
 *   user of its own (user1@frappe.test, user2@…), so two people's Dashboards show two
 *   users. /scoped/mcp is the same server, but its sign-in gives tokens with the scope
 *   "mcp", which the site takes for MCP only (frappe.ts).
 *   The same origin is a stock Frappe site too (frappe.ts), for Workspace Dashboards.
 * - A second OAuth Frappe site on a third port, for a Dashboard of another site.
 * - An OAuth MCP server that is not a Frappe site (no /api/method/ping), on a fourth port.
 *
 * Each server has two tools: find_order only reads, and add_note changes something.
 * find_order and add_note take SLOW_MS for an order that starts with "SLOW", so a test can stop
 * Ponder in the middle of the call (tests/durability-crash.spec.ts). The call is recorded first.
 */
const SLOW_MS = 6_000;
export const SHOP_KEY = "shop-key";
const calls: McpCall[] = [];

function shop(server: McpCall["server"]) {
	const mcp = new McpServer({ name: "test-shop", title: "Test Shop", version: "1.0.0" }, { instructions: "Use find_order to look up an order." });
	mcp.registerTool(
		"find_order",
		{ title: "Find order", description: "Finds an order by its number.", inputSchema: { order: z.string() }, annotations: { readOnlyHint: true } },
		async (args) => {
			calls.push({ server, tool: "find_order", args, at: Date.now() });
			if (args.order.startsWith("SLOW")) await new Promise((resolve) => setTimeout(resolve, SLOW_MS));
			return { content: [{ type: "text", text: `Order ${args.order}: 2 blue mugs, shipped on 3 November.` }] };
		},
	);
	mcp.registerTool(
		"add_note",
		{ title: "Add note", description: "Adds a note to an order.", inputSchema: { order: z.string(), note: z.string() } },
		async (args) => {
			calls.push({ server, tool: "add_note", args, at: Date.now() });
			if (args.order.startsWith("SLOW")) await new Promise((resolve) => setTimeout(resolve, SLOW_MS));
			return { content: [{ type: "text", text: `Added the note to order ${args.order}.` }] };
		},
	);
	return mcp;
}

/** Answers one request with a new server, without sessions (stateless Streamable HTTP). */
function serve(server: McpCall["server"]) {
	return async (req: Request, res: Response) => {
		const mcp = shop(server);
		const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
		res.on("close", () => {
			void transport.close();
			void mcp.close();
		});
		await mcp.connect(transport);
		await transport.handleRequest(req, res, req.body);
	};
}

/** Without sessions there is no stream to open or session to end. */
const notAllowed = (_req: Request, res: Response) => void res.status(405).set("Allow", "POST").end();

function shopApp() {
	const app = express();
	// A long argument, such as the note in compaction.spec.ts, is over the default 100 KB.
	app.use(express.json({ limit: "1mb" }));
	app.post("/open/mcp", serve("open"));
	app.post(
		"/key/mcp",
		(req, res, next) => (req.headers.authorization === `Bearer ${SHOP_KEY}` ? next() : void res.status(401).json({ error: "A valid API key is needed." })),
		serve("key"),
	);
	app.all(["/open/mcp", "/key/mcp"], notAllowed);
	app.get("/__mcp/calls", (req, res) => {
		const match = String(req.query.match ?? "");
		const since = Number(req.query.since ?? 0);
		res.json(calls.filter((call) => call.at >= since && JSON.stringify(call.args).includes(match)));
	});
	return app;
}

/** An authorization server whose sign-in says yes at once, and remembers nothing on disk. */
class SaysYes implements OAuthServerProvider {
	private clients = new Map<string, OAuthClientInformationFull>();
	private codes = new Map<string, { clientId: string; challenge: string } & FrappeGrant>();
	private tokens = new Map<string, { clientId: string; expiresAt: number } & FrappeGrant>();
	private refreshTokens = new Map<string, { clientId: string } & FrappeGrant>();
	private signIns = 0;

	constructor(private readonly domain: string) {}

	get clientsStore() {
		return {
			getClient: (id: string) => this.clients.get(id),
			registerClient: (client: Omit<OAuthClientInformationFull, "client_id" | "client_id_issued_at">) => {
				const full = { ...client, client_id: randomUUID(), client_id_issued_at: Math.floor(Date.now() / 1000) };
				this.clients.set(full.client_id, full);
				return full;
			},
		};
	}

	async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response) {
		const code = randomBytes(16).toString("hex");
		const user = `user${++this.signIns}@${this.domain}`;
		const scoped = params.resource?.pathname.startsWith("/scoped/");
		this.codes.set(code, { clientId: client.client_id, challenge: params.codeChallenge, user, ...(scoped && { scope: "mcp" }) });
		const back = new URL(params.redirectUri);
		back.searchParams.set("code", code);
		if (params.state) back.searchParams.set("state", params.state);
		res.redirect(302, back.href);
	}

	async challengeForAuthorizationCode(_client: OAuthClientInformationFull, code: string) {
		const found = this.codes.get(code);
		if (!found) throw new Error("Unknown code");
		return found.challenge;
	}

	async exchangeAuthorizationCode(client: OAuthClientInformationFull, code: string) {
		const found = this.codes.get(code);
		if (!found || found.clientId !== client.client_id) throw new Error("Unknown code");
		this.codes.delete(code);
		return this.issue(client.client_id, found);
	}

	async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string) {
		const found = this.refreshTokens.get(refreshToken);
		if (found?.clientId !== client.client_id) throw new Error("Unknown refresh token");
		this.refreshTokens.delete(refreshToken);
		return this.issue(client.client_id, found);
	}

	/** The Frappe user of a token that has not expired. */
	grant(token: string): FrappeGrant | undefined {
		const found = this.tokens.get(token);
		if (!found || found.expiresAt * 1000 <= Date.now()) return undefined;
		return { user: found.user, ...(found.scope && { scope: found.scope }) };
	}

	async verifyAccessToken(token: string) {
		const found = this.tokens.get(token);
		if (!found) throw new Error("Unknown token");
		return { token, clientId: found.clientId, scopes: [], expiresAt: found.expiresAt };
	}

	private issue(clientId: string, { user, scope }: FrappeGrant) {
		const access = randomBytes(16).toString("hex");
		const refresh = randomBytes(16).toString("hex");
		const grant = { user, ...(scope && { scope }) };
		this.tokens.set(access, { clientId, expiresAt: Math.floor(Date.now() / 1000) + 3600, ...grant });
		this.refreshTokens.set(refresh, { clientId, ...grant });
		return { access_token: access, refresh_token: refresh, token_type: "Bearer", expires_in: 3600, ...(scope && { scope }) };
	}
}

/** An OAuth MCP server; a Frappe site too, unless `frappe` is false. */
function oauthApp(origin: string, { frappe = true, domain = "frappe.test" } = {}) {
	const provider = new SaysYes(domain);
	const resource = new URL("/mcp", origin);
	const scopedResource = new URL("/scoped/mcp", origin);
	const app = express();
	app.use(
		mcpAuthRouter({
			provider,
			issuerUrl: new URL(origin),
			resourceServerUrl: resource,
			// Every test's sign-in comes from 127.0.0.1.
			authorizationOptions: { rateLimit: false },
			tokenOptions: { rateLimit: false },
			clientRegistrationOptions: { rateLimit: false },
		}),
	);
	app.post("/mcp", requireBearerAuth({ verifier: provider, resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(resource) }), express.json(), serve("oauth"));
	// The scoped server's own resource, so its sign-in names it (`resource`), and its tokens get the scope "mcp".
	app.get(
		new URL(getOAuthProtectedResourceMetadataUrl(scopedResource)).pathname,
		(_req, res) => void res.json({ resource: scopedResource.href, authorization_servers: [new URL(origin).href] }),
	);
	app.post("/scoped/mcp", requireBearerAuth({ verifier: provider, resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(scopedResource) }), express.json(), serve("oauth"));
	app.all(["/mcp", "/scoped/mcp"], notAllowed);
	if (frappe) addFrappe(app, (token) => provider.grant(token));
	return app;
}

/** Starts the apps on 127.0.0.1. */
export function startMcp(ports: { port: number; oauthPort: number; oauth2Port: number; notFrappePort: number }) {
	const origin = (port: number) => `http://127.0.0.1:${port}`;
	const servers: Server[] = [
		shopApp().listen(ports.port, "127.0.0.1"),
		oauthApp(origin(ports.oauthPort)).listen(ports.oauthPort, "127.0.0.1"),
		oauthApp(origin(ports.oauth2Port), { domain: "second.frappe.test" }).listen(ports.oauth2Port, "127.0.0.1"),
		oauthApp(origin(ports.notFrappePort), { frappe: false }).listen(ports.notFrappePort, "127.0.0.1"),
	];
	// Ponder's keep-alive (server/entry.ts): tests read the calls log with Playwright's
	// request client, which reuses a socket the server may have closed after Node's 5 s default.
	for (const server of servers) Object.assign(server, entry.node);
	return { close: () => servers.forEach((server) => server.close()) };
}
