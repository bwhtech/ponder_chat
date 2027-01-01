/**
 * HTTP integration tests for /mcp, /.well-known/oauth-*, /api/oauth/*, and POST /api/auth/oauth2/consent
 * through the real Hono app (server/app.ts) and @modelcontextprotocol/server (createMcpHandler + McpServer).
 * Covers transport host/origin security, 403 insufficient_scope step-up, fail-closed consent gating,
 * MCP audit source attribution (via: "mcp" + clientId), privacy isolation, and bulk org-admin mutations.
 */
import * as PgClient from "@effect/sql-pg/PgClient";
import { afterAll, afterEach, assert, describe, it } from "@effect/vitest";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import * as AdminActions from "../admin/AdminActions.ts";
import * as AdminEvents from "../admin/AdminEvents.ts";
import * as AdminReports from "../admin/AdminReports.ts";
import app from "../app.ts";
import * as Auth from "../auth/Auth.ts";
import { protectedResourceMetadataResponse } from "../auth/oauth-mcp.ts";
import * as Branding from "../branding/Branding.ts";
import * as PonderConfig from "../config.ts";
import * as RateLimits from "../limits/RateLimits.ts";
import * as Models from "../models/Models.ts";
import * as Accounts from "../people/Accounts.ts";
import type { runtime } from "../runtime/runtime.ts";
import * as Settings from "../settings/Settings.ts";
import * as Skills from "../skills.ts";
import * as Teams from "../teams/Teams.ts";
import { expected } from "../test-json.ts";
import * as AdminWorkspaces from "../workspaces/admin.ts";

const RUNTIME = Symbol.for("ponder.runtime");
let installed: ReturnType<typeof runtime> | undefined;

const stub = <I, S>(tag: Context.Key<I, S>, impl: Partial<S>) => Layer.succeed(tag, expected<S>(impl));

const SETTINGS: Settings.AppSettings = {
	defaultDailyCredits: 100,
	creditsPerUsd: 1000,
	pdfTextOnServer: true,
	compactionModel: Settings.DEFAULT_COMPACTION_MODEL,
	titleModel: Settings.DEFAULT_TITLE_MODEL,
	suggestionsModel: Settings.DEFAULT_SUGGESTIONS_MODEL,
	suggestionsUseChatModel: false,
	autoCostTier: "medium",
	schedulesEnabled: true,
	maxSchedulesPerUser: 10,
	timezone: Settings.DEFAULT_TIMEZONE,
	orgDailyCredits: null,
	maxFileMb: 10,
	maxDocumentMb: 10,
};

type TokenConfig = { ok: false; status?: number } | { ok: true; userId: string; clientId?: string; scopes: string[] };

type HarnessOptions = {
	token?: TokenConfig;
	sessionUser?: { id: string; email: string; name: string } | null;
	authoritativeSessionUser?: { id: string; email: string; name: string } | null;
	account?: Option.Option<Accounts.AccountStatus>;
	teamScope?: Option.Option<Teams.AdminScope>;
	rateLimitWait?: number;
	appName?: string;
	inspected?: Option.Option<Auth.InspectedOAuthQuery>;
	consents?: Auth.OAuthConsentSummary[];
	revokeResult?: boolean;
};

function install(options: HarnessOptions = {}) {
	const account = options.account ?? Option.some<Accounts.AccountStatus>({ id: "admin-1", email: "boss@acme.test", name: "Boss", role: "admin", banned: false });
	const teamScope = options.teamScope ?? Option.none<Teams.AdminScope>();
	const appName = options.appName ?? "Acme Chat";
	const events: { event: AdminEvents.AdminEvent; source: AdminEvents.EventSource | null }[] = [];
	const creditUpdates: { id: string; credits: number | null }[] = [];
	const teamMemberChanges: { teamId: string; userId: string; role: string }[] = [];
	const settingCalls: string[] = [];

	const authSession = (user: { id: string; email: string; name: string } | null | undefined) =>
		Effect.succeed(user ? Option.some(expected<Auth.Session>({ user, session: { id: "s1" } })) : Option.none());

	const authoritativeUser = options.authoritativeSessionUser !== undefined ? options.authoritativeSessionUser : options.sessionUser;

	const sqlStub = Object.assign(() => Effect.succeed([{ default_daily_credits: SETTINGS.defaultDailyCredits, credits_per_usd: SETTINGS.creditsPerUsd }]), {
		withTransaction: <A, E, R>(effect: Effect.Effect<A, E, R>) => effect,
	}) as unknown as PgClient.PgClient;

	const merged = Layer.mergeAll(
		Layer.succeed(PgClient.PgClient, sqlStub),
		stub(PonderConfig.PonderConfig, { hosts: ["chat.acme.test"], embedHost: Option.none() }),
		stub(Branding.Branding, { appName: Effect.succeed(appName) }),
		stub(RateLimits.RateLimits, { take: () => Effect.succeed(options.rateLimitWait ?? 0) }),
		stub(Models.Models, {
			privateModels: Effect.succeed([{ id: "openai/gpt-5-mini", name: "GPT-5 Mini", provider: "openai", description: "Fast", readsPdf: false }]),
		}),
		stub(Accounts.Accounts, {
			statusOf: () => Effect.succeed(account),
			isAdmin: () => Effect.succeed(Option.isSome(account) && account.value.role === "admin"),
		}),
		stub(Teams.Teams, {
			adminScope: () => Effect.succeed(teamScope),
			list: () => Effect.succeed([{ id: "t1", name: "Ops", description: "", memberCount: 3, adminCount: 1, inviteCount: 1, archived: false }]),
			setMember: (_actor, teamId, userId, role) => {
				if (userId === "missing") return Effect.fail(new Teams.TeamRefused({ reason: "no-account" }));
				teamMemberChanges.push({ teamId, userId, role });
				return Effect.succeed(null);
			},
		}),
		stub(Auth.Auth, {
			session: () => authSession(options.sessionUser),
			getSession: () => authSession(authoritativeUser),
			handler: () => Effect.succeed(Response.json({ redirect: true, url: "http://127.0.0.1:9999/cb?code=abc" })),
			oauthMetadata: (req) => Effect.succeed(protectedResourceMetadataResponse("https://chat.acme.test", req.method)),
			verifyMcpRequest: (req) => {
				const cfg = options.token;
				if (!cfg || !cfg.ok) {
					const status = cfg ? (cfg.status ?? 401) : 401;
					return Effect.succeed({
						ok: false as const,
						response: new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Unauthorized" }, id: null }), {
							status,
							headers: {
								"Content-Type": "application/json",
								"WWW-Authenticate": 'Bearer resource_metadata="https://chat.acme.test/.well-known/oauth-protected-resource/mcp"',
							},
						}),
					});
				}
				return Effect.succeed({
					ok: true as const,
					claims: {
						userId: cfg.userId,
						clientId: cfg.clientId ?? "claude-code",
						scopes: new Set(cfg.scopes),
						token: req.headers.get("authorization")?.slice(7) ?? "tok",
					},
				});
			},
			inspectOAuthQuery: () =>
				Effect.succeed(
					options.inspected ??
						Option.some({
							clientId: "claude-code",
							clientName: "Claude Code",
							clientUri: "https://claude.ai",
							redirectUri: "http://127.0.0.1:51234/callback",
							scopes: ["openid", "offline_access", "mcp:read", "mcp:write"],
							resources: ["https://chat.acme.test/mcp"],
						}),
				),
			listOAuthConsents: () => Effect.succeed(options.consents ?? []),
			revokeOAuthConsent: () => Effect.succeed(options.revokeResult ?? true),
		}),
		stub(Settings.Settings, { get: Effect.succeed(SETTINGS) }),
		stub(AdminEvents.AdminEvents, {
			record: (event) =>
				Effect.gen(function* () {
					const source = yield* AdminEvents.EventSourceRef;
					events.push({ event, source });
				}),
		}),
		stub(AdminReports.AdminReports, {
			summary: Effect.succeed({ pendingRequests: 2, invited: 5 }),
			people: Effect.succeed([]),
			requests: Effect.succeed({ pending: [], decided: [] }),
			activity: () => Effect.succeed({ events: [], next: null, person: null }),
		}),
		stub(AdminWorkspaces.AdminWorkspaces, {
			report: Effect.succeed({
				org: [],
				private: { workspaces: 4, documents: { reading: 0, ready: 10, failed: 0 }, costUsd: 0.12, errors: [], dashboardCount: 1 },
			}),
		}),
		stub(AdminActions.AdminActions, {
			settings: Effect.succeed({
				...SETTINGS,
				admins: [{ id: "admin-1", name: "Boss", email: "boss@acme.test" }],
				openRouterKey: { source: "settings", hint: "sk-...1234", unreadable: false, updatedAt: null, updatedBy: null },
				models: [{ id: "openai/gpt-5-mini", name: "GPT-5 Mini" }],
			}),
			setDailyCredits: (_actor, id, credits) => {
				if (id === "ghost") return Effect.fail(new AdminActions.NoOne());
				creditUpdates.push({ id, credits });
				return Effect.void;
			},
			setTimezone: (_actor, tz) => {
				settingCalls.push(`timezone:${tz}`);
				return Effect.succeed({ ...SETTINGS, timezone: tz });
			},
			setAppName: (_actor, name) => {
				settingCalls.push(`appName:${name}`);
				return Effect.succeed(name);
			},
			tools: Effect.succeed([]),
		}),
		stub(Skills.Skills, {
			list: Effect.succeed([]),
			get: () => Effect.succeed(Option.none()),
			save: (input) =>
				Effect.succeed({
					ok: true as const,
					skill: {
						id: 9,
						name: input.name,
						description: input.description,
						automatic: input.automatic,
						enabled: input.enabled,
						body: input.body,
						source: "---",
						updatedAt: "2026-12-01T00:00:00.000Z",
						updatedBy: "Boss",
					},
				}),
		}),
	);

	const built = ManagedRuntime.make(merged) as unknown as ReturnType<typeof runtime>;
	installed = built;
	(globalThis as Record<PropertyKey, unknown>)[RUNTIME] = built;
	return { events, creditUpdates, teamMemberChanges, settingCalls };
}

afterEach(async () => {
	await installed?.dispose();
	installed = undefined;
	delete (globalThis as Record<PropertyKey, unknown>)[RUNTIME];
});
afterAll(() => {
	delete (globalThis as Record<PropertyKey, unknown>)[RUNTIME];
});

async function mcpRpc(method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}, url = "https://chat.acme.test/mcp") {
	const response = await app.request(url, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Accept: "application/json, text/event-stream",
			Authorization: "Bearer valid-jwt",
			...headers,
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
	});
	const text = await response.text();
	const json = text.startsWith("event:")
		? JSON.parse(
				text
					.split("\n")
					.find((line) => line.startsWith("data:"))
					?.slice(5)
					.trim() ?? "{}",
			)
		: JSON.parse(text);
	return { status: response.status, headers: response.headers, body: json as Record<string, unknown> };
}

describe("MCP server & OAuth routes", () => {
	it("validates Host and Origin headers on /mcp before authentication", async () => {
		install({ token: { ok: true, userId: "admin-1", scopes: ["mcp:read"] } });

		// Unknown Host -> 400.
		const badHost = await mcpRpc("tools/list", {}, { Host: "evil.example" }, "https://evil.example/mcp");
		assert.strictEqual(badHost.status, 400);

		// Present untrusted Origin -> 403.
		const badOrigin = await mcpRpc("tools/list", {}, { Origin: "https://attacker.example" });
		assert.strictEqual(badOrigin.status, 403);

		// Present trusted Origin -> 200.
		const goodOrigin = await mcpRpc("tools/list", {}, { Origin: "https://chat.acme.test" });
		assert.strictEqual(goodOrigin.status, 200);
	});

	it("challenges unauthenticated /mcp requests with RFC 9728 WWW-Authenticate metadata", async () => {
		install({ token: { ok: false, status: 401 } });
		const res = await mcpRpc("tools/list", {}, { Authorization: "" });
		assert.strictEqual(res.status, 401);
		assert.include(res.headers.get("www-authenticate") ?? "", "/.well-known/oauth-protected-resource/mcp");
	});

	it("serves RFC 9728 protected resource metadata without authentication", async () => {
		install();
		const res = await app.request("https://chat.acme.test/.well-known/oauth-protected-resource/mcp");
		assert.strictEqual(res.status, 200);
		const body = (await res.json()) as Record<string, unknown>;
		assert.strictEqual(body.resource, "https://chat.acme.test/mcp");
		assert.deepStrictEqual(body.authorization_servers, ["https://chat.acme.test/api/auth"]);
	});

	it("filters read-only tools/list and returns 403 insufficient_scope step-up challenge when calling a write tool", async () => {
		install({ token: { ok: true, userId: "admin-1", scopes: ["openid", "mcp:read"] } });
		const list = await mcpRpc("tools/list");
		assert.strictEqual(list.status, 200);
		const tools = (list.body.result as { tools: { name: string }[] }).tools.map((tool) => tool.name);
		assert.include(tools, "get_admin_summary");
		assert.notInclude(tools, "set_daily_credits");
		assert.isFalse(tools.some((name) => name.includes("chat") || name.includes("thread") || name.includes("memory")));

		// Calling a known write tool permitted by org-admin role triggers RFC 6750 403 insufficient_scope.
		const stepUp = await mcpRpc("tools/call", { name: "set_daily_credits", arguments: { updates: [{ id: "u1", credits: 100 }] } });
		assert.strictEqual(stepUp.status, 403);
		assert.include(stepUp.headers.get("www-authenticate") ?? "", 'error="insufficient_scope"');
		assert.include(stepUp.headers.get("www-authenticate") ?? "", "mcp:write");

		const summary = await mcpRpc("tools/call", { name: "get_admin_summary", arguments: {} });
		assert.strictEqual(summary.status, 200);
		const content = (summary.body.result as { content: { text: string }[] }).content[0]?.text ?? "";
		assert.deepStrictEqual(JSON.parse(content), { pendingRequests: 2, invited: 5 });
	});

	it("executes bulk org-admin mutations and stamps via: mcp + clientId on audit events", async () => {
		const state = install({ token: { ok: true, userId: "admin-1", clientId: "cursor-cli", scopes: ["openid", "mcp:read", "mcp:write"] } });

		const batchCredits = await mcpRpc("tools/call", {
			name: "set_daily_credits",
			arguments: {
				updates: [
					{ id: "u1", credits: 500 },
					{ id: "ghost", credits: 250 },
				],
			},
		});
		const parsedCredits = JSON.parse((batchCredits.body.result as { content: { text: string }[] }).content[0]?.text ?? "{}");
		assert.deepStrictEqual(parsedCredits, { updated: ["u1"], failed: [{ id: "ghost", error: "No one here." }] });
		assert.deepStrictEqual(state.creditUpdates, [{ id: "u1", credits: 500 }]);

		await mcpRpc("tools/call", { name: "update_org_settings", arguments: { timezone: "UTC", appName: "Acme AI" } });
		assert.deepStrictEqual(state.settingCalls, ["timezone:UTC", "appName:Acme AI"]);

		await mcpRpc("tools/call", {
			name: "create_skill",
			arguments: { name: "tone", description: "Plain voice", body: "Keep it brief.", enabled: true },
		});
		assert.strictEqual(state.events[0]?.event.action, "create-skill");
		assert.deepStrictEqual(state.events[0]?.source, { via: "mcp", clientId: "cursor-cli" });
	});

	it("immediately rejects demoted admins, banned admins, and rate-limited callers", async () => {
		install({
			token: { ok: true, userId: "demoted", scopes: ["mcp:read", "mcp:write"] },
			account: Option.some({ id: "demoted", email: "ex@acme.test", name: "Ex", role: "user", banned: false }),
		});
		assert.strictEqual((await mcpRpc("tools/list")).status, 403);

		install({
			token: { ok: true, userId: "banned-admin", scopes: ["mcp:read"] },
			account: Option.some({ id: "banned-admin", email: "b@acme.test", name: "Ban", role: "admin", banned: true }),
		});
		assert.strictEqual((await mcpRpc("tools/list")).status, 403);

		install({
			token: { ok: true, userId: "admin-1", scopes: ["mcp:read"] },
			rateLimitWait: 42,
		});
		const limited = await mcpRpc("tools/list");
		assert.strictEqual(limited.status, 429);
		assert.strictEqual(limited.headers.get("retry-after"), "42");
	});

	it("prevents OAuth Bearer tokens from reaching browser /api/threads routes", async () => {
		install({ token: { ok: true, userId: "admin-1", scopes: ["mcp:read", "mcp:write"] }, sessionUser: null });
		const threads = await app.request("https://chat.acme.test/api/threads", { headers: { Authorization: "Bearer valid-jwt" } });
		assert.strictEqual(threads.status, 401);
	});

	it("enforces fail-closed guardOAuthConsent (authoritative session, resource indicator, read prerequisite, non-admin block)", async () => {
		// Unauthenticated / stale cached cookie (getSession returns none) -> 401, never falls through!
		install({ sessionUser: { id: "admin-1", email: "boss@acme.test", name: "Boss" }, authoritativeSessionUser: null });
		const unauth = await app.request("https://chat.acme.test/api/auth/oauth2/consent", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ accept: true, oauth_query: "signed-q" }),
		});
		assert.strictEqual(unauth.status, 401);

		// Missing MCP resource indicator -> 400 on both consent-info and POST consent.
		install({
			sessionUser: { id: "admin-1", email: "boss@acme.test", name: "Boss" },
			inspected: Option.some({
				clientId: "claude-code",
				clientName: "Claude Code",
				clientUri: null,
				redirectUri: "http://127.0.0.1:51234/cb",
				scopes: ["mcp:read"],
				resources: [],
			}),
		});
		const badInfo = await app.request("https://chat.acme.test/api/oauth/consent-info?oauth_query=signed-q");
		assert.strictEqual(badInfo.status, 400);
		const badConsent = await app.request("https://chat.acme.test/api/auth/oauth2/consent", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ accept: true, oauth_query: "signed-q" }),
		});
		assert.strictEqual(badConsent.status, 400);

		// Accepting mcp:write without mcp:read -> 400.
		install({ sessionUser: { id: "admin-1", email: "boss@acme.test", name: "Boss" } });
		const writeWithoutRead = await app.request("https://chat.acme.test/api/auth/oauth2/consent", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ accept: true, scope: "openid mcp:write", oauth_query: "signed-q" }),
		});
		assert.strictEqual(writeWithoutRead.status, 400);

		// Non-admin user: JSON and form-encoded approval blocked with 403; explicit deny allowed.
		install({
			sessionUser: { id: "u2", email: "member@acme.test", name: "May" },
			account: Option.some({ id: "u2", email: "member@acme.test", name: "May", role: "user", banned: false }),
			appName: "Acme AI",
		});
		const infoRes = await app.request("https://chat.acme.test/api/oauth/consent-info?oauth_query=signed-q");
		assert.strictEqual(infoRes.status, 200);
		assert.strictEqual(((await infoRes.json()) as { canApprove: boolean }).canApprove, false);

		assert.strictEqual(
			(
				await app.request("https://chat.acme.test/api/auth/oauth2/consent", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ accept: true, oauth_query: "signed-q" }),
				})
			).status,
			403,
		);
		assert.strictEqual(
			(
				await app.request("https://chat.acme.test/api/auth/oauth2/consent", {
					method: "POST",
					headers: { "Content-Type": "application/x-www-form-urlencoded" },
					body: "accept=true&oauth_query=signed-q",
				})
			).status,
			415,
		);
		assert.strictEqual(
			(
				await app.request("https://chat.acme.test/api/auth/oauth2/consent", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ accept: false, oauth_query: "signed-q" }),
				})
			).status,
			200,
		);

		// Org admin approves and revokes connected app cleanly.
		install({
			sessionUser: { id: "admin-1", email: "boss@acme.test", name: "Boss" },
			consents: [
				{
					id: "con-1",
					clientId: "claude-code",
					clientName: "Claude Code",
					clientUri: "https://claude.ai",
					scopes: ["openid", "mcp:read"],
					createdAt: "2026-12-01T00:00:00.000Z",
					updatedAt: "2026-12-01T00:00:00.000Z",
				},
			],
		});
		assert.strictEqual(
			(
				await app.request("https://chat.acme.test/api/auth/oauth2/consent", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ accept: true, oauth_query: "signed-q" }),
				})
			).status,
			200,
		);
		assert.strictEqual(((await (await app.request("https://chat.acme.test/api/oauth/consents")).json()) as { consents: unknown[] }).consents.length, 1);
		assert.strictEqual(
			(
				await app.request("https://chat.acme.test/api/oauth/consents/con-1", {
					method: "DELETE",
					headers: { Origin: "https://chat.acme.test" },
				})
			).status,
			200,
		);
	});
});
