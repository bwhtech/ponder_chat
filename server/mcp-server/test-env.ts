/**
 * Test harness for `McpServer` (`server/mcp-server/McpServer.ts`).
 * Wraps the real `McpServer.layer` over narrow fake adapters with zero `globalThis`
 * patching, zero `PgClient` SQL stubs, and zero 35-module `Services` union casts.
 */
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as AdminActions from "../admin/AdminActions.ts";
import * as AdminEvents from "../admin/AdminEvents.ts";
import * as AdminReports from "../admin/AdminReports.ts";
import * as Auth from "../auth/Auth.ts";
import { protectedResourceMetadataResponse } from "../auth/oauth-mcp.ts";
import * as SignInProviders from "../auth/SignInProviders.ts";
import * as Branding from "../branding/Branding.ts";
import * as PonderConfig from "../config.ts";
import * as RateLimits from "../limits/RateLimits.ts";
import * as Accounts from "../people/Accounts.ts";
import * as Skills from "../skills.ts";
import * as Teams from "../teams/Teams.ts";
import { expected } from "../test-json.ts";
import * as AdminWorkspaces from "../workspaces/admin.ts";
import * as McpServer from "./McpServer.ts";
import { SETTINGS_SNAPSHOT, TEST_CHAT_TOOL, TEST_PEOPLE, TEST_SETTINGS, TEST_SKILL } from "./test-fixtures.ts";

export { TEST_CHAT_TOOL, TEST_PEOPLE, TEST_SETTINGS, TEST_SKILL };

const stub = <I, S>(tag: Context.Key<I, S>, impl: Partial<S>) => Layer.succeed(tag, expected<S>(impl));

export type TokenConfig = { ok: false; status?: number } | { ok: true; userId: string; clientId?: string; scopes: string[] };
export type RpcResponse = { readonly status: number; readonly headers: Headers; readonly body: Record<string, unknown> };

export type TestMcpOptions = {
	token?: TokenConfig;
	account?: Option.Option<Accounts.AccountStatus>;
	teamScope?: Option.Option<Teams.AdminScope>;
	rateLimitWait?: number;
	appName?: string;
	ragEnabled?: boolean;
	microsoftEnabled?: boolean;
	actions?: Partial<AdminActions.AdminActions["Service"]>;
	reports?: Partial<AdminReports.AdminReports["Service"]>;
	workspaces?: Partial<AdminWorkspaces.AdminWorkspaces["Service"]>;
	teams?: Partial<Teams.Teams["Service"]>;
	skills?: Partial<Skills.Skills["Service"]>;
};

type SpyState = {
	readonly hit: (name: string) => void;
	readonly seenSources: (AdminEvents.EventSource | null)[];
	readonly creditUpdates: { id: string; credits: number | null }[];
	readonly settingPatches: AdminActions.OrgSettingsPatch[];
	readonly teamOps: string[];
};

export async function parseMcpResponse(response: Response): Promise<RpcResponse> {
	const text = await response.text();
	const raw = text.startsWith("event:")
		? (text
				.split("\n")
				.find((line) => line.startsWith("data:"))
				?.slice(5)
				.trim() ?? "{}")
		: text;
	return { status: response.status, headers: response.headers, body: JSON.parse(raw) as Record<string, unknown> };
}

export function buildRpcRequest(method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}, url = "https://chat.acme.test/mcp"): Request {
	return new Request(url, {
		method: "POST",
		headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: "Bearer valid-jwt", ...headers },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
	});
}

function makeAuthStub(tokenCfg: TokenConfig) {
	return stub(Auth.Auth, {
		oauthMetadata: (req) => Effect.succeed(protectedResourceMetadataResponse("https://chat.acme.test", req.method)),
		verifyMcpRequest: (req) => {
			if (!tokenCfg.ok) {
				return Effect.succeed({
					ok: false as const,
					response: new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Unauthorized" }, id: null }), {
						status: tokenCfg.status ?? 401,
						headers: { "Content-Type": "application/json", "WWW-Authenticate": 'Bearer resource_metadata="https://chat.acme.test/.well-known/oauth-protected-resource/mcp"' },
					}),
				});
			}
			return Effect.succeed({
				ok: true as const,
				claims: {
					userId: tokenCfg.userId,
					clientId: tokenCfg.clientId ?? "claude-code",
					scopes: new Set(tokenCfg.scopes),
					token: req.headers.get("authorization")?.slice(7) ?? "tok",
				},
			});
		},
	});
}

function makeReportsStub(hit: (name: string) => void, overrides?: Partial<AdminReports.AdminReports["Service"]>) {
	type Reports = AdminReports.AdminReports["Service"];
	return stub(AdminReports.AdminReports, {
		summary: Effect.sync(() => (hit("reports.summary"), { pendingRequests: 2, invited: 5 })),
		overview: (days) =>
			Effect.sync(() => {
				hit("reports.overview");
				return expected<Effect.Success<ReturnType<Reports["overview"]>>>({
					days: [],
					people: [
						{ id: "u1", name: "Boss", credits: 100, replies: 5, today: { used: 10, limit: 100 } },
						{ id: "u2", name: "May", credits: 20, replies: 2, today: { used: 5, limit: 100 } },
					],
					pendingRequests: 2,
					creditsPerUsd: 1000,
					today: { active: 2, replies: 7, credits: days, outOfCredits: 0 },
				});
			}),
		people: Effect.sync(() => (hit("reports.people"), TEST_PEOPLE)),
		person: (id) =>
			Effect.sync(() => {
				hit("reports.person");
				if (id === "missing") return Option.none();
				return Option.some(
					expected<Option.Option.Value<Effect.Success<ReturnType<Reports["person"]>>>>({
						person: TEST_PEOPLE[0],
						days: [],
						models: [],
						sessions: [],
						chats: 3,
						pendingTeams: [],
						pendingWorkspaces: [],
					}),
				);
			}),
		requests: Effect.sync(
			() => (
				hit("reports.requests"),
				{
					pending: [expected<Effect.Success<Reports["requests"]>["pending"][number]>({ id: 1 })],
					decided: [expected<Effect.Success<Reports["requests"]>["decided"][number]>({ id: 2 })],
				}
			),
		),
		activity: () =>
			Effect.sync(() => {
				hit("reports.activity");
				const actor = { id: "u1", name: "Boss", email: "boss@acme.test" };
				return {
					events: [
						{ id: 10, at: "2026-12-01T00:00:00.000Z", actor, action: "invite", target: null, before: null, after: null },
						{ id: 9, at: "2026-11-30T00:00:00.000Z", actor, action: "invite", target: null, before: null, after: null },
					],
					next: null,
					person: null,
				};
			}),
		...overrides,
	});
}

function makeActionsStub(spy: SpyState, cfg: { appName: string; microsoftEnabled: boolean }, overrides?: Partial<AdminActions.AdminActions["Service"]>) {
	const okVoid = (name: string) => () => Effect.sync(() => spy.hit(name));
	return stub(AdminActions.AdminActions, {
		settings: Effect.sync(() => (spy.hit("actions.settings"), SETTINGS_SNAPSHOT)),
		microsoftSignIn: Effect.sync(
			() => (
				spy.hit("actions.microsoftSignIn"),
				{
					enabled: cfg.microsoftEnabled,
					tenantId: "t1",
					clientId: "c1",
					signUps: "invited" as const,
					allowedDomains: ["acme.test"],
					hasSecret: true,
					secretUnreadable: false,
					updatedAt: null,
				}
			),
		),
		emailSignIn: () => Effect.sync(() => (spy.hit("actions.emailSignIn"), { enabled: true, signedInWithMicrosoft: true })),
		emailSettings: Effect.sync(() => (spy.hit("actions.emailSettings"), { source: "none" as const, smtp: null, cloudflareFrom: null, defaultSenderName: "Acme" })),
		tools: Effect.sync(() => (spy.hit("actions.tools"), [TEST_CHAT_TOOL])),
		patchOrgSettings: (_actor, patch) =>
			Effect.gen(function* () {
				spy.hit("actions.patchOrgSettings");
				spy.seenSources.push(yield* AdminEvents.EventSourceRef);
				spy.settingPatches.push(patch);
				return {
					settings: SETTINGS_SNAPSHOT,
					appName: patch.appName ?? cfg.appName,
					chatTools: (patch.chatTools ?? []).map((t) => ({ ...TEST_CHAT_TOOL, name: t.name, enabled: t.enabled ?? true })),
				};
			}),
		setDailyCredits: (_actor, id, credits) =>
			Effect.gen(function* () {
				spy.hit("actions.setDailyCredits");
				spy.seenSources.push(yield* AdminEvents.EventSourceRef);
				if (id === "ghost") return yield* new AdminActions.NoOne();
				spy.creditUpdates.push({ id, credits });
			}),
		grant: okVoid("actions.grant"),
		invite: (_a, _origin, input) => Effect.sync(() => (spy.hit("actions.invite"), { invited: input.emails.length, notSent: [] })),
		sendInvite: okVoid("actions.sendInvite"),
		removeInvite: okVoid("actions.removeInvite"),
		answer: okVoid("actions.answer"),
		setRoleByActor: okVoid("actions.setRoleByActor"),
		banByActor: okVoid("actions.banByActor"),
		unbanByActor: okVoid("actions.unbanByActor"),
		signOutByActor: okVoid("actions.signOutByActor"),
		unlinkMicrosoft: okVoid("actions.unlinkMicrosoft"),
		createSkill: (_actor, input) =>
			Effect.gen(function* () {
				spy.hit("actions.createSkill");
				spy.seenSources.push(yield* AdminEvents.EventSourceRef);
				return { ok: true as const, skill: { ...TEST_SKILL, ...input } };
			}),
		updateSkill: (_actor, id, changes) =>
			Effect.sync(
				() => (
					spy.hit("actions.updateSkill"),
					id === 999 ? { ok: false as const, status: 404 as const, error: "This skill was deleted." } : { ok: true as const, skill: { ...TEST_SKILL, ...changes, id } }
				),
			),
		setSkillEnabled: () => Effect.sync(() => (spy.hit("actions.setSkillEnabled"), "ok" as const)),
		deleteSkill: (_actor, id) => Effect.sync(() => (spy.hit("actions.deleteSkill"), id !== 999)),
		...overrides,
	});
}

function makeTeamsStub(spy: SpyState, teamScope: Option.Option<Teams.AdminScope>, overrides?: Partial<Teams.Teams["Service"]>) {
	const teamOf = (id: string, name: string, description: string, archived: boolean) =>
		expected<Effect.Success<ReturnType<Teams.Teams["Service"]["get"]>>>({
			id,
			name,
			description,
			archived,
			createdAt: "2026-12-01T00:00:00.000Z",
			members: [],
			invites: [],
			grantCount: 1,
			canOrganise: true,
			canChangePeople: true,
		});
	return stub(Teams.Teams, {
		adminScope: () => Effect.succeed(teamScope),
		list: () => Effect.sync(() => (spy.hit("teams.list"), [{ id: "t1", name: "Ops", description: "", memberCount: 3, adminCount: 1, inviteCount: 1, archived: false }])),
		get: (_actor, id) => Effect.sync(() => (spy.hit("teams.get"), teamOf(id, "Ops", "", false))),
		create: (_actor, input) => Effect.sync(() => (spy.hit("teams.create"), spy.teamOps.push(`create:${input.name}`), teamOf("t-new", input.name, input.description, false))),
		update: (_actor, id, changes) =>
			Effect.sync(() => (spy.hit("teams.update"), spy.teamOps.push(`update:${id}:${changes.name ?? ""}`), teamOf(id, changes.name ?? "Ops", changes.description ?? "", false))),
		archive: (_actor, id) => Effect.sync(() => (spy.hit("teams.archive"), spy.teamOps.push(`archive:${id}`), teamOf(id, "Ops", "", true))),
		restore: (_actor, id) => Effect.sync(() => (spy.hit("teams.restore"), spy.teamOps.push(`restore:${id}`), teamOf(id, "Ops", "", false))),
		setMember: (_actor, _tid, userId) => (spy.hit("teams.setMember"), userId === "missing" ? Effect.fail(new Teams.TeamRefused({ reason: "no-account" })) : Effect.succeed(null)),
		removeMember: () => Effect.sync(() => (spy.hit("teams.removeMember"), null)),
		invite: (_a, _tid, email) =>
			Effect.sync(() => (spy.hit("teams.invite"), email.startsWith("exist") ? { added: true as const, team: null } : { invited: true as const, team: null })),
		cancelInvite: () => Effect.sync(() => (spy.hit("teams.cancelInvite"), null)),
		remove: () => Effect.sync(() => spy.hit("teams.remove")),
		...overrides,
	});
}

/** Builds a self-contained `McpServer` instance backed by narrow domain adapters. */
export function testMcpServer(options: TestMcpOptions = {}) {
	const account = options.account ?? Option.some<Accounts.AccountStatus>({ id: "admin-1", email: "boss@acme.test", name: "Boss", role: "admin", banned: false });
	const teamScope = options.teamScope ?? Option.none<Teams.AdminScope>();
	const appName = options.appName ?? "Acme Chat";
	const ragEnabled = options.ragEnabled ?? true;
	const microsoftEnabled = options.microsoftEnabled ?? true;
	const tokenCfg: TokenConfig = options.token ?? { ok: true, userId: "admin-1", clientId: "claude-code", scopes: ["openid", "mcp:read", "mcp:write"] };
	const backendHits: string[] = [];
	const spy: SpyState = { hit: (name) => void backendHits.push(name), seenSources: [], creditUpdates: [], settingPatches: [], teamOps: [] };
	const deps = Layer.mergeAll(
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
		stub(Accounts.Accounts, { statusOf: () => Effect.succeed(account), isAdmin: () => Effect.succeed(Option.isSome(account) && account.value.role === "admin") }),
		makeAuthStub(tokenCfg),
		makeReportsStub(spy.hit, options.reports),
		stub(AdminWorkspaces.AdminWorkspaces, {
			report: Effect.sync(
				() => (
					spy.hit("workspaces.report"),
					{ org: [], private: { workspaces: 4, documents: { reading: 0, ready: 10, failed: 0 }, costUsd: 0.12, errors: [], dashboardCount: 1 } }
				),
			),
			documentLog: (wid, did) =>
				Effect.sync(
					() => (
						spy.hit("workspaces.documentLog"),
						wid === "org-1"
							? Option.some(
									expected<Option.Option.Value<Effect.Success<ReturnType<AdminWorkspaces.AdminWorkspaces["Service"]["documentLog"]>>>>({ document: { id: did }, steps: [] }),
								)
							: Option.none()
					),
				),
			...options.workspaces,
		}),
		makeActionsStub(spy, { appName, microsoftEnabled }, options.actions),
		makeTeamsStub(spy, teamScope, options.teams),
		stub(Skills.Skills, {
			list: Effect.sync(() => (spy.hit("skills.list"), [TEST_SKILL])),
			get: (id) => Effect.sync(() => (spy.hit("skills.get"), id === TEST_SKILL.id ? Option.some(TEST_SKILL) : Option.none())),
			...options.skills,
		}),
	);
	const mcpLayer = McpServer.layer.pipe(Layer.provide(deps));
	const handle = (request: Request) => Effect.runPromise(McpServer.McpServer.use((mcp) => mcp.handle(request)).pipe(Effect.provide(mcpLayer)));
	const rpc = async (method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}, url = "https://chat.acme.test/mcp") =>
		parseMcpResponse(await handle(buildRpcRequest(method, params, headers, url)));
	const callTool = async (name: string, args: Record<string, unknown> = {}) =>
		(await rpc("tools/call", { name, arguments: args })).body.result as { isError?: boolean; content: { type: string; text?: string }[] };
	return { layer: mcpLayer, handle, rpc, callTool, backendHits, ...spy };
}
