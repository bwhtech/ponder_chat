/**
 * HTTP integration tests for /mcp, /.well-known/oauth-*, /api/oauth/*, and POST /api/auth/oauth2/consent
 * through the real Hono app (server/app.ts) and @modelcontextprotocol/server (createMcpHandler + McpServer).
 *
 * Includes a dynamic tools/list contract suite that:
 * - pulls tools/list live from /mcp and fails if any advertised tool is uncovered
 * - asserts schema strictness (root + nested additionalProperties: false, no root anyOf/oneOf),
 *   annotations, naming, description budgets (<250 chars), tool count (<25), and token budget (<6k)
 * - invokes every advertised tool end-to-end and verifies unknown arguments fail BEFORE touching any backend
 * - exercises every scoping mode (OAuth scopes, ?read_only=true, ?toolsets=..., RAG off, Microsoft SSO off)
 *   and asserts initialize.instructions never mentions hidden tools or disabled features.
 */
import { createHash } from "node:crypto";
import * as PgClient from "@effect/sql-pg/PgClient";
import { afterAll, afterEach, assert, describe, it } from "@effect/vitest";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as AdminActions from "../admin/AdminActions.ts";
import * as AdminEvents from "../admin/AdminEvents.ts";
import * as AdminReports from "../admin/AdminReports.ts";
import app from "../app.ts";
import * as Auth from "../auth/Auth.ts";
import { protectedResourceMetadataResponse } from "../auth/oauth-mcp.ts";
import * as SignInProviders from "../auth/SignInProviders.ts";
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
import type { AdminToolEntry } from "../tools/ToolRegistry.ts";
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

const SKILL_DETAIL: Skills.SkillDetail = {
	id: 9,
	name: "tone",
	description: "Plain voice",
	automatic: true,
	enabled: true,
	body: "Keep it brief.",
	source: "---\nname: tone\n---\nKeep it brief.",
	updatedAt: "2026-12-01T00:00:00.000Z",
	updatedBy: "Boss",
};

const CHAT_TOOL: AdminToolEntry = {
	name: "web_search",
	packId: "web",
	label: "Web search",
	summary: "Search the web",
	category: "web",
	enabled: true,
	defaultEnabled: true,
	source: "default",
	config: {},
	configValid: true,
	fields: [],
	requires: [],
	settingsLink: null,
	prerequisite: { met: true },
	updatedBy: null,
	updatedAt: null,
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
	ragEnabled?: boolean;
	microsoftEnabled?: boolean;
	inspected?: Option.Option<Auth.InspectedOAuthQuery>;
	consents?: Auth.OAuthConsentSummary[];
	revokeResult?: boolean;
};

type AdvertisedTool = {
	name: string;
	title?: string;
	description?: string;
	inputSchema: Record<string, unknown>;
	annotations?: {
		title?: string;
		readOnlyHint?: boolean;
		destructiveHint?: boolean;
		idempotentHint?: boolean;
		openWorldHint?: boolean;
	};
};

function install(options: HarnessOptions = {}) {
	const account = options.account ?? Option.some<Accounts.AccountStatus>({ id: "admin-1", email: "boss@acme.test", name: "Boss", role: "admin", banned: false });
	const teamScope = options.teamScope ?? Option.none<Teams.AdminScope>();
	const appName = options.appName ?? "Acme Chat";
	const ragEnabled = options.ragEnabled ?? true;
	const microsoftEnabled = options.microsoftEnabled ?? true;

	const events: { event: AdminEvents.AdminEvent; source: AdminEvents.EventSource | null }[] = [];
	const creditUpdates: { id: string; credits: number | null }[] = [];
	const settingCalls: string[] = [];
	const backendHits: string[] = [];

	const hit = (name: string) => {
		backendHits.push(name);
	};

	const authSession = (user: { id: string; email: string; name: string } | null | undefined) =>
		Effect.succeed(user ? Option.some(expected<Auth.Session>({ user, session: { id: "s1" } })) : Option.none());
	const authoritativeUser = options.authoritativeSessionUser !== undefined ? options.authoritativeSessionUser : options.sessionUser;

	const sqlStub = Object.assign(
		(strings: TemplateStringsArray) => {
			hit("sql");
			const query = strings.join("?").toLowerCase();
			if (query.includes("to_regclass")) return Effect.succeed([{ has_consent: true, has_refresh: true, has_access: true, has_verifications: true }]);
			if (query.includes("pg_advisory_xact_lock")) return Effect.succeed([{ pg_advisory_xact_lock: "" }]);
			if (query.includes("select default_daily_credits")) return Effect.succeed([{ default_daily_credits: SETTINGS.defaultDailyCredits, credits_per_usd: SETTINGS.creditsPerUsd }]);
			if (query.includes("select count(*)::int")) return Effect.succeed([{ count: 2 }]);
			if (query.includes("select id, email, role, banned")) {
				return Effect.succeed([{ id: "u2", email: "may@acme.test", role: "user", banned: false, banReason: null, banExpires: null }]);
			}
			return Effect.succeed([]);
		},
		{ withTransaction: <A, E, R>(effect: Effect.Effect<A, E, R>) => effect },
	) as unknown as PgClient.PgClient;

	const merged = Layer.mergeAll(
		Layer.succeed(PgClient.PgClient, sqlStub),
		stub(PonderConfig.PonderConfig, {
			hosts: ["chat.acme.test"],
			embedHost: Option.none(),
			rag: ragEnabled ? Option.some({ url: "https://rag.acme.test", apiKey: Redacted.make("rag-secret") }) : Option.none(),
		}),
		stub(SignInProviders.SignInProviders, {
			active: Effect.succeed({
				version: 1,
				email: true,
				microsoft: microsoftEnabled ? Option.some(expected<Option.Option.Value<SignInProviders.Active["microsoft"]>>({ tenantId: "t1", clientId: "c1" })) : Option.none(),
			}),
		}),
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
			list: () => {
				hit("teams.list");
				return Effect.succeed([{ id: "t1", name: "Ops", description: "", memberCount: 3, adminCount: 1, inviteCount: 1, archived: false }]);
			},
			get: (_actor, id) => {
				hit("teams.get");
				return Effect.succeed(
					expected<Effect.Success<ReturnType<Teams.Teams["Service"]["get"]>>>({
						id,
						name: "Ops",
						description: "",
						archived: false,
						createdAt: "2026-12-01T00:00:00.000Z",
						members: [],
						invites: [],
						grantCount: 0,
						canOrganise: true,
						canChangePeople: true,
					}),
				);
			},
			create: (_actor, input) => {
				hit("teams.create");
				return Effect.succeed(
					expected<Effect.Success<ReturnType<Teams.Teams["Service"]["create"]>>>({
						id: "t-new",
						name: input.name,
						description: input.description,
						archived: false,
						createdAt: "2026-12-01T00:00:00.000Z",
						members: [],
						invites: [],
						grantCount: 0,
						canOrganise: true,
						canChangePeople: true,
					}),
				);
			},
			update: (_actor, id, changes) => {
				hit("teams.update");
				return Effect.succeed(
					expected<Effect.Success<ReturnType<Teams.Teams["Service"]["update"]>>>({
						id,
						name: changes.name ?? "Ops",
						description: changes.description ?? "",
						archived: false,
						createdAt: "2026-12-01T00:00:00.000Z",
						members: [],
						invites: [],
						grantCount: 0,
						canOrganise: true,
						canChangePeople: true,
					}),
				);
			},
			archive: (_actor, id) => {
				hit("teams.archive");
				return Effect.succeed(
					expected<Effect.Success<ReturnType<Teams.Teams["Service"]["archive"]>>>({ id, name: "Ops", description: "", archived: true, canOrganise: true, canChangePeople: true }),
				);
			},
			restore: (_actor, id) => {
				hit("teams.restore");
				return Effect.succeed(
					expected<Effect.Success<ReturnType<Teams.Teams["Service"]["restore"]>>>({ id, name: "Ops", description: "", archived: false, canOrganise: true, canChangePeople: true }),
				);
			},
			setMember: (_actor, _teamId, userId) => {
				hit("teams.setMember");
				if (userId === "missing") return Effect.fail(new Teams.TeamRefused({ reason: "no-account" }));
				return Effect.succeed(null);
			},
			removeMember: () => {
				hit("teams.removeMember");
				return Effect.succeed(null);
			},
			invite: () => {
				hit("teams.invite");
				return Effect.succeed({ invited: true as const, team: null });
			},
			cancelInvite: () => {
				hit("teams.cancelInvite");
				return Effect.succeed(null);
			},
			remove: () => {
				hit("teams.remove");
				return Effect.void;
			},
		}),
		stub(Auth.Auth, {
			session: () => authSession(options.sessionUser),
			getSession: () => authSession(authoritativeUser),
			forgetUser: () => Effect.void,
			forgetSession: () => Effect.void,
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
			summary: Effect.sync(() => {
				hit("reports.summary");
				return { pendingRequests: 2, invited: 5 };
			}),
			overview: (days) =>
				Effect.sync(() => {
					hit("reports.overview");
					return expected<Effect.Success<ReturnType<AdminReports.AdminReports["Service"]["overview"]>>>({
						days: [],
						people: [{ id: "u1", name: "May", credits: 20, replies: 2, today: { used: 5, limit: 100 } }],
						pendingRequests: 2,
						creditsPerUsd: 1000,
						today: { active: 1, replies: 2, credits: days, outOfCredits: 0 },
					});
				}),
			people: Effect.sync(() => {
				hit("reports.people");
				return [
					{
						id: "u2",
						name: "May",
						email: "may@acme.test",
						role: "user" as const,
						status: "active" as const,
						note: "",
						invitedAt: null,
						invitedBy: null,
						joinedAt: "2026-11-01T00:00:00.000Z",
						lastActive: null,
						dailyCredits: null,
						banReason: null,
						banExpires: null,
						today: { used: 10, limit: 100, extra: 0 },
						week: 40,
						microsoft: false,
					},
				];
			}),
			person: (id) =>
				Effect.sync(() => {
					hit("reports.person");
					return Option.some(
						expected<Option.Option.Value<Effect.Success<ReturnType<AdminReports.AdminReports["Service"]["person"]>>>>({
							person: {
								id,
								name: "May",
								email: "may@acme.test",
								role: "user",
								status: "active",
								note: "",
								invitedAt: null,
								invitedBy: null,
								joinedAt: "2026-11-01T00:00:00.000Z",
								lastActive: null,
								dailyCredits: null,
								banReason: null,
								banExpires: null,
								today: { used: 10, limit: 100, extra: 0 },
								week: 40,
								microsoft: false,
							},
							days: [],
							models: [],
							sessions: [],
							chats: 3,
							pendingTeams: [],
							pendingWorkspaces: [],
						}),
					);
				}),
			requests: Effect.sync(() => {
				hit("reports.requests");
				return { pending: [], decided: [] };
			}),
			activity: () =>
				Effect.sync(() => {
					hit("reports.activity");
					return { events: [], next: null, person: null };
				}),
		}),
		stub(AdminWorkspaces.AdminWorkspaces, {
			report: Effect.sync(() => {
				hit("workspaces.report");
				return {
					org: [],
					private: { workspaces: 4, documents: { reading: 0, ready: 10, failed: 0 }, costUsd: 0.12, errors: [], dashboardCount: 1 },
				};
			}),
			documentLog: (_workspaceId, documentId) =>
				Effect.sync(() => {
					hit("workspaces.documentLog");
					return Option.some(
						expected<Option.Option.Value<Effect.Success<ReturnType<AdminWorkspaces.AdminWorkspaces["Service"]["documentLog"]>>>>({
							document: { id: documentId },
							steps: [],
						}),
					);
				}),
		}),
		stub(AdminActions.AdminActions, {
			settings: Effect.sync(() => {
				hit("actions.settings");
				return {
					...SETTINGS,
					admins: [{ id: "admin-1", name: "Boss", email: "boss@acme.test" }],
					openRouterKey: { source: "settings" as const, hint: "sk-...1234", unreadable: false, updatedAt: null, updatedBy: null },
					models: [{ id: "openai/gpt-5-mini", name: "GPT-5 Mini" }],
				};
			}),
			microsoftSignIn: Effect.sync(() => {
				hit("actions.microsoftSignIn");
				return {
					enabled: microsoftEnabled,
					tenantId: "t1",
					clientId: "c1",
					signUps: "invited" as const,
					allowedDomains: ["acme.test"],
					hasSecret: true,
					secretUnreadable: false,
					updatedAt: null,
				};
			}),
			emailSignIn: () => {
				hit("actions.emailSignIn");
				return Effect.succeed({ enabled: true, signedInWithMicrosoft: true });
			},
			emailSettings: Effect.sync(() => {
				hit("actions.emailSettings");
				return { source: "none" as const, smtp: null, cloudflareFrom: null, defaultSenderName: "Acme" };
			}),
			tools: Effect.sync(() => {
				hit("actions.tools");
				return [CHAT_TOOL];
			}),
			setTool: (_actor, name, change) => {
				hit("actions.setTool");
				settingCalls.push(`tool:${name}:${String(change.enabled)}`);
				return Effect.succeed({ ...CHAT_TOOL, name, enabled: change.enabled ?? true });
			},
			setDailyCredits: (_actor, id, credits) => {
				hit("actions.setDailyCredits");
				if (id === "ghost") return Effect.fail(new AdminActions.NoOne());
				creditUpdates.push({ id, credits });
				return Effect.void;
			},
			grant: () => {
				hit("actions.grant");
				return Effect.void;
			},
			invite: () => {
				hit("actions.invite");
				return Effect.succeed({ invited: 1, notSent: [] });
			},
			sendInvite: () => {
				hit("actions.sendInvite");
				return Effect.void;
			},
			removeInvite: () => {
				hit("actions.removeInvite");
				return Effect.void;
			},
			answer: () => {
				hit("actions.answer");
				return Effect.void;
			},
			unlinkMicrosoft: () => {
				hit("actions.unlinkMicrosoft");
				return Effect.void;
			},
			setTimezone: (_actor, tz) => {
				hit("actions.setTimezone");
				settingCalls.push(`timezone:${tz}`);
				return Effect.succeed({ ...SETTINGS, timezone: tz });
			},
			setAppName: (_actor, name) => {
				hit("actions.setAppName");
				settingCalls.push(`appName:${name}`);
				return Effect.succeed(name);
			},
		}),
		stub(Skills.Skills, {
			list: Effect.sync(() => {
				hit("skills.list");
				return [];
			}),
			get: () => {
				hit("skills.get");
				return Effect.succeed(Option.some(SKILL_DETAIL));
			},
			save: (input) => {
				hit("skills.save");
				return Effect.succeed({
					ok: true as const,
					skill: { ...SKILL_DETAIL, name: input.name, description: input.description, automatic: input.automatic, enabled: input.enabled, body: input.body },
				});
			},
			setEnabled: () => {
				hit("skills.setEnabled");
				return Effect.succeed("ok" as const);
			},
			remove: () => {
				hit("skills.remove");
				return Effect.succeed(true);
			},
		}),
	);

	const built = ManagedRuntime.make(merged) as unknown as ReturnType<typeof runtime>;
	installed = built;
	(globalThis as Record<PropertyKey, unknown>)[RUNTIME] = built;
	return { events, creditUpdates, settingCalls, backendHits };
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

function assertStrictObjectSchemas(node: unknown, path: string): void {
	if (typeof node !== "object" || node === null) return;
	const schema = node as Record<string, unknown>;
	const hasProperties = typeof schema.properties === "object" && schema.properties !== null;
	if (schema.type === "object" && hasProperties) {
		assert.strictEqual(schema.additionalProperties, false, `${path} must set additionalProperties: false`);
	}
	if (hasProperties) {
		for (const [key, child] of Object.entries(schema.properties as Record<string, unknown>)) {
			assertStrictObjectSchemas(child, `${path}.properties.${key}`);
		}
	}
	if (schema.items !== undefined) assertStrictObjectSchemas(schema.items, `${path}.items`);
}

/** Valid end-to-end sample input for every tool advertised by `/mcp`. */
const TOOL_SAMPLE_ARGS: Record<string, Record<string, unknown>> = {
	get_usage_overview: { days: 7, topPeople: 10 },
	list_admin_activity: { limit: 10 },
	list_org_workspaces: {},
	get_document_log: { workspaceId: "org-1", documentId: "doc-1" },
	list_people: { status: "active", limit: 10 },
	get_person: { id: "u2" },
	list_credit_requests: { status: "pending" },
	invite_people: { emails: ["new@acme.test"] },
	remove_invite: { emails: ["new@acme.test"] },
	adjust_credits: { mode: "daily_limit", entries: [{ id: "u2", credits: 500 }] },
	decide_credit_requests: { decisions: [{ requestId: 1, status: "approved", credits: 50 }] },
	update_user: { userId: "u2", role: "admin" },
	ban_user: { userId: "u2", reason: "test", days: 7 },
	revoke_user_access: { userId: "u2", target: "sessions" },
	get_teams: {},
	save_team: { name: "Ops 2", adminUserId: "u2" },
	set_team_members: { teamId: "t1", members: [{ id: "u2", role: "member" }] },
	remove_team_members: { teamId: "t1", ids: ["u2"] },
	delete_team: { teamId: "t1" },
	get_org_settings: { sections: ["settings", "sign_in", "email", "chat_tools"] },
	update_org_settings: { timezone: "UTC", chatTools: [{ name: "web_search", enabled: false }] },
	get_platform_skills: {},
	save_platform_skill: { name: "tone", description: "Plain voice", body: "Keep it brief.", enabled: true },
	delete_platform_skill: { id: 9 },
};

function assertAdvertisedToolContract(tool: AdvertisedTool): void {
	assert.match(tool.name, /^[a-z]+_[a-z_]+$/, `tool name ${tool.name} must be plain verb_noun`);
	assert.isDefined(tool.description, `${tool.name} must have a description`);
	assert.isAtMost((tool.description ?? "").length, 250, `${tool.name} description exceeds 250 chars`);
	assert.isUndefined(tool.inputSchema.anyOf, `${tool.name} must not have root anyOf`);
	assert.isUndefined(tool.inputSchema.oneOf, `${tool.name} must not have root oneOf`);
	assertStrictObjectSchemas(tool.inputSchema, tool.name);

	assert.isDefined(tool.annotations, `${tool.name} must have annotations`);
	const ann = tool.annotations;
	assert.isBoolean(ann.readOnlyHint, `${tool.name} readOnlyHint`);
	assert.isBoolean(ann.destructiveHint, `${tool.name} destructiveHint`);
	assert.isBoolean(ann.idempotentHint, `${tool.name} idempotentHint`);
	assert.isBoolean(ann.openWorldHint, `${tool.name} openWorldHint`);
	if (ann.readOnlyHint === true) assert.isFalse(ann.destructiveHint, `${tool.name} read tool cannot be destructive`);
	assert.property(TOOL_SAMPLE_ARGS, tool.name, `advertised tool ${tool.name} is missing from TOOL_SAMPLE_ARGS`);
}

describe("MCP server dynamic contract, scoping & OAuth routes", () => {
	it("dynamically covers every advertised tool, enforces schema/token/annotation budgets, and rejects unknown args before hitting any backend", async () => {
		const state = install({ token: { ok: true, userId: "admin-1", scopes: ["openid", "mcp:read", "mcp:write"] } });

		const listRes = await mcpRpc("tools/list");
		assert.strictEqual(listRes.status, 200);
		const result = listRes.body.result as { tools: AdvertisedTool[] };
		const serialized = JSON.stringify(result);
		const roughTokens = Math.ceil(serialized.length / 4);

		// Budget assertions from audit brief.
		assert.isBelow(result.tools.length, 25, `expected < 25 tools, got ${result.tools.length}`);
		assert.isBelow(roughTokens, 6_000, `expected < 6000 rough tokens, got ${roughTokens}`);

		const advertisedNames = new Set(result.tools.map((tool) => tool.name));
		for (const tool of result.tools) assertAdvertisedToolContract(tool);
		for (const covered of Object.keys(TOOL_SAMPLE_ARGS)) {
			assert.isTrue(advertisedNames.has(covered), `stale sample entry ${covered} is not advertised`);
		}

		// Unknown arguments on EVERY advertised tool must fail BEFORE touching any backend service.
		for (const tool of result.tools) {
			state.backendHits.length = 0;
			const badCall = await mcpRpc("tools/call", {
				name: tool.name,
				arguments: { ...TOOL_SAMPLE_ARGS[tool.name], __unexpected_extra_key__: "reject-me" },
			});
			assert.strictEqual(badCall.status, 200, `${tool.name} unknown-arg status`);
			const callResult = badCall.body.result as { isError?: boolean; content: { text: string }[] };
			assert.isTrue(callResult.isError, `${tool.name} must reject unknown arguments`);
			assert.deepStrictEqual(state.backendHits, [], `${tool.name} hit backend before rejecting unknown arguments`);
		}

		// Every advertised tool executes cleanly end-to-end and returns compact valid JSON.
		for (const tool of result.tools) {
			const okCall = await mcpRpc("tools/call", { name: tool.name, arguments: TOOL_SAMPLE_ARGS[tool.name] });
			assert.strictEqual(okCall.status, 200, `${tool.name} call status`);
			const callResult = okCall.body.result as { isError?: boolean; content: { text: string }[] };
			assert.isNotTrue(callResult.isError, `${tool.name} failed: ${callResult.content[0]?.text ?? ""}`);
			const text = callResult.content[0]?.text ?? "";
			assert.notInclude(text, "\n  ", `${tool.name} output must be compact JSON`);
			assert.doesNotThrow(() => JSON.parse(text), `${tool.name} output must be valid JSON`);
		}
	});

	it("scopes tools and dynamic instructions across OAuth scopes, ?read_only, ?toolsets, and runtime feature flags", async () => {
		// 1. OAuth mcp:read token: read-only tools + 403 insufficient_scope step-up on enabled write tool.
		install({ token: { ok: true, userId: "admin-1", scopes: ["openid", "mcp:read"] } });
		const readInit = await mcpRpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1.0" } });
		const readInstructions = (readInit.body.result as { instructions: string }).instructions;
		assert.include(readInstructions, "Read-only access");
		assert.notInclude(readInstructions, "Read and write");

		const readList = await mcpRpc("tools/list");
		const readTools = (readList.body.result as { tools: AdvertisedTool[] }).tools;
		assert.strictEqual(readTools.length, 10);
		assert.isTrue(readTools.every((tool) => tool.annotations?.readOnlyHint === true));
		assert.isFalse(readTools.some((tool) => tool.name.includes("chat") || tool.name.includes("thread") || tool.name.includes("memory")));

		const stepUp = await mcpRpc("tools/call", { name: "adjust_credits", arguments: { mode: "daily_limit", entries: [{ id: "u2", credits: 100 }] } });
		assert.strictEqual(stepUp.status, 403);
		assert.include(stepUp.headers.get("www-authenticate") ?? "", 'error="insufficient_scope"');
		assert.include(stepUp.headers.get("www-authenticate") ?? "", "mcp:write");

		// 2. ?read_only=true with a read+write token narrows to read-only tools and does NOT issue 403 step-up.
		install({ token: { ok: true, userId: "admin-1", scopes: ["openid", "mcp:read", "mcp:write"] } });
		const roUrl = "https://chat.acme.test/mcp?read_only=true";
		const roInit = await mcpRpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1.0" } }, {}, roUrl);
		assert.include((roInit.body.result as { instructions: string }).instructions, "?read_only=true");
		const roList = await mcpRpc("tools/list", {}, {}, roUrl);
		const roTools = (roList.body.result as { tools: AdvertisedTool[] }).tools;
		assert.strictEqual(roTools.length, 10);
		assert.isTrue(roTools.every((tool) => tool.annotations?.readOnlyHint === true));
		const roWriteAttempt = await mcpRpc("tools/call", { name: "ban_user", arguments: { userId: "u2" } }, {}, roUrl);
		assert.strictEqual(roWriteAttempt.status, 200);
		assert.isDefined(roWriteAttempt.body.error);
		assert.isUndefined(roWriteAttempt.body.result);

		// 3. ?toolsets=reports,skills narrows both tools/list and instructions (never mentions hidden toolsets).
		const tsUrl = "https://chat.acme.test/mcp?toolsets=reports,skills";
		const tsInit = await mcpRpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1.0" } }, {}, tsUrl);
		const tsInstructions = (tsInit.body.result as { instructions: string }).instructions;
		assert.include(tsInstructions, "reports");
		assert.include(tsInstructions, "skills");
		assert.notInclude(tsInstructions, "people (");
		assert.notInclude(tsInstructions, "teams (");
		assert.notInclude(tsInstructions, "config (");
		const tsList = await mcpRpc("tools/list", {}, {}, tsUrl);
		const tsNames = (tsList.body.result as { tools: AdvertisedTool[] }).tools.map((tool) => tool.name);
		assert.deepStrictEqual(tsNames, [
			"get_usage_overview",
			"list_admin_activity",
			"list_org_workspaces",
			"get_document_log",
			"get_platform_skills",
			"save_platform_skill",
			"delete_platform_skill",
		]);

		// Combined ?toolsets=reports&read_only=true.
		const comboList = await mcpRpc("tools/list", {}, {}, "https://chat.acme.test/mcp?toolsets=reports&read_only=true");
		assert.strictEqual((comboList.body.result as { tools: AdvertisedTool[] }).tools.length, 4);

		// Filtered-out write tool with read-only token must NOT trigger 403 step-up.
		install({ token: { ok: true, userId: "admin-1", scopes: ["mcp:read"] } });
		const noStepUp = await mcpRpc("tools/call", { name: "ban_user", arguments: { userId: "u2" } }, {}, "https://chat.acme.test/mcp?toolsets=reports");
		assert.strictEqual(noStepUp.status, 200);
		assert.isDefined(noStepUp.body.error);
		assert.isUndefined(noStepUp.body.result);

		// Invalid query parameters -> 400 JSON-RPC error.
		assert.strictEqual((await mcpRpc("tools/list", {}, {}, "https://chat.acme.test/mcp?read_only=maybe")).status, 400);
		assert.strictEqual((await mcpRpc("tools/list", {}, {}, "https://chat.acme.test/mcp?toolsets=bogus")).status, 400);
		assert.strictEqual((await mcpRpc("tools/list", {}, {}, "https://chat.acme.test/mcp?toolsets=")).status, 400);

		// 4. Feature flags off: RAG off hides get_document_log; Microsoft SSO off narrows revoke_user_access.
		const offState = install({
			token: { ok: true, userId: "admin-1", scopes: ["mcp:read", "mcp:write"] },
			ragEnabled: false,
			microsoftEnabled: false,
		});
		const offInit = await mcpRpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1.0" } });
		const offInstructions = (offInit.body.result as { instructions: string }).instructions;
		assert.notInclude(offInstructions, "document logs");
		assert.notInclude(offInstructions, "Microsoft");

		const offList = await mcpRpc("tools/list");
		const offTools = (offList.body.result as { tools: AdvertisedTool[] }).tools;
		assert.strictEqual(offTools.length, 23);
		assert.isFalse(offTools.some((tool) => tool.name === "get_document_log"));
		const revokeTool = offTools.find((tool) => tool.name === "revoke_user_access");
		assert.isDefined(revokeTool);
		assert.notInclude(revokeTool.description ?? "", "Microsoft");

		offState.backendHits.length = 0;
		const msRejected = await mcpRpc("tools/call", { name: "revoke_user_access", arguments: { userId: "u2", target: "microsoft" } });
		assert.isTrue((msRejected.body.result as { isError?: boolean }).isError);
		assert.deepStrictEqual(offState.backendHits, []);
	});

	it("serves the SEP-2640 platform-admin MCP skill with verified digests and per-caller scoping", async () => {
		install({ token: { ok: true, userId: "admin-1", scopes: ["openid", "mcp:read", "mcp:write"] }, appName: "Acme AI" });

		// initialize advertises io.modelcontextprotocol/skills extension capability.
		const init = await mcpRpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1.0" } });
		const initResult = init.body.result as { capabilities: { extensions?: Record<string, unknown> }; instructions: string };
		assert.isDefined(initResult.capabilities.extensions?.["io.modelcontextprotocol/skills"]);
		assert.include(initResult.instructions, "skill://platform-admin/SKILL.md");

		// skills/list returns platform-admin with white-label app name and verified SHA-256 file manifests.
		const listed = await mcpRpc("skills/list");
		const skills = (
			listed.body.result as { skills: { uri: string; frontmatter: { name: string; description: string }; resources: { uri: string; digest: string; size: number }[] }[] }
		).skills;
		assert.strictEqual(skills.length, 1);
		const adminSkill = skills.at(0);
		assert.isDefined(adminSkill);
		assert.strictEqual(adminSkill.uri, "skill://platform-admin/SKILL.md");
		assert.strictEqual(adminSkill.frontmatter.name, "platform-admin");
		assert.include(adminSkill.frontmatter.description, "Acme AI");
		assert.notInclude(adminSkill.frontmatter.description, "Ponder");
		assert.deepStrictEqual(
			adminSkill.resources.map((entry) => entry.uri),
			["skill://platform-admin/SKILL.md", "skill://platform-admin/references/safety.md", "skill://platform-admin/references/workflows.md"],
		);

		// skills/get and resources/read serve exact content matching every advertised digest.
		const fetched = await mcpRpc("skills/get", { uri: "skill://platform-admin/SKILL.md" });
		assert.strictEqual((fetched.body.result as { skill: { uri: string } }).skill.uri, "skill://platform-admin/SKILL.md");

		for (const resource of adminSkill.resources) {
			const readRes = await mcpRpc("resources/read", { uri: resource.uri });
			const text = (readRes.body.result as { contents: { text: string }[] }).contents.at(0)?.text ?? "";
			const digest = `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
			assert.strictEqual(digest, resource.digest, `digest mismatch for ${resource.uri}`);
			assert.notInclude(text, "Ponder");
		}

		// Narrowed read-only + reports-only + RAG-off session never mentions hidden write tools or document logs.
		install({
			token: { ok: true, userId: "admin-1", scopes: ["mcp:read"] },
			appName: "Acme AI",
			ragEnabled: false,
			microsoftEnabled: false,
		});
		const narrowedUrl = "https://chat.acme.test/mcp?toolsets=reports";
		const roSkill = await mcpRpc("resources/read", { uri: "skill://platform-admin/SKILL.md" }, {}, narrowedUrl);
		const roSkillText = (roSkill.body.result as { contents: { text: string }[] }).contents.at(0)?.text ?? "";
		assert.include(roSkillText, "get_usage_overview");
		assert.notInclude(roSkillText, "ban_user");
		assert.notInclude(roSkillText, "get_document_log");

		const roWorkflows = await mcpRpc("resources/read", { uri: "skill://platform-admin/references/workflows.md" }, {}, narrowedUrl);
		const roWorkflowsText = (roWorkflows.body.result as { contents: { text: string }[] }).contents.at(0)?.text ?? "";
		assert.include(roWorkflowsText, "Daily Health");
		assert.notInclude(roWorkflowsText, "get_document_log");
		assert.notInclude(roWorkflowsText, "Team Maintenance");
		assert.notInclude(roWorkflowsText, "ban_user");
	});

	it("validates Host and Origin headers on /mcp before authentication", async () => {
		install({ token: { ok: true, userId: "admin-1", scopes: ["mcp:read"] } });
		assert.strictEqual((await mcpRpc("tools/list", {}, { Host: "evil.example" }, "https://evil.example/mcp")).status, 400);
		assert.strictEqual((await mcpRpc("tools/list", {}, { Origin: "https://attacker.example" })).status, 403);
		assert.strictEqual((await mcpRpc("tools/list", {}, { Origin: "https://chat.acme.test" })).status, 200);
	});

	it("challenges unauthenticated /mcp requests and serves RFC 9728 metadata", async () => {
		install({ token: { ok: false, status: 401 } });
		const res = await mcpRpc("tools/list", {}, { Authorization: "" });
		assert.strictEqual(res.status, 401);
		assert.include(res.headers.get("www-authenticate") ?? "", "/.well-known/oauth-protected-resource/mcp");

		const meta = await app.request("https://chat.acme.test/.well-known/oauth-protected-resource/mcp");
		assert.strictEqual(meta.status, 200);
		const body = (await meta.json()) as Record<string, unknown>;
		assert.strictEqual(body.resource, "https://chat.acme.test/mcp");
		assert.deepStrictEqual(body.authorization_servers, ["https://chat.acme.test/api/auth"]);
	});

	it("executes bulk org-admin mutations and stamps via: mcp + clientId on audit events", async () => {
		const state = install({ token: { ok: true, userId: "admin-1", clientId: "cursor-cli", scopes: ["openid", "mcp:read", "mcp:write"] } });

		const batchCredits = await mcpRpc("tools/call", {
			name: "adjust_credits",
			arguments: {
				mode: "daily_limit",
				entries: [
					{ id: "u1", credits: 500 },
					{ id: "ghost", credits: 250 },
				],
			},
		});
		const parsedCredits = JSON.parse((batchCredits.body.result as { content: { text: string }[] }).content[0]?.text ?? "{}");
		assert.deepStrictEqual(parsedCredits, { mode: "daily_limit", updated: [{ id: "u1", credits: 500 }], failed: [{ id: "ghost", error: "No one here." }] });
		assert.deepStrictEqual(state.creditUpdates, [{ id: "u1", credits: 500 }]);

		await mcpRpc("tools/call", { name: "update_org_settings", arguments: { timezone: "UTC", appName: "Acme AI" } });
		assert.deepStrictEqual(state.settingCalls, ["timezone:UTC", "appName:Acme AI"]);

		await mcpRpc("tools/call", {
			name: "save_platform_skill",
			arguments: { name: "tone", description: "Plain voice", body: "Keep it brief.", enabled: true },
		});
		assert.strictEqual(state.events[0]?.event.action, "create-skill");
		assert.deepStrictEqual(state.events[0]?.source, { via: "mcp", clientId: "cursor-cli" });
	});

	it("immediately rejects demoted admins, banned admins, rate-limited callers, and Bearer tokens on browser routes", async () => {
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

		install({ token: { ok: true, userId: "admin-1", scopes: ["mcp:read"] }, rateLimitWait: 42 });
		const limited = await mcpRpc("tools/list");
		assert.strictEqual(limited.status, 429);
		assert.strictEqual(limited.headers.get("retry-after"), "42");

		install({ token: { ok: true, userId: "admin-1", scopes: ["mcp:read", "mcp:write"] }, sessionUser: null });
		const threads = await app.request("https://chat.acme.test/api/threads", { headers: { Authorization: "Bearer valid-jwt" } });
		assert.strictEqual(threads.status, 401);
	});

	it("enforces fail-closed guardOAuthConsent (authoritative session, resource indicator, read prerequisite, non-admin block)", async () => {
		install({ sessionUser: { id: "admin-1", email: "boss@acme.test", name: "Boss" }, authoritativeSessionUser: null });
		const unauth = await app.request("https://chat.acme.test/api/auth/oauth2/consent", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ accept: true, oauth_query: "signed-q" }),
		});
		assert.strictEqual(unauth.status, 401);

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
		assert.strictEqual((await app.request("https://chat.acme.test/api/oauth/consent-info?oauth_query=signed-q")).status, 400);
		assert.strictEqual(
			(
				await app.request("https://chat.acme.test/api/auth/oauth2/consent", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ accept: true, oauth_query: "signed-q" }),
				})
			).status,
			400,
		);

		install({ sessionUser: { id: "admin-1", email: "boss@acme.test", name: "Boss" } });
		assert.strictEqual(
			(
				await app.request("https://chat.acme.test/api/auth/oauth2/consent", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ accept: true, scope: "openid mcp:write", oauth_query: "signed-q" }),
				})
			).status,
			400,
		);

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
