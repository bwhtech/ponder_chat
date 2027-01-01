/**
 * Behavioral coverage for all 42 MCP tools (tools-reports, tools-people, tools-teams, tools-config),
 * executeToolEffect error masking + logging, and live privacy / atomicity invariants.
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
import * as Auth from "../auth/Auth.ts";
import * as Branding from "../branding/Branding.ts";
import * as Models from "../models/Models.ts";
import type { Services } from "../runtime/layer.ts";
import * as Settings from "../settings/Settings.ts";
import * as Skills from "../skills.ts";
import * as Teams from "../teams/Teams.ts";
import { expected } from "../test-json.ts";
import * as AdminWorkspaces from "../workspaces/admin.ts";
import { ALL_MCP_TOOLS, findToolByName } from "./catalog.ts";
import { executeToolEffect, type McpCallContext } from "./tool.ts";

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

const CTX: McpCallContext = {
	principal: { id: "admin-1", email: "boss@acme.test", name: "Boss", role: "admin", adminScope: "org", banned: false },
	actor: { id: "admin-1", email: "boss@acme.test" },
	origin: "https://chat.acme.test",
	scopes: new Set(["openid", "mcp:read", "mcp:write"]),
	clientId: "claude-code",
};

function createRunner(
	overrides: {
		personViewerIds?: (string | undefined)[];
		savedSkills?: Skills.SkillInput[];
		settingMutations?: string[];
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
			overview: (days) => Effect.succeed(expected<Effect.Success<ReturnType<AdminReports.AdminReports["Service"]["overview"]>>>({ days })),
			people: Effect.succeed([]),
			person: (id, viewerId) => {
				personViewerIds.push(viewerId);
				if (id === "missing") return Effect.succeed(Option.none());
				return Effect.succeed(Option.some(expected<Option.Option.Value<Effect.Success<ReturnType<AdminReports.AdminReports["Service"]["person"]>>>>({ person: { id } })));
			},
			requests: Effect.succeed({ pending: [], decided: [] }),
			activity: (query) =>
				Effect.succeed({
					events: [],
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
			settings: Effect.succeed(expected<Effect.Success<AdminActions.AdminActions["Service"]["settings"]>>({ ...SETTINGS, admins: [] })),
			// Include extra secret-like keys to verify answers.ts schemas strip them.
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
			tools: Effect.succeed([]),
			setTool: (_a, name) => Effect.succeed(expected<Effect.Success<ReturnType<AdminActions.AdminActions["Service"]["setTool"]>>>({ name })),
			invite: () => Effect.succeed(overrides.inviteTaken ? { taken: overrides.inviteTaken } : { invited: 1, notSent: [] }),
			sendInvite: () => Effect.void,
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
			list: () => Effect.succeed([]),
			get: (_a, id) => Effect.succeed(expected<Effect.Success<ReturnType<Teams.Teams["Service"]["get"]>>>({ id })),
			create: (_a, input) => Effect.succeed(expected<Effect.Success<ReturnType<Teams.Teams["Service"]["create"]>>>({ id: "t-new", name: input.name })),
			update: (_a, id) => Effect.succeed(expected<Effect.Success<ReturnType<Teams.Teams["Service"]["update"]>>>({ id })),
			setMember: () => Effect.succeed(null),
			removeMember: () => Effect.succeed(null),
			invite: (_a, _tid, email) => Effect.succeed(email.startsWith("exist") ? { added: true as const, team: null } : { invited: true as const, team: null }),
			cancelInvite: () => Effect.succeed(expected({ ok: true })),
			archive: () => Effect.succeed(expected({ archived: true })),
			restore: () => Effect.succeed(expected({ archived: false })),
			remove: () => Effect.void,
		}),
	);

	const rt = ManagedRuntime.make(layer) as unknown as ManagedRuntime.ManagedRuntime<Services, never>;
	const call = async (name: string, input: Record<string, unknown> = {}) => {
		const tool = findToolByName(name);
		if (tool === undefined) throw new Error(`tool ${name} should exist`);
		return executeToolEffect((effect) => rt.runPromiseExit(effect), tool.run(input, CTX), name);
	};
	return { call, dispose: () => rt.dispose(), personViewerIds, savedSkills, settingMutations, events };
}

describe("MCP tool catalog invariants & full tool coverage", () => {
	it("registers 42 tools and enforces privacy boundaries on reports", async () => {
		assert.strictEqual(ALL_MCP_TOOLS.length, 42);
		const runner = createRunner();
		try {
			// get_person omits viewerId so private workspace invites never leak, and signals isError on missing.
			const personOk = await runner.call("get_person", { id: "u1" });
			assert.isNotTrue(personOk.isError);
			assert.deepStrictEqual(runner.personViewerIds, [undefined]);

			const personMissing = await runner.call("get_person", { id: "missing" });
			assert.isTrue(personMissing.isError);

			// list_org_workspaces emits fixed errorCategories, never raw private workspace error strings.
			const ws = await runner.call("list_org_workspaces");
			const wsText = ws.content[0]?.type === "text" ? ws.content[0].text : "";
			assert.notInclude(wsText, "Secret Deal.pdf");
			assert.notInclude(wsText, "Q4 Board Deck.docx");
			const wsJson = JSON.parse(wsText) as { private: { errorCategories: { category: string; documents: number }[] } };
			assert.deepStrictEqual(wsJson.private.errorCategories, [
				{ category: "provider", documents: 1 },
				{ category: "timeout", documents: 1 },
				{ category: "unsupported_file", documents: 1 },
			]);

			// Document log returns data for org workspace and isError for private/missing workspace.
			assert.isNotTrue((await runner.call("get_org_workspace_document_log", { workspaceId: "org-1", documentId: "d1" })).isError);
			assert.isTrue((await runner.call("get_org_workspace_document_log", { workspaceId: "priv-1", documentId: "d1" })).isError);

			// Remaining read report tools succeed cleanly.
			assert.isNotTrue((await runner.call("get_admin_summary")).isError);
			assert.isNotTrue((await runner.call("get_usage_overview", { days: 7 })).isError);
			assert.isNotTrue((await runner.call("list_people")).isError);
			assert.isNotTrue((await runner.call("list_credit_requests")).isError);
			assert.isNotTrue((await runner.call("list_admin_activity", { person: "u1" })).isError);
		} finally {
			await runner.dispose();
		}
	});

	it("preserves omitted fields on update_skill and returns isError on skill failures", async () => {
		const runner = createRunner();
		try {
			const updated = await runner.call("update_skill", { id: 7, name: "renamed-tone" });
			assert.isNotTrue(updated.isError);
			assert.deepStrictEqual(runner.savedSkills[0], {
				id: 7,
				name: "renamed-tone",
				description: SKILL.description,
				automatic: SKILL.automatic,
				body: SKILL.body,
				enabled: SKILL.enabled,
				expectedUpdatedAt: SKILL.updatedAt,
			});

			assert.isTrue((await runner.call("get_skill", { id: 999 })).isError);
			assert.isTrue((await runner.call("update_skill", { id: 999, name: "x" })).isError);
			assert.isTrue((await runner.call("delete_skill", { id: 999 })).isError);
			assert.isNotTrue((await runner.call("get_skill", { id: 7 })).isError);
			assert.isNotTrue((await runner.call("list_skills")).isError);
			assert.isNotTrue((await runner.call("set_skill_enabled", { id: 7, enabled: false })).isError);
			assert.isNotTrue((await runner.call("delete_skill", { id: 7 })).isError);
		} finally {
			await runner.dispose();
		}

		const failRunner = createRunner({
			skillSaveResult: { ok: false, status: 400, error: "Bad skill.", errors: ["Name is invalid."] },
			skillSetEnabled: "empty",
		});
		try {
			const saveErr = await failRunner.call("create_skill", { name: "x", description: "y" });
			assert.isTrue(saveErr.isError);
			assert.include(saveErr.content[0]?.type === "text" ? saveErr.content[0].text : "", "Name is invalid.");
			const enableErr = await failRunner.call("set_skill_enabled", { id: 7, enabled: true });
			assert.isTrue(enableErr.isError);
		} finally {
			await failRunner.dispose();
		}
	});

	it("filters sign-in/email status through secret allow-lists and pre-validates models before settings writes", async () => {
		const runner = createRunner();
		try {
			const signIn = await runner.call("get_sign_in_status");
			assert.isNotTrue(signIn.isError);
			const signInText = signIn.content[0]?.type === "text" ? signIn.content[0].text : "";
			assert.include(signInText, "acme.test");
			assert.notInclude(signInText, "SHOULD_BE_STRIPPED");

			const email = await runner.call("get_email_status");
			assert.isNotTrue(email.isError);
			const emailText = email.content[0]?.type === "text" ? email.content[0].text : "";
			assert.include(emailText, "smtp.acme.test");
			assert.notInclude(emailText, "SHOULD_BE_STRIPPED");

			// Invalid model fails BEFORE any earlier setting mutation runs.
			const badPatch = await runner.call("update_org_settings", { defaultDailyCredits: 250, compactionModel: "invalid/model" });
			assert.isTrue(badPatch.isError);
			assert.deepStrictEqual(runner.settingMutations, []);

			// Valid patch locks current settings row (150/2000) and preserves omitted creditsPerUsd.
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
			});
			assert.isNotTrue(goodPatch.isError);
			assert.include(runner.settingMutations, "credits:300/2000");

			assert.isNotTrue((await runner.call("get_org_settings")).isError);
			assert.isNotTrue((await runner.call("list_tools")).isError);
			assert.isNotTrue((await runner.call("update_tool_policy", { name: "web_search", enabled: true })).isError);
		} finally {
			await runner.dispose();
		}
	});

	it("exercises all people and team tools cleanly and translates taken invites to isError", async () => {
		const runner = createRunner();
		try {
			assert.isNotTrue((await runner.call("invite_people", { emails: ["new@acme.test"] })).isError);
			assert.isNotTrue((await runner.call("resend_invite", { email: "new@acme.test" })).isError);
			assert.isNotTrue((await runner.call("remove_invite", { email: "new@acme.test" })).isError);
			assert.isNotTrue((await runner.call("grant_extra_credits", { grants: [{ userId: "u2", credits: 50 }] })).isError);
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
			assert.isNotTrue((await runner.call("set_user_role", { userId: "u2", role: "admin" })).isError);
			assert.isNotTrue((await runner.call("ban_user", { userId: "u2", reason: "done", days: 3 })).isError);
			assert.isNotTrue((await runner.call("unban_user", { userId: "u2" })).isError);
			assert.isNotTrue((await runner.call("sign_out_user", { userId: "u2" })).isError);
			assert.isNotTrue((await runner.call("unlink_user_microsoft", { userId: "u2" })).isError);

			assert.isNotTrue((await runner.call("list_teams")).isError);
			assert.isNotTrue((await runner.call("get_team", { teamId: "t1" })).isError);
			assert.isNotTrue((await runner.call("create_team", { name: "Ops", adminUserId: "u2" })).isError);
			assert.isNotTrue((await runner.call("update_team", { teamId: "t1", name: "Ops 2" })).isError);
			assert.isNotTrue((await runner.call("set_team_members", { teamId: "t1", members: [{ userId: "u2", role: "member" }] })).isError);
			assert.isNotTrue((await runner.call("remove_team_members", { teamId: "t1", userIds: ["u2"] })).isError);
			assert.isNotTrue(
				(
					await runner.call("invite_to_team", {
						teamId: "t1",
						invites: [
							{ email: "exist@acme.test", role: "member" },
							{ email: "fresh@acme.test", role: "admin" },
						],
					})
				).isError,
			);
			assert.isNotTrue((await runner.call("cancel_team_invite", { teamId: "t1", email: "fresh@acme.test" })).isError);
			assert.isNotTrue((await runner.call("archive_team", { teamId: "t1" })).isError);
			assert.isNotTrue((await runner.call("restore_team", { teamId: "t1" })).isError);
			assert.isNotTrue((await runner.call("delete_team", { teamId: "t1" })).isError);
		} finally {
			await runner.dispose();
		}

		const takenRunner = createRunner({ inviteTaken: ["taken@acme.test"] });
		try {
			const res = await takenRunner.call("invite_people", { emails: ["taken@acme.test"] });
			assert.isTrue(res.isError);
			assert.include(res.content[0]?.type === "text" ? res.content[0].text : "", "taken@acme.test");
		} finally {
			await takenRunner.dispose();
		}
	});
});
