/**
 * Behavioral coverage for all 24 refactored MCP tools (reports, people, teams, config, skills),
 * response compaction + size capping (payload.ts), error masking, and privacy / atomicity invariants.
 */
import * as PgClient from "@effect/sql-pg/PgClient";
import { assert, describe, it } from "@effect/vitest";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import * as AdminActions from "../admin/AdminActions.ts";
import * as AdminEvents from "../admin/AdminEvents.ts";
import * as AdminReports from "../admin/AdminReports.ts";
import type { Person } from "../admin/people.ts";
import * as Auth from "../auth/Auth.ts";
import * as Branding from "../branding/Branding.ts";
import * as Models from "../models/Models.ts";
import type { Services } from "../runtime/layer.ts";
import * as Settings from "../settings/Settings.ts";
import * as Skills from "../skills.ts";
import * as Teams from "../teams/Teams.ts";
import { expected } from "../test-json.ts";
import type { AdminToolEntry } from "../tools/ToolRegistry.ts";
import * as AdminWorkspaces from "../workspaces/admin.ts";
import { ALL_MCP_TOOLS, findToolByName } from "./catalog.ts";
import { compactValue, MAX_MCP_RESPONSE_BYTES, serializeToolOutput } from "./payload.ts";
import { ALL_MCP_FEATURES, executeToolEffect, type McpCallContext } from "./tool.ts";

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

const SKILL: Skills.SkillDetail = {
	id: 7,
	name: "tone",
	description: "Plain writing",
	automatic: false,
	enabled: true,
	body: "Write clear, concise answers.",
	source: "---\nname: tone\n---\nWrite clear, concise answers.",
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
	config: { maxResults: 5 },
	configValid: true,
	fields: [{ key: "maxResults", label: "Max results", kind: "number" }],
	requires: [],
	settingsLink: { tab: "tools", label: "Tools" },
	prerequisite: { met: true },
	updatedBy: "Boss",
	updatedAt: "2026-12-01T00:00:00.000Z",
};

const PEOPLE: Person[] = [
	{
		id: "u1",
		name: "Boss",
		email: "boss@acme.test",
		role: "admin",
		status: "active",
		note: "",
		invitedAt: null,
		invitedBy: null,
		joinedAt: "2026-10-01T00:00:00.000Z",
		lastActive: "2026-12-01T00:00:00.000Z",
		dailyCredits: null,
		banReason: null,
		banExpires: null,
		today: { used: 10, limit: 100, extra: 0 },
		week: 50,
		microsoft: false,
	},
	{
		id: "pending@acme.test",
		name: "pending",
		email: "pending@acme.test",
		role: "user",
		status: "invited",
		note: "Finance",
		invitedAt: "2026-11-15T00:00:00.000Z",
		invitedBy: "Boss",
		joinedAt: null,
		lastActive: null,
		dailyCredits: 250,
		banReason: null,
		banExpires: null,
		today: { used: 0, limit: 250, extra: 0 },
		week: 0,
		microsoft: false,
	},
];

const CTX: McpCallContext = {
	principal: { id: "admin-1", email: "boss@acme.test", name: "Boss", role: "admin", adminScope: "org", banned: false },
	actor: { id: "admin-1", email: "boss@acme.test" },
	origin: "https://chat.acme.test",
	scopes: new Set(["openid", "mcp:read", "mcp:write"]),
	clientId: "claude-code",
	features: ALL_MCP_FEATURES,
};

function createRunner(
	overrides: {
		personViewerIds?: (string | undefined)[];
		savedSkills?: Skills.SkillInput[];
		settingMutations?: string[];
		teamOps?: string[];
		resentEmails?: string[];
		events?: AdminEvents.AdminEvent[];
		skillGet?: (id: number) => Option.Option<Skills.SkillDetail>;
		skillSaveResult?: Skills.SaveResult;
		skillSetEnabled?: "ok" | "empty" | "missing";
		skillRemove?: boolean;
		inviteTaken?: string[];
	} = {},
) {
	const personViewerIds = overrides.personViewerIds ?? [];
	const savedSkills = overrides.savedSkills ?? [];
	const settingMutations = overrides.settingMutations ?? [];
	const teamOps = overrides.teamOps ?? [];
	const resentEmails = overrides.resentEmails ?? [];
	const events = overrides.events ?? [];

	const sqlStub = Object.assign(
		(strings: TemplateStringsArray) => {
			const query = strings.join("?").toLowerCase();
			if (query.includes("to_regclass")) return Effect.succeed([{ has_consent: true, has_refresh: true, has_access: true, has_verifications: true }]);
			if (query.includes("pg_advisory_xact_lock")) return Effect.succeed([{ pg_advisory_xact_lock: "" }]);
			if (query.includes("select default_daily_credits")) return Effect.succeed([{ default_daily_credits: 150, credits_per_usd: 2000 }]);
			if (query.includes("select count(*)::int")) return Effect.succeed([{ count: 2 }]);
			if (query.includes("select id, email, role, banned")) {
				return Effect.succeed([{ id: "u2", email: "may@acme.test", role: "user", banned: false, banReason: null, banExpires: null }]);
			}
			return Effect.succeed([]);
		},
		{ withTransaction: <A, E, R>(effect: Effect.Effect<A, E, R>) => effect },
	) as unknown as PgClient.PgClient;

	const layer = Layer.mergeAll(
		Layer.succeed(PgClient.PgClient, sqlStub),
		stub(Branding.Branding, { appName: Effect.succeed("Acme Chat") }),
		stub(Settings.Settings, { get: Effect.succeed(SETTINGS) }),
		stub(Models.Models, {
			privateModels: Effect.succeed([{ id: "openai/gpt-5-mini", name: "GPT-5 Mini", provider: "openai", description: "Fast", readsPdf: false }]),
		}),
		stub(AdminEvents.AdminEvents, { record: (event) => Effect.sync(() => void events.push(event)) }),
		stub(Auth.Auth, {
			forgetUser: () => Effect.void,
			forgetSession: () => Effect.void,
			revokeUserOAuthTokens: () => Effect.void,
		}),
		stub(AdminReports.AdminReports, {
			summary: Effect.succeed({ pendingRequests: 1, invited: 2 }),
			overview: (days) =>
				Effect.succeed(
					expected<Effect.Success<ReturnType<AdminReports.AdminReports["Service"]["overview"]>>>({
						days: [],
						people: [
							{ id: "u1", name: "Boss", credits: 100, replies: 5, today: { used: 10, limit: 100 } },
							{ id: "u2", name: "May", credits: 50, replies: 2, today: { used: 5, limit: 100 } },
						],
						pendingRequests: 1,
						creditsPerUsd: 1000,
						today: { active: 2, replies: 7, credits: days, outOfCredits: 0 },
					}),
				),
			people: Effect.succeed(PEOPLE),
			person: (id, viewerId) => {
				personViewerIds.push(viewerId);
				if (id === "missing") return Effect.succeed(Option.none());
				return Effect.succeed(
					Option.some(
						expected<Option.Option.Value<Effect.Success<ReturnType<AdminReports.AdminReports["Service"]["person"]>>>>({
							person: PEOPLE[0],
							days: [],
							models: [],
							sessions: [],
							chats: 2,
							pendingTeams: [],
							pendingWorkspaces: [],
						}),
					),
				);
			},
			requests: Effect.succeed({
				pending: [expected<Effect.Success<AdminReports.AdminReports["Service"]["requests"]>["pending"][number]>({ id: 1 })],
				decided: [expected<Effect.Success<AdminReports.AdminReports["Service"]["requests"]>["decided"][number]>({ id: 2 })],
			}),
			activity: (query) =>
				Effect.succeed({
					events: [
						{ id: 10, at: "2026-12-01T00:00:00.000Z", actor: { id: "u1", name: "Boss", email: "boss@acme.test" }, action: "invite", target: null, before: null, after: null },
						{ id: 9, at: "2026-11-30T00:00:00.000Z", actor: { id: "u1", name: "Boss", email: "boss@acme.test" }, action: "invite", target: null, before: null, after: null },
					],
					next: null,
					person: query.person !== undefined && query.person !== "" ? { id: query.person, name: "May", email: "may@acme.test" } : null,
				}),
		}),
		stub(AdminWorkspaces.AdminWorkspaces, {
			report: Effect.succeed({
				org: [],
				private: {
					workspaces: 3,
					documents: { reading: 0, ready: 5, failed: 3 },
					costUsd: 0.42,
					dashboardCount: 2,
					errors: [
						{ error: "OpenRouter timeout while reading Secret Deal.pdf", documents: 1 },
						{ error: "Unsupported format for Q4 Board Deck.docx", documents: 1 },
						{ error: "Rate limit exceeded on upstream provider", documents: 1 },
					],
				},
			}),
			documentLog: (workspaceId, documentId) =>
				workspaceId === "org-1"
					? Effect.succeed(
							Option.some(
								expected<Option.Option.Value<Effect.Success<ReturnType<AdminWorkspaces.AdminWorkspaces["Service"]["documentLog"]>>>>({ document: { id: documentId }, steps: [] }),
							),
						)
					: Effect.succeed(Option.none()),
		}),
		stub(AdminActions.AdminActions, {
			settings: Effect.succeed(
				expected<Effect.Success<AdminActions.AdminActions["Service"]["settings"]>>({
					...SETTINGS,
					admins: [],
					models: [{ id: "openai/gpt-5-mini", name: "GPT-5 Mini" }],
				}),
			),
			microsoftSignIn: Effect.succeed(
				expected<Effect.Success<AdminActions.AdminActions["Service"]["microsoftSignIn"]>>({
					enabled: true,
					tenantId: "t1",
					clientId: "c1",
					signUps: "invited",
					allowedDomains: ["acme.test"],
					hasSecret: true,
					secretUnreadable: false,
					updatedAt: null,
					clientSecret: "SHOULD_BE_STRIPPED",
				}),
			),
			emailSignIn: () => Effect.succeed({ enabled: true, signedInWithMicrosoft: true }),
			emailSettings: Effect.succeed(
				expected<Effect.Success<AdminActions.AdminActions["Service"]["emailSettings"]>>({
					source: "smtp",
					smtp: {
						provider: "custom",
						host: "smtp.acme.test",
						port: 587,
						tls: "starttls",
						fromEmail: "no-reply@acme.test",
						username: "mailer",
						senderName: "Acme",
						hasPassword: true,
						passwordUnreadable: false,
						updatedAt: null,
						updatedBy: null,
						password: "SHOULD_BE_STRIPPED",
					},
					cloudflareFrom: null,
					defaultSenderName: "Acme",
				}),
			),
			updateSettings: (_actor, input) => {
				settingMutations.push(`credits:${input.defaultDailyCredits}/${input.creditsPerUsd}`);
				return Effect.succeed({ ...SETTINGS, ...input });
			},
			setOrgDailyCredits: (_a, v) => {
				settingMutations.push(`org:${String(v)}`);
				return Effect.succeed(SETTINGS);
			},
			setPdfReading: (_a, v) => {
				settingMutations.push(`pdf:${String(v)}`);
				return Effect.succeed(SETTINGS);
			},
			setCompactionModel: (_a, v) => {
				settingMutations.push(`compaction:${v}`);
				return Effect.succeed(SETTINGS);
			},
			setTitleModel: (_a, v) => {
				settingMutations.push(`title:${v}`);
				return Effect.succeed(SETTINGS);
			},
			setSuggestionsModel: (_a, v) => {
				settingMutations.push(`suggestions:${v}`);
				return Effect.succeed(SETTINGS);
			},
			setSuggestionsUseChatModel: (_a, v) => {
				settingMutations.push(`suggestionsChat:${String(v)}`);
				return Effect.succeed(SETTINGS);
			},
			setAutoCostTier: (_a, v) => {
				settingMutations.push(`tier:${v}`);
				return Effect.succeed(SETTINGS);
			},
			setSchedulesEnabled: (_a, v) => {
				settingMutations.push(`schedules:${String(v)}`);
				return Effect.succeed(SETTINGS);
			},
			setMaxSchedulesPerUser: (_a, v) => {
				settingMutations.push(`maxSchedules:${v}`);
				return Effect.succeed(SETTINGS);
			},
			setTimezone: (_a, v) => {
				settingMutations.push(`tz:${v}`);
				return Effect.succeed(SETTINGS);
			},
			setMaxFileMb: (_a, v) => {
				settingMutations.push(`fileMb:${v}`);
				return Effect.succeed(SETTINGS);
			},
			setMaxDocumentMb: (_a, v) => {
				settingMutations.push(`docMb:${v}`);
				return Effect.succeed(SETTINGS);
			},
			setAppName: (_a, v) => {
				settingMutations.push(`appName:${v}`);
				return Effect.succeed(v);
			},
			tools: Effect.succeed([CHAT_TOOL]),
			setTool: (_a, name, change) => {
				settingMutations.push(`tool:${name}:${String(change.enabled)}`);
				return Effect.succeed({ ...CHAT_TOOL, name, enabled: change.enabled ?? true });
			},
			invite: (_a, _origin, input) => {
				const taken = overrides.inviteTaken?.filter((email) => input.emails.includes(email)) ?? [];
				if (taken.length > 0) return Effect.succeed({ taken });
				return Effect.succeed({ invited: input.emails.length, notSent: [] });
			},
			sendInvite: (_a, _origin, email) => {
				resentEmails.push(email);
				return Effect.void;
			},
			removeInvite: () => Effect.void,
			setDailyCredits: () => Effect.void,
			grant: () => Effect.void,
			answer: () => Effect.void,
			unlinkMicrosoft: () => Effect.void,
		}),
		stub(Skills.Skills, {
			list: Effect.succeed([SKILL]),
			get: (id) => {
				if (overrides.skillGet) return Effect.succeed(overrides.skillGet(id));
				return Effect.succeed(id === SKILL.id ? Option.some(SKILL) : Option.none());
			},
			save: (input) => {
				savedSkills.push(input);
				if (overrides.skillSaveResult) return Effect.succeed(overrides.skillSaveResult);
				return Effect.succeed({ ok: true as const, skill: { ...SKILL, ...input, id: input.id ?? 9 } });
			},
			setEnabled: () => Effect.succeed(overrides.skillSetEnabled ?? "ok"),
			remove: () => Effect.succeed(overrides.skillRemove ?? true),
		}),
		stub(Teams.Teams, {
			list: () => Effect.succeed([{ id: "t1", name: "Ops", description: "", memberCount: 2, adminCount: 1, inviteCount: 0, archived: false }]),
			get: (_a, id) =>
				Effect.succeed(
					expected<Effect.Success<ReturnType<Teams.Teams["Service"]["get"]>>>({
						id,
						name: "Ops",
						description: "",
						archived: false,
						createdAt: "2026-12-01T00:00:00.000Z",
						members: [],
						invites: [],
						grantCount: 1,
						canOrganise: true,
						canChangePeople: true,
					}),
				),
			create: (_a, input) => {
				teamOps.push(`create:${input.name}`);
				return Effect.succeed(
					expected<Effect.Success<ReturnType<Teams.Teams["Service"]["create"]>>>({
						id: "t-new",
						name: input.name,
						description: input.description,
						archived: false,
						canOrganise: true,
						canChangePeople: true,
					}),
				);
			},
			update: (_a, id, changes) => {
				teamOps.push(`update:${id}:${changes.name ?? ""}`);
				return Effect.succeed(
					expected<Effect.Success<ReturnType<Teams.Teams["Service"]["update"]>>>({
						id,
						name: changes.name ?? "Ops",
						description: "",
						archived: false,
						canOrganise: true,
						canChangePeople: true,
					}),
				);
			},
			archive: (_a, id) => {
				teamOps.push(`archive:${id}`);
				return Effect.succeed(
					expected<Effect.Success<ReturnType<Teams.Teams["Service"]["archive"]>>>({ id, name: "Ops", description: "", archived: true, canOrganise: true, canChangePeople: true }),
				);
			},
			restore: (_a, id) => {
				teamOps.push(`restore:${id}`);
				return Effect.succeed(
					expected<Effect.Success<ReturnType<Teams.Teams["Service"]["restore"]>>>({ id, name: "Ops", description: "", archived: false, canOrganise: true, canChangePeople: true }),
				);
			},
			setMember: () => Effect.succeed(null),
			removeMember: () => Effect.succeed(null),
			invite: (_a, _tid, email) => Effect.succeed(email.startsWith("exist") ? { added: true as const, team: null } : { invited: true as const, team: null }),
			cancelInvite: () => Effect.succeed(null),
			remove: () => Effect.void,
		}),
	);

	const rt = ManagedRuntime.make(layer) as unknown as ManagedRuntime.ManagedRuntime<Services, never>;
	const call = async (name: string, input: Record<string, unknown> = {}) => {
		const tool = findToolByName(name);
		if (tool === undefined) throw new Error(`tool ${name} should exist`);
		return executeToolEffect((effect) => rt.runPromiseExit(effect), tool.run(input, CTX), name);
	};
	return { call, dispose: () => rt.dispose(), personViewerIds, savedSkills, settingMutations, teamOps, resentEmails, events };
}

function parseText(res: { content: { type: string; text?: string }[] }): Record<string, unknown> {
	const first = res.content.at(0);
	return JSON.parse(first?.type === "text" && first.text !== undefined ? first.text : "{}") as Record<string, unknown>;
}

describe("MCP refactored tool catalog & response hygiene", () => {
	it("registers 24 tools and enforces privacy boundaries, pagination, and compaction on reports", async () => {
		assert.strictEqual(ALL_MCP_TOOLS.length, 24);
		const runner = createRunner();
		try {
			// get_usage_overview includes pendingInvites and caps topPeople.
			const overview = parseText(await runner.call("get_usage_overview", { days: 7, topPeople: 1 }));
			assert.strictEqual(overview.pendingInvites, 2);
			assert.strictEqual(overview.totalPeople, 2);
			assert.strictEqual((overview.people as unknown[]).length, 1);

			// list_admin_activity paginates with limit and sets next cursor accurately.
			const activity = parseText(await runner.call("list_admin_activity", { limit: 1, person: "u1" }));
			assert.strictEqual((activity.events as unknown[]).length, 1);
			assert.strictEqual(activity.next, 10);

			// list_org_workspaces emits coarse errorCategories, never raw private workspace error strings.
			const ws = await runner.call("list_org_workspaces");
			const wsText = ws.content[0]?.type === "text" ? ws.content[0].text : "";
			assert.notInclude(wsText, "Secret Deal.pdf");
			assert.notInclude(wsText, "Q4 Board Deck.docx");
			assert.deepStrictEqual((JSON.parse(wsText) as { private: { errorCategories: unknown[] } }).private.errorCategories, [
				{ category: "provider", documents: 1 },
				{ category: "timeout", documents: 1 },
				{ category: "unsupported_file", documents: 1 },
			]);

			// get_document_log succeeds for org workspace and errors for private/missing.
			assert.isNotTrue((await runner.call("get_document_log", { workspaceId: "org-1", documentId: "d1" })).isError);
			assert.isTrue((await runner.call("get_document_log", { workspaceId: "priv-1", documentId: "d1" })).isError);
		} finally {
			await runner.dispose();
		}
	});

	it("handles people search/lookup, invite resendExisting, credit validation, and user moderation", async () => {
		const runner = createRunner();
		try {
			// list_people filters and drops redundant org settings blob.
			const filtered = parseText(await runner.call("list_people", { status: "invited", query: "pending" }));
			assert.strictEqual(filtered.total, 1);
			assert.isFalse(filtered.hasMore);
			assert.isUndefined(filtered.settings);

			// get_person omits viewerId (privacy) and drops org settings blob.
			const personOk = await runner.call("get_person", { id: "u1" });
			assert.isNotTrue(personOk.isError);
			assert.deepStrictEqual(runner.personViewerIds, [undefined]);
			assert.isUndefined(parseText(personOk).settings);
			assert.isTrue((await runner.call("get_person", { id: "missing" })).isError);

			// list_credit_requests status filtering.
			assert.isUndefined(parseText(await runner.call("list_credit_requests", { status: "pending" })).decided);
			assert.isUndefined(parseText(await runner.call("list_credit_requests", { status: "decided" })).pending);

			// adjust_credits validates extra_today rejects null/0 credits.
			assert.isTrue((await runner.call("adjust_credits", { mode: "extra_today", entries: [{ id: "u2", credits: null }] })).isError);
			assert.isNotTrue((await runner.call("adjust_credits", { mode: "extra_today", entries: [{ id: "u2", credits: 50 }] })).isError);

			// decide_credit_requests validates credits iff approved.
			assert.isTrue((await runner.call("decide_credit_requests", { decisions: [{ requestId: 1, status: "approved" }] })).isError);
			assert.isTrue((await runner.call("decide_credit_requests", { decisions: [{ requestId: 1, status: "declined", credits: 10 }] })).isError);
			assert.isNotTrue(
				(
					await runner.call("decide_credit_requests", {
						decisions: [
							{ requestId: 1, status: "approved", credits: 25 },
							{ requestId: 2, status: "declined" },
						],
					})
				).isError,
			);

			// update_user requires role or unban, and supports both.
			assert.isTrue((await runner.call("update_user", { userId: "u2" })).isError);
			assert.isNotTrue((await runner.call("update_user", { userId: "u2", role: "admin", unban: true })).isError);
			assert.isNotTrue((await runner.call("ban_user", { userId: "u2", reason: "done", days: 3 })).isError);
			assert.isNotTrue((await runner.call("revoke_user_access", { userId: "u2", target: "sessions" })).isError);
			assert.isNotTrue((await runner.call("revoke_user_access", { userId: "u2", target: "microsoft" })).isError);
			assert.isNotTrue((await runner.call("remove_invite", { emails: ["pending@acme.test"] })).isError);
		} finally {
			await runner.dispose();
		}

		// invite_people with resendExisting resends pending invites and creates fresh ones; fails on existing accounts.
		const resendRunner = createRunner({ inviteTaken: ["pending@acme.test"] });
		try {
			const failedWithoutFlag = await resendRunner.call("invite_people", { emails: ["pending@acme.test"] });
			assert.isTrue(failedWithoutFlag.isError);

			const resent = parseText(await resendRunner.call("invite_people", { emails: ["pending@acme.test", "fresh@acme.test"], sendEmail: true, resendExisting: true }));
			assert.strictEqual(resent.invited, 1);
			assert.deepStrictEqual(resent.resent, ["pending@acme.test"]);
			assert.deepStrictEqual(resendRunner.resentEmails, ["pending@acme.test"]);
		} finally {
			await resendRunner.dispose();
		}

		const accountTakenRunner = createRunner({ inviteTaken: ["boss@acme.test"] });
		try {
			const err = await accountTakenRunner.call("invite_people", { emails: ["boss@acme.test"], resendExisting: true });
			assert.isTrue(err.isError);
		} finally {
			await accountTakenRunner.dispose();
		}
	});

	it("handles consolidated team and skill lifecycles while stripping UI/duplicate fields", async () => {
		const runner = createRunner();
		try {
			// get_teams strips UI flags on detail lookup.
			const detail = parseText(await runner.call("get_teams", { teamId: "t1" }));
			assert.isUndefined(detail.canOrganise);
			assert.isUndefined(detail.canChangePeople);

			// save_team create, update+archive order, restore+update order, and invalid cross-field calls.
			assert.isTrue((await runner.call("save_team", { name: "Missing Admin" })).isError);
			assert.isTrue((await runner.call("save_team", { teamId: "t1", adminUserId: "u2" })).isError);
			assert.isNotTrue((await runner.call("save_team", { name: "Ops", adminUserId: "u2" })).isError);
			assert.isNotTrue((await runner.call("save_team", { teamId: "t1", name: "Ops 2", archived: true })).isError);
			assert.isNotTrue((await runner.call("save_team", { teamId: "t1", name: "Ops 3", archived: false })).isError);
			assert.deepStrictEqual(runner.teamOps, ["create:Ops", "update:t1:Ops 2", "archive:t1", "restore:t1", "update:t1:Ops 3"]);

			// set_team_members & remove_team_members unify user IDs and emails in one batch.
			const added = parseText(
				await runner.call("set_team_members", {
					teamId: "t1",
					members: [
						{ id: "u2", role: "member" },
						{ id: "exist@acme.test", role: "member" },
						{ id: "fresh@acme.test", role: "admin" },
						{ id: "bad@@email", role: "member" },
					],
				}),
			);
			assert.strictEqual((added.updated as unknown[]).length, 3);
			assert.strictEqual((added.failed as unknown[]).length, 1);

			const removed = parseText(await runner.call("remove_team_members", { teamId: "t1", ids: ["u2", "fresh@acme.test", "bad@@email"] }));
			assert.strictEqual((removed.removed as unknown[]).length, 2);
			assert.strictEqual((removed.failed as unknown[]).length, 1);
			assert.isNotTrue((await runner.call("delete_team", { teamId: "t1" })).isError);

			// get_platform_skills & save_platform_skill strip duplicated source field and preserve omitted fields.
			const oneSkill = parseText(await runner.call("get_platform_skills", { id: 7 }));
			assert.strictEqual(oneSkill.body, SKILL.body);
			assert.isUndefined(oneSkill.source);
			assert.isTrue((await runner.call("get_platform_skills", { id: 999 })).isError);

			const updated = await runner.call("save_platform_skill", { id: 7, name: "renamed-tone" });
			assert.isNotTrue(updated.isError);
			assert.isUndefined(parseText(updated).source);
			assert.deepStrictEqual(runner.savedSkills[0], {
				id: 7,
				name: "renamed-tone",
				description: SKILL.description,
				automatic: SKILL.automatic,
				body: SKILL.body,
				enabled: SKILL.enabled,
				expectedUpdatedAt: SKILL.updatedAt,
			});

			// Toggle-only save_platform_skill delegates to setEnabled.
			assert.isNotTrue((await runner.call("save_platform_skill", { id: 7, enabled: false })).isError);
			assert.isTrue((await runner.call("save_platform_skill", { name: "x", description: "y", expectedUpdatedAt: "2026-12-01T00:00:00.000Z" })).isError);
			assert.isTrue((await runner.call("delete_platform_skill", { id: 999 })).isError);
			assert.isNotTrue((await runner.call("delete_platform_skill", { id: 7 })).isError);
		} finally {
			await runner.dispose();
		}

		const failRunner = createRunner({
			skillSaveResult: { ok: false, status: 400, error: "Bad skill.", errors: ["Name is invalid."] },
			skillSetEnabled: "empty",
		});
		try {
			const saveErr = await failRunner.call("save_platform_skill", { name: "x", description: "y" });
			assert.isTrue(saveErr.isError);
			assert.include(saveErr.content[0]?.type === "text" ? saveErr.content[0].text : "", "Name is invalid.");
			assert.isTrue((await failRunner.call("save_platform_skill", { id: 7, enabled: true })).isError);
		} finally {
			await failRunner.dispose();
		}
	});

	it("strips secrets and UI metadata in get_org_settings and atomically updates settings + chatTools", async () => {
		const runner = createRunner();
		try {
			// Default sections include settings, sign_in, email, chat_tools, and omit models.
			const cfg = await runner.call("get_org_settings");
			const cfgText = cfg.content[0]?.type === "text" ? cfg.content[0].text : "";
			assert.notInclude(cfgText, "SHOULD_BE_STRIPPED");
			const parsed = JSON.parse(cfgText) as { models?: unknown; chatTools: Record<string, unknown>[] };
			assert.isUndefined(parsed.models);
			assert.strictEqual(parsed.chatTools.length, 1);
			assert.isUndefined(parsed.chatTools[0]?.fields);
			assert.isUndefined(parsed.chatTools[0]?.settingsLink);

			// Requesting models returns private models explicitly.
			const withModels = parseText(await runner.call("get_org_settings", { sections: ["models"] }));
			assert.strictEqual((withModels.models as unknown[]).length, 1);

			// Empty update is rejected; invalid model fails before any mutation runs.
			assert.isTrue((await runner.call("update_org_settings", {})).isError);
			const badPatch = await runner.call("update_org_settings", { defaultDailyCredits: 250, compactionModel: "invalid/model" });
			assert.isTrue(badPatch.isError);
			assert.deepStrictEqual(runner.settingMutations, []);

			// Valid patch locks current settings row (150/2000), preserves omitted creditsPerUsd, and updates chatTools.
			const goodPatch = await runner.call("update_org_settings", {
				defaultDailyCredits: 300,
				orgDailyCredits: 5000,
				pdfTextOnServer: false,
				compactionModel: "openai/gpt-5-mini",
				titleModel: "openai/gpt-5-mini",
				suggestionsModel: "openai/gpt-5-mini",
				suggestionsUseChatModel: true,
				autoCostTier: "high",
				schedulesEnabled: false,
				maxSchedulesPerUser: 5,
				timezone: "UTC",
				maxFileMb: 20,
				maxDocumentMb: 30,
				appName: "Acme AI",
				chatTools: [{ name: "web_search", enabled: false }],
			});
			assert.isNotTrue(goodPatch.isError);
			assert.include(runner.settingMutations, "credits:300/2000");
			assert.include(runner.settingMutations, "tool:web_search:false");
		} finally {
			await runner.dispose();
		}
	});

	it("compacts null boilerplate and caps oversized tool payloads cleanly as valid JSON", () => {
		const cleaned = compactValue({ ok: true, empty: null, nested: { keep: 1, drop: null, arr: [1, null, { a: 2, b: undefined }] } });
		assert.deepStrictEqual(cleaned, { ok: true, nested: { keep: 1, arr: [1, { a: 2 }] } });

		const huge = {
			items: Array.from({ length: 500 }, (_, i) => ({ id: i, text: "x".repeat(200), nullable: null })),
		};
		const output = serializeToolOutput(huge, MAX_MCP_RESPONSE_BYTES);
		assert.isAtMost(Buffer.byteLength(output, "utf8"), MAX_MCP_RESPONSE_BYTES);
		const parsed = JSON.parse(output) as { truncated?: boolean; maxBytes?: number; items?: unknown[] };
		assert.isTrue(parsed.truncated);
		assert.strictEqual(parsed.maxBytes, MAX_MCP_RESPONSE_BYTES);
		assert.isArray(parsed.items);
	});
});
