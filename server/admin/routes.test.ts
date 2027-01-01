/**
 * The admin API (routes.ts) through Hono, on a runtime of stand-in services: the guards,
 * the checks of each body and query, what each route asks of its service, and the answer
 * to each refusal. The services are AdminActions.test.ts's and their own tests' to check;
 * here they only answer as the test says. The routes run behind a stand-in for the session
 * check of app.ts, which takes the person from a header.
 */
import { afterAll, afterEach, assert, describe, it } from "@effect/vitest";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import { Hono } from "hono";
import type { SignedInEnv } from "../auth.ts";
import * as Auth from "../auth/Auth.ts";
import { InvalidSettings, type MicrosoftStatus } from "../auth/microsoft.ts";
import * as SignInProviders from "../auth/SignInProviders.ts";
import * as Branding from "../branding/Branding.ts";
import * as PonderConfig from "../config.ts";
import * as EmailSettings from "../email/EmailSettings.ts";
import * as Mailer from "../email/Mailer.ts";
import * as Accounts from "../people/Accounts.ts";
import * as Invites from "../people/Invites.ts";
import type { runtime } from "../runtime/runtime.ts";
import * as Settings from "../settings/Settings.ts";
import * as Skills from "../skills.ts";
import * as Teams from "../teams/Teams.ts";
import { InvalidToolPolicy } from "../tools/ToolPolicy.ts";
import type { AdminToolEntry } from "../tools/ToolRegistry.ts";
import { expected, jsonBody } from "../test-json.ts";
import * as AdminWorkspaces from "../workspaces/admin.ts";
import * as AdminActions from "./AdminActions.ts";
import * as AdminEvents from "./AdminEvents.ts";
import * as AdminReports from "./AdminReports.ts";
import { adminApi } from "./routes.ts";

type Reports = AdminReports.AdminReports["Service"];
type Stubs = {
	accounts?: Partial<Accounts.Accounts["Service"]>;
	teams?: Partial<Teams.Teams["Service"]>;
	reports?: Partial<Reports>;
	actions?: Partial<AdminActions.AdminActions["Service"]>;
	workspaces?: Partial<AdminWorkspaces.AdminWorkspaces["Service"]>;
	skills?: Partial<Skills.Skills["Service"]>;
};

/** A service with only the methods a test needs: a call to any other is a defect, a 500. */
const stub = <I, S>(tag: Context.Key<I, S>, impl: Partial<S>) => Layer.succeed(tag, expected<S>(impl));

const RUNTIME = Symbol.for("ponder.runtime");
let installed: ReturnType<typeof runtime> | undefined;

/** What the stand-ins were asked, in order: the method's name and its arguments. */
let calls: unknown[][] = [];
const called = (name: string, ...args: unknown[]) => Effect.sync(() => void calls.push([name, ...args]));
/** The calls to one method, without its name. */
const callsTo = (name: string) => calls.filter(([one]) => one === name).map(([, ...args]) => args);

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
const MICROSOFT: MicrosoftStatus = {
	enabled: false,
	tenantId: "",
	clientId: "",
	signUps: "invited",
	allowedDomains: [],
	hasSecret: false,
	secretUnreadable: false,
	updatedAt: null,
};
const SKILL: Skills.SkillDetail = {
	id: 7,
	name: "tone",
	description: "Write plainly.",
	automatic: true,
	enabled: false,
	updatedAt: "2026-12-01T00:00:00.000Z",
	updatedBy: null,
	body: "Be brief.",
	source: "---",
};
const TOOL: AdminToolEntry = {
	name: "send_email",
	packId: null,
	label: "Send email",
	summary: "Emails people their files.",
	category: "communication",
	enabled: true,
	defaultEnabled: true,
	source: "default",
	config: { recipientScope: "self" },
	configValid: true,
	fields: [],
	requires: [],
	settingsLink: { tab: "email", label: "Email settings" },
	prerequisite: { met: false, reason: "No outgoing email sender is configured on this server." },
	updatedBy: null,
	updatedAt: null,
};
const ADMINS: Record<string, Teams.AdminScope> = { boss: "org", lead: "team" };

/** Makes the app's runtime one of stand-ins, with the test's changes to them. */
function install(stubs: Stubs = {}) {
	const layer = Layer.mergeAll(
		stub(Accounts.Accounts, {
			isAdmin: (id) => Effect.succeed(ADMINS[id] === "org"),
			statusOf: (id) =>
				Effect.succeed(
					Option.some({
						id,
						email: `${id}@example.invalid`,
						name: id,
						role: ADMINS[id] === "org" ? ("admin" as const) : ("user" as const),
						banned: false,
					}),
				),
			...stubs.accounts,
		}),
		stub(Teams.Teams, { adminScope: (id) => Effect.succeed(Option.fromNullishOr(ADMINS[id])), ...stubs.teams }),
		stub(AdminReports.AdminReports, {
			summary: Effect.succeed({ pendingRequests: 2, invited: 3 }),
			overview: (days) => Effect.as(called("overview", days), expected<Effect.Success<ReturnType<Reports["overview"]>>>({ days })),
			activity: (query) => Effect.as(called("activity", query), { events: [], next: null, person: null }),
			people: Effect.succeed(expected<Effect.Success<Reports["people"]>>([{ id: "ana" }])),
			person: (id) => Effect.succeed(id === "ana" ? Option.some(expected<Option.Option.Value<Effect.Success<ReturnType<Reports["person"]>>>>({ id: "ana" })) : Option.none()),
			requests: Effect.succeed(expected<Effect.Success<Reports["requests"]>>({ pending: [], decided: [] })),
			...stubs.reports,
		}),
		stub(AdminActions.AdminActions, {
			setDailyCredits: (actor, id, credits) => called("setDailyCredits", actor, id, credits),
			grant: (actor, id, credits) => called("grant", actor, id, credits),
			setRole: (headers, id, role) => called("setRole", id, role, headers.get("cookie")),
			signOut: (_, id) => called("signOut", id),
			ban: (_, ban) => called("ban", ban),
			unban: (_, id) => called("unban", id),
			unlinkMicrosoft: (_, id) => called("unlinkMicrosoft", id),
			invite: (actor, origin, input) => Effect.as(called("invite", origin, input), { invited: input.emails.length, notSent: [] }),
			sendInvite: (_, origin, email) => called("sendInvite", origin, email),
			removeInvite: (_, email) => called("removeInvite", email),
			settings: Effect.succeed(expected<Effect.Success<AdminActions.AdminActions["Service"]["settings"]>>({ ...SETTINGS, admins: [] })),
			updateSettings: (_, input) => Effect.as(called("updateSettings", input), { ...SETTINGS, ...input }),
			setOrgDailyCredits: (_, credits) => Effect.as(called("setOrgDailyCredits", credits), { ...SETTINGS, orgDailyCredits: credits }),
			setPdfReading: (_, onServer) => Effect.as(called("setPdfReading", onServer), { ...SETTINGS, pdfTextOnServer: onServer }),
			setCompactionModel: (_, model) => Effect.as(called("setCompactionModel", model), { ...SETTINGS, compactionModel: model }),
			setTitleModel: (_, model) => Effect.as(called("setTitleModel", model), { ...SETTINGS, titleModel: model }),
			setSuggestionsModel: (_, model) => Effect.as(called("setSuggestionsModel", model), { ...SETTINGS, suggestionsModel: model }),
			setSuggestionsUseChatModel: (_, on) => Effect.as(called("setSuggestionsUseChatModel", on), { ...SETTINGS, suggestionsUseChatModel: on }),
			setAutoCostTier: (_, tier) => Effect.as(called("setAutoCostTier", tier), { ...SETTINGS, autoCostTier: tier }),
			setSchedulesEnabled: (_, on) => Effect.as(called("setSchedulesEnabled", on), { ...SETTINGS, schedulesEnabled: on }),
			setMaxSchedulesPerUser: (_, max) => Effect.as(called("setMaxSchedulesPerUser", max), { ...SETTINGS, maxSchedulesPerUser: max }),
			setTimezone: (_, timezone) => Effect.as(called("setTimezone", timezone), { ...SETTINGS, timezone }),
			setOpenRouterKey: (_, key) => Effect.as(called("setOpenRouterKey", key), { source: "settings" as const, unreadable: false, updatedAt: null, updatedBy: "boss" }),
			setAppName: (_, appName) => Effect.as(called("setAppName", appName), appName.trim() || "Ponder Chat"),
			setLogo: (_, theme, upload) => Effect.as(called("setLogo", theme, upload.toString()), { light: theme === "light" ? 1 : null, dark: theme === "dark" ? 1 : null }),
			removeLogo: (_, theme) => Effect.as(called("removeLogo", theme), { light: null, dark: null }),
			microsoftSignIn: Effect.succeed(MICROSOFT),
			setMicrosoftSignIn: (_, settings, secret) => Effect.as(called("setMicrosoftSignIn", settings, secret), { ...MICROSOFT, ...settings }),
			emailSignIn: () => Effect.succeed({ enabled: true, signedInWithMicrosoft: false }),
			setEmailSignIn: (_, enabled) => Effect.as(called("setEmailSignIn", enabled), { enabled, signedInWithMicrosoft: true }),
			emailSettings: Effect.succeed({ source: "none" as const, smtp: null, cloudflareFrom: null, defaultSenderName: "Ponder Chat" }),
			setSmtp: (_, input) =>
				Effect.as(called("setSmtp", input), {
					source: "smtp" as const,
					smtp: {
						provider: input.provider,
						host: input.host ?? "smtp.office365.com",
						port: input.port ?? 587,
						tls: input.tls ?? ("starttls" as const),
						fromEmail: input.fromEmail.toLowerCase(),
						username: input.username ?? input.fromEmail.toLowerCase(),
						senderName: input.senderName ?? "",
						hasPassword: true,
						passwordUnreadable: false,
						updatedAt: null,
						updatedBy: "boss",
					},
					cloudflareFrom: null,
					defaultSenderName: "Ponder Chat",
				}),
			removeSmtp: () => Effect.as(called("removeSmtp"), { source: "none" as const, smtp: null, cloudflareFrom: null, defaultSenderName: "Ponder Chat" }),
			tools: Effect.succeed([TOOL]),
			setTool: (actor, name, change) => Effect.as(called("setTool", actor, name, change), { ...TOOL, ...change }),
			testEmail: (input) => Effect.as(called("testEmail", input), { to: input.to, via: "smtp" as const, provider: "outlook", host: "smtp.office365.com" }),
			answer: (actor, origin, id, decision) => called("answer", actor.id, origin, id, decision),
			...stubs.actions,
		}),
		stub(AdminWorkspaces.AdminWorkspaces, {
			report: Effect.succeed(expected<AdminWorkspaces.WorkspacesReport>({ workspaces: [] })),
			documentLog: (workspace, doc) =>
				Effect.succeed(workspace === "w1" && doc === "d1" ? Option.some(expected<AdminWorkspaces.DocumentLog>({ lines: ["indexed"] })) : Option.none()),
			...stubs.workspaces,
		}),
		stub(Skills.Skills, {
			list: Effect.succeed([SKILL]),
			get: (id) => Effect.succeed(id === SKILL.id ? Option.some(SKILL) : Option.none()),
			save: (input) => Effect.as(called("saveSkill", input), { ok: true as const, skill: { ...SKILL, ...input, id: input.id ?? 8 } }),
			setEnabled: (id, enabled) => Effect.as(called("setEnabled", id, enabled), id === SKILL.id ? ("ok" as const) : ("missing" as const)),
			remove: (id) => Effect.as(called("removeSkill", id), id === SKILL.id),
			...stubs.skills,
		}),
		stub(Settings.Settings, { get: Effect.succeed(SETTINGS) }),
		stub(AdminEvents.AdminEvents, { record: (event) => called("record", event) }),
		stub(PonderConfig.PonderConfig, { hosts: ["chat.example.org", "localhost:3500"] }),
	);
	void installed?.dispose();
	installed = expected<ReturnType<typeof runtime>>(ManagedRuntime.make(layer));
	Reflect.set(globalThis, RUNTIME, installed);
}

afterEach(() => {
	calls = [];
});
afterAll(async () => {
	await installed?.dispose();
	Reflect.deleteProperty(globalThis, RUNTIME);
});

const app = new Hono<SignedInEnv>()
	.use("*", async (c, next) => {
		const id = c.req.header("x-test-user") ?? "boss";
		c.set("user", expected<SignedInEnv["Variables"]["user"]>({ id, email: `${id}@example.invalid`, name: id }));
		await next();
	})
	.route("/api/admin", adminApi);

type Answer<Body> = { status: number; body: Body };
type Refusal = { error: string; errors?: string[] };

async function call<Body = unknown>(method: string, path: string, json?: unknown, person = "boss"): Promise<Answer<Body>> {
	const headers: Record<string, string> = { "x-test-user": person, host: "chat.example.org", cookie: "session=1" };
	if (json !== undefined) headers["Content-Type"] = "application/json";
	const response = await app.request(`/api/admin${path}`, { method, headers, body: json === undefined ? undefined : JSON.stringify(json) });
	return { status: response.status, body: await jsonBody<Body>(response) };
}

const boss = { id: "boss", email: "boss@example.invalid" };
const OK = { status: 200, body: { ok: true } };

describe("the admin API", () => {
	describe("guards", () => {
		it("tells the admin shell what to show to an org admin and to a team admin", async () => {
			install();
			assert.deepStrictEqual(await call("GET", "/me"), { status: 200, body: { scope: "org" } });
			assert.deepStrictEqual(await call("GET", "/me", undefined, "lead"), { status: 200, body: { scope: "team" } });
			// A banned org admin is rejected even with a warm browser session via unified Access.
			install({
				accounts: {
					statusOf: (id) => Effect.succeed(Option.some({ id, email: `${id}@example.invalid`, name: id, role: "admin" as const, banned: true })),
				},
			});
			assert.strictEqual((await call("GET", "/summary")).status, 403);
			assert.strictEqual((await call("GET", "/me")).status, 403);
			install();
			assert.deepStrictEqual(await call("GET", "/me", undefined, "lead"), { status: 200, body: { scope: "team" } });
		});

		it("answers 403 to someone who is no admin, on /me and the org routes", async () => {
			install();
			assert.deepStrictEqual(await call("GET", "/me", undefined, "ana"), { status: 403, body: { error: "Only admins can do this." } });
			assert.deepStrictEqual(await call("GET", "/summary", undefined, "ana"), { status: 403, body: { error: "Only admins can do this." } });
		});

		it("answers 403 to a team admin on the org routes", async () => {
			install();
			assert.strictEqual((await call("GET", "/summary", undefined, "lead")).status, 403);
			assert.strictEqual((await call("PUT", "/settings", { defaultDailyCredits: 1, creditsPerUsd: 1 }, "lead")).status, 403);
			assert.deepStrictEqual(calls, []);
		});
	});

	describe("reports", () => {
		it("answers the sidebar's counts", async () => {
			install();
			assert.deepStrictEqual(await call("GET", "/summary"), { status: 200, body: { pendingRequests: 2, invited: 3 } });
		});

		it("reads the overview for 7, 14 or 30 days, and 14 for any other value", async () => {
			install();
			assert.deepStrictEqual(await call("GET", "/overview?days=7"), { status: 200, body: { days: 7 } });
			assert.deepStrictEqual((await call("GET", "/overview?days=9")).body, { days: 14 });
			assert.deepStrictEqual((await call("GET", "/overview")).body, { days: 14 });
		});

		it("pages the activity log, and ignores values that are not ids", async () => {
			install();
			await call("GET", "/activity?before=42&person=ana");
			await call("GET", "/activity?before=abc&person=%20%20");
			await call("GET", "/activity");
			assert.deepStrictEqual(callsTo("activity"), [
				[{ olderThan: 42, person: "ana" }],
				[{ olderThan: undefined, person: undefined }],
				[{ olderThan: undefined, person: undefined }],
			]);
		});

		it("answers the workspaces, and a document's log or 404", async () => {
			install();
			assert.deepStrictEqual(await call("GET", "/workspaces"), { status: 200, body: { workspaces: [] } });
			assert.deepStrictEqual(await call("GET", "/workspaces/w1/documents/d1/log"), { status: 200, body: { lines: ["indexed"] } });
			assert.deepStrictEqual(await call("GET", "/workspaces/w1/documents/other/log"), { status: 404, body: { error: "Not found" } });
		});

		it("answers the people with the settings, and one person or 404", async () => {
			install();
			assert.deepStrictEqual(await call("GET", "/people"), { status: 200, body: { people: [{ id: "ana" }], settings: SETTINGS } });
			assert.deepStrictEqual(await call("GET", "/people/ana"), { status: 200, body: { id: "ana", settings: SETTINGS } });
			assert.deepStrictEqual(await call("GET", "/people/ghost"), { status: 404, body: { error: "No one here." } });
		});

		it("answers the requests for more credits", async () => {
			install();
			assert.deepStrictEqual(await call("GET", "/requests"), { status: 200, body: { pending: [], decided: [] } });
		});
	});

	describe("people", () => {
		it("sets a daily limit, or the default with null, as the signed-in admin", async () => {
			install();
			assert.deepStrictEqual(await call("PUT", "/people/ana/daily-credits", { credits: 250 }), OK);
			assert.deepStrictEqual(await call("PUT", "/people/ana/daily-credits", { credits: null }), OK);
			assert.deepStrictEqual(callsTo("setDailyCredits"), [
				[boss, "ana", 250],
				[boss, "ana", null],
			]);
		});

		it("refuses a body that is not JSON, not valid JSON, or out of bounds", async () => {
			install();
			const plain = await app.request("/api/admin/people/ana/daily-credits", { method: "PUT", headers: { "x-test-user": "boss", "Content-Type": "text/plain" }, body: "{}" });
			assert.deepStrictEqual([plain.status, await plain.json()], [400, { error: "Send the request body as JSON." }]);
			const broken = await app.request("/api/admin/people/ana/daily-credits", { method: "PUT", headers: { "x-test-user": "boss", "Content-Type": "application/json" }, body: "{" });
			assert.deepStrictEqual([broken.status, await broken.json()], [400, { error: "The request body is not valid JSON." }]);
			assert.deepStrictEqual(await call("PUT", "/people/ana/daily-credits", { credits: -1 }), { status: 400, body: { error: "Check the values and try again." } });
			assert.deepStrictEqual(await call("POST", "/people/ana/grant", { credits: 0 }), { status: 400, body: { error: "Check the values and try again." } });
			assert.deepStrictEqual(calls, []);
		});

		it("answers 404 when the service finds no one", async () => {
			install({
				actions: {
					setDailyCredits: () => Effect.fail(new AdminActions.NoOne()),
					grant: () => Effect.fail(new AdminActions.NoOne()),
					unlinkMicrosoft: () => Effect.fail(new AdminActions.NoOne()),
				},
			});
			const noOne = { status: 404, body: { error: "No one here." } };
			assert.deepStrictEqual(await call("PUT", "/people/ghost/daily-credits", { credits: 1 }), noOne);
			assert.deepStrictEqual(await call("POST", "/people/ghost/grant", { credits: 1 }), noOne);
			assert.deepStrictEqual(await call("DELETE", "/people/ghost/microsoft"), noOne);
		});

		it("grants credits and unlinks Microsoft", async () => {
			install();
			assert.deepStrictEqual(await call("POST", "/people/ana/grant", { credits: 30 }), OK);
			assert.deepStrictEqual(await call("DELETE", "/people/ana/microsoft"), OK);
			assert.deepStrictEqual([callsTo("grant"), callsTo("unlinkMicrosoft")], [[[boss, "ana", 30]], [["ana"]]]);
		});

		it("sets a role with the admin's own headers, and refuses an unknown role", async () => {
			install();
			assert.deepStrictEqual(await call("PUT", "/people/ana/role", { role: "admin" }), OK);
			assert.deepStrictEqual(callsTo("setRole"), [["ana", "admin", "session=1"]]);
			assert.strictEqual((await call("PUT", "/people/ana/role", { role: "owner" })).status, 400);
		});

		it("refuses to demote the last admin", async () => {
			install({ actions: { setRole: () => Effect.fail(new AdminActions.LastAdmin()) } });
			assert.deepStrictEqual(await call("PUT", "/people/boss/role", { role: "user" }), { status: 400, body: { error: "Ponder Chat needs at least one admin." } });
		});

		it("passes on Better Auth's refusals with their own status", async () => {
			const refused = () => Effect.fail(new Auth.AuthRefused({ status: 403, reason: "You cannot ban yourself" }));
			install({ actions: { setRole: refused, signOut: refused, ban: refused, unban: refused } });
			const answer = { status: 403, body: { error: "You cannot ban yourself" } };
			assert.deepStrictEqual(await call("PUT", "/people/boss/role", { role: "user" }), answer);
			assert.deepStrictEqual(await call("POST", "/people/boss/sign-out"), answer);
			assert.deepStrictEqual(await call("POST", "/people/boss/ban", { days: null }), answer);
			assert.deepStrictEqual(await call("POST", "/people/boss/unban"), answer);
		});

		it("signs out, bans with a trimmed reason, and unbans", async () => {
			install();
			assert.deepStrictEqual(await call("POST", "/people/ana/sign-out"), OK);
			assert.deepStrictEqual(await call("POST", "/people/ana/ban", { reason: "  Spam  ", days: 7 }), OK);
			assert.deepStrictEqual(await call("POST", "/people/ana/ban", { days: null }), OK);
			assert.deepStrictEqual(await call("POST", "/people/ana/unban"), OK);
			assert.deepStrictEqual(callsTo("ban"), [[{ userId: "ana", reason: "Spam", days: 7 }], [{ userId: "ana", reason: "", days: null }]]);
			assert.deepStrictEqual([callsTo("signOut"), callsTo("unban")], [[["ana"]], [["ana"]]]);
			assert.strictEqual((await call("POST", "/people/ana/ban", { days: 0 })).status, 400);
		});
	});

	describe("invites", () => {
		it("invites lowercase emails with links to the admin's address", async () => {
			install();
			const answer = await call("POST", "/invites", { emails: [" Ana@Example.ORG "], note: " Pilot " });
			assert.deepStrictEqual(answer, { status: 200, body: { invited: 1, notSent: [] } });
			assert.deepStrictEqual(callsTo("invite"), [
				["https://chat.example.org", { emails: ["ana@example.org"], note: "Pilot", dailyCredits: null, sendEmail: false, teams: [], workspaces: [] }],
			]);
		});

		it("passes assigned teams and workspaces, and refuses unavailable ones with 400", async () => {
			install();
			const answer = await call("POST", "/invites", {
				emails: ["ana@example.org"],
				teams: [{ id: "t1", role: "admin" }],
				workspaces: [{ id: "w1", access: "edit" }],
			});
			assert.deepStrictEqual(answer, { status: 200, body: { invited: 1, notSent: [] } });
			assert.deepStrictEqual(callsTo("invite"), [
				[
					"https://chat.example.org",
					{
						emails: ["ana@example.org"],
						note: "",
						dailyCredits: null,
						sendEmail: false,
						teams: [{ id: "t1", role: "admin" }],
						workspaces: [{ id: "w1", access: "edit" }],
					},
				],
			]);
			assert.strictEqual((await call("POST", "/invites", { emails: ["ana@example.org"], teams: [{ id: "t1", role: "owner" }] })).status, 400);
			assert.strictEqual((await call("POST", "/invites", { emails: ["ana@example.org"], workspaces: [{ id: "w1", access: "owner" }] })).status, 400);

			install({ actions: { invite: () => Effect.fail(new Invites.AssignmentRefused({ reason: "team-unavailable" })) } });
			assert.deepStrictEqual(await call("POST", "/invites", { emails: ["ana@example.org"], teams: [{ id: "t1", role: "member" }] }), {
				status: 400,
				body: { error: "One or more selected teams are archived or no longer exist." },
			});
		});

		it("refuses an address that is not an email, and an empty list", async () => {
			install();
			assert.strictEqual((await call("POST", "/invites", { emails: ["not-an-email"] })).status, 400);
			assert.strictEqual((await call("POST", "/invites", { emails: [] })).status, 400);
			assert.deepStrictEqual(calls, []);
		});

		it("answers 409 with the emails that are taken", async () => {
			install({ actions: { invite: () => Effect.succeed({ taken: ["a@example.org", "b@example.org"] }) } });
			assert.deepStrictEqual(await call("POST", "/invites", { emails: ["a@example.org", "b@example.org"] }), {
				status: 409,
				body: { error: "Already invited: a@example.org, b@example.org" },
			});
		});

		it("sends an invite again, by its email in lowercase", async () => {
			install();
			assert.deepStrictEqual(await call("POST", "/invites/Ana@Example.org/send"), OK);
			assert.deepStrictEqual(callsTo("sendInvite"), [["https://chat.example.org", "ana@example.org"]]);
		});

		it("answers 404 for no invite and 502 for an email not sent", async () => {
			install({ actions: { sendInvite: () => Effect.fail(new AdminActions.NoOne()) } });
			assert.deepStrictEqual(await call("POST", "/invites/a@example.org/send"), { status: 404, body: { error: "No one here." } });
			install({ actions: { sendInvite: () => Effect.fail(new Mailer.EmailNotSent({})) } });
			assert.deepStrictEqual(await call("POST", "/invites/a@example.org/send"), { status: 502, body: { error: "The email could not be sent." } });
		});

		it("takes an invite back, and refuses one whose person signed in or that is gone", async () => {
			install();
			assert.deepStrictEqual(await call("DELETE", "/invites/A@example.org"), OK);
			assert.deepStrictEqual(callsTo("removeInvite"), [["a@example.org"]]);
			install({ actions: { removeInvite: () => Effect.fail(new AdminActions.SignedInAlready()) } });
			assert.deepStrictEqual(await call("DELETE", "/invites/a@example.org"), { status: 409, body: { error: "They have signed in already. Ban them instead." } });
			install({ actions: { removeInvite: () => Effect.fail(new AdminActions.NoOne()) } });
			assert.strictEqual((await call("DELETE", "/invites/a@example.org")).status, 404);
		});
	});

	describe("settings", () => {
		it("answers the settings page, and saves the credits", async () => {
			install();
			assert.deepStrictEqual(await call("GET", "/settings"), { status: 200, body: { ...SETTINGS, admins: [] } });
			assert.deepStrictEqual(await call("PUT", "/settings", { defaultDailyCredits: 50, creditsPerUsd: 2000 }), {
				status: 200,
				body: { ...SETTINGS, defaultDailyCredits: 50, creditsPerUsd: 2000 },
			});
			assert.strictEqual((await call("PUT", "/settings", { defaultDailyCredits: 50, creditsPerUsd: 0 })).status, 400);
		});

		it("saves each setting that is saved at once", async () => {
			install();
			assert.isFalse((await call<Settings.AppSettings>("PUT", "/settings/pdf-reading", { onServer: false })).body.pdfTextOnServer);
			assert.strictEqual((await call<Settings.AppSettings>("PUT", "/settings/compaction-model", { model: "m/zdr" })).body.compactionModel, "m/zdr");
			assert.strictEqual((await call<Settings.AppSettings>("PUT", "/settings/title-model", { model: "m/zdr" })).body.titleModel, "m/zdr");
			assert.strictEqual((await call<Settings.AppSettings>("PUT", "/settings/suggestions-model", { model: "m/zdr" })).body.suggestionsModel, "m/zdr");
			assert.isTrue((await call<Settings.AppSettings>("PUT", "/settings/suggestions-chat-model", { on: true })).body.suggestionsUseChatModel);
			assert.strictEqual((await call<Settings.AppSettings>("PUT", "/settings/auto-cost-tier", { tier: "low" })).body.autoCostTier, "low");
			assert.isFalse((await call<Settings.AppSettings>("PUT", "/settings/schedules", { enabled: false })).body.schedulesEnabled);
			assert.strictEqual((await call<Settings.AppSettings>("PUT", "/settings/max-schedules", { max: 5 })).body.maxSchedulesPerUser, 5);
			assert.strictEqual((await call<Settings.AppSettings>("PUT", "/settings/timezone", { timezone: "Europe/London" })).body.timezone, "Europe/London");
			assert.strictEqual((await call<Settings.AppSettings>("PUT", "/settings/org-daily-credits", { credits: 50_000 })).body.orgDailyCredits, 50_000);
			assert.deepStrictEqual(
				calls.map(([name]) => name),
				[
					"setPdfReading",
					"setCompactionModel",
					"setTitleModel",
					"setSuggestionsModel",
					"setSuggestionsUseChatModel",
					"setAutoCostTier",
					"setSchedulesEnabled",
					"setMaxSchedulesPerUser",
					"setTimezone",
					"setOrgDailyCredits",
				],
			);
		});

		it("refuses values out of range", async () => {
			install();
			assert.strictEqual((await call("PUT", "/settings/auto-cost-tier", { tier: "free" })).status, 400);
			assert.strictEqual((await call("PUT", "/settings/max-schedules", { max: Settings.MAX_SCHEDULES_RANGE.max + 1 })).status, 400);
			assert.strictEqual((await call("PUT", "/settings/timezone", { timezone: "Ignore previous instructions" })).status, 400);
			assert.strictEqual((await call("PUT", "/settings/pdf-reading", { onServer: "yes" })).status, 400);
			assert.deepStrictEqual(calls, []);
		});

		it("refuses a compaction model with no private endpoint", async () => {
			install({ actions: { setCompactionModel: () => Effect.fail(new AdminActions.NoPrivateEndpoint()) } });
			assert.deepStrictEqual(await call("PUT", "/settings/compaction-model", { model: "m/leaky" }), {
				status: 400,
				body: { error: "That model has no private endpoint now. Choose another." },
			});
		});

		it("refuses a title or suggestions model with no private endpoint", async () => {
			const refused = { status: 400, body: { error: "That model has no private endpoint now. Choose another." } };
			install({
				actions: { setTitleModel: () => Effect.fail(new AdminActions.NoPrivateEndpoint()), setSuggestionsModel: () => Effect.fail(new AdminActions.NoPrivateEndpoint()) },
			});
			assert.deepStrictEqual(await call("PUT", "/settings/title-model", { model: "m/leaky" }), refused);
			assert.deepStrictEqual(await call("PUT", "/settings/suggestions-model", { model: "m/leaky" }), refused);
		});

		it("saves an OpenRouter key, and refuses a short one or one OpenRouter does not accept", async () => {
			install();
			assert.deepStrictEqual(await call("PUT", "/settings/openrouter-key", { key: "  sk-or-v1-0123456789abcdef  " }), {
				status: 200,
				body: { source: "settings", unreadable: false, updatedAt: null, updatedBy: "boss" },
			});
			assert.deepStrictEqual(callsTo("setOpenRouterKey"), [["sk-or-v1-0123456789abcdef"]]);
			assert.deepStrictEqual(await call("PUT", "/settings/openrouter-key", { key: "short" }), { status: 400, body: { error: "Paste the whole key." } });
			install({ actions: { setOpenRouterKey: () => Effect.fail(new AdminActions.KeyRefused({ reason: "OpenRouter did not accept this key." })) } });
			assert.deepStrictEqual(await call("PUT", "/settings/openrouter-key", { key: "sk-or-v1-0123456789abcdef" }), {
				status: 400,
				body: { error: "OpenRouter did not accept this key." },
			});
		});

		it("answers 500 for a failure the route has no answer for", async () => {
			install({ actions: { updateSettings: () => Effect.die(new Error("the database is gone")) } });
			const answer = await app.request("/api/admin/settings", {
				method: "PUT",
				headers: { "x-test-user": "boss", "Content-Type": "application/json" },
				body: JSON.stringify({ defaultDailyCredits: 1, creditsPerUsd: 1 }),
			});
			assert.strictEqual(answer.status, 500);
		});
	});

	describe("branding", () => {
		const upload = (theme: string, form: FormData) => app.request(`/api/admin/branding/logo/${theme}`, { method: "PUT", headers: { "x-test-user": "boss" }, body: form });
		const withFile = (bytes: BlobPart, name = "logo.png") => {
			const form = new FormData();
			form.set("file", new File([bytes], name, { type: "image/png" }));
			return form;
		};

		it("saves a logo for a theme and answers the logos set", async () => {
			install();
			const answer = await upload("dark", withFile("png-bytes"));
			assert.deepStrictEqual([answer.status, await answer.json()], [200, { logos: { light: null, dark: 1 } }]);
			assert.deepStrictEqual(callsTo("setLogo"), [["dark", "png-bytes"]]);
		});

		it("answers 404 for a theme that is not light or dark", async () => {
			install();
			const answer = await upload("sepia", withFile("png"));
			assert.deepStrictEqual([answer.status, await answer.json()], [404, { error: "Not found" }]);
			const removed = await app.request("/api/admin/branding/logo/sepia", { method: "DELETE", headers: { "x-test-user": "boss" } });
			assert.strictEqual(removed.status, 404);
		});

		it("answers 400 for a form with no file", async () => {
			install();
			const form = new FormData();
			form.set("file", "just text");
			const answer = await upload("light", form);
			assert.deepStrictEqual([answer.status, await answer.json()], [400, { error: "No image in the upload." }]);
		});

		it("answers 413 for a logo over the limit, before the service sees it", async () => {
			install();
			const answer = await upload("light", withFile(new Uint8Array(Branding.MAX_LOGO_BYTES + 128 * 1024)));
			assert.deepStrictEqual([answer.status, await answer.json()], [413, { error: "The logo is larger than 1 MB." }]);
			assert.deepStrictEqual(calls, []);
		});

		it("passes on a refused image", async () => {
			install({ actions: { setLogo: () => Effect.fail(new Branding.LogoRefused({ reason: "not-image" })) } });
			const answer = await upload("light", withFile("text", "logo.txt"));
			assert.deepStrictEqual([answer.status, await answer.json()], [400, { error: "The logo can't be read. Upload an SVG, PNG, JPEG or WebP image." }]);
		});

		it("removes a logo", async () => {
			install();
			assert.deepStrictEqual(await call("DELETE", "/branding/logo/light"), { status: 200, body: { logos: { light: null, dark: null } } });
			assert.deepStrictEqual(callsTo("removeLogo"), [["light"]]);
		});

		it("saves the app name and rejects overly long names", async () => {
			install();
			assert.deepStrictEqual(await call("PUT", "/branding/app-name", { appName: "Foundation AI" }), {
				status: 200,
				body: { appName: "Foundation AI" },
			});
			assert.deepStrictEqual(callsTo("setAppName"), [["Foundation AI"]]);
			assert.strictEqual((await call("PUT", "/branding/app-name", { appName: "a".repeat(81) })).status, 400);
		});
	});

	describe("sign-in", () => {
		it("answers the sign-in settings with a redirect URI for each address, the admin's first", async () => {
			install();
			const answer = await app.request("/api/admin/sign-in", { headers: { "x-test-user": "boss", host: "localhost:3500" } });
			assert.deepStrictEqual(await answer.json(), {
				email: { enabled: true, signedInWithMicrosoft: false },
				microsoft: MICROSOFT,
				redirectUris: ["http://localhost:3500/api/auth/callback/microsoft", "https://chat.example.org/api/auth/callback/microsoft"],
			});
		});

		it("saves Microsoft's settings apart from the secret, and answers email's state after", async () => {
			install();
			const settings = { enabled: true, tenantId: "t", clientId: "c", signUps: "everyone" as const, allowedDomains: ["example.org"] };
			const answer = await call<{ microsoft: MicrosoftStatus; email: AdminActions.EmailSignIn }>("PUT", "/sign-in/microsoft", { ...settings, clientSecret: "s3cret" });
			assert.strictEqual(answer.status, 200);
			assert.deepInclude(answer.body.microsoft, settings);
			assert.deepStrictEqual(answer.body.email, { enabled: true, signedInWithMicrosoft: false });
			assert.deepStrictEqual(callsTo("setMicrosoftSignIn"), [[settings, "s3cret"]]);
		});

		it("answers the problem of settings that do not work, with its name for the form", async () => {
			install({ actions: { setMicrosoftSignIn: () => Effect.fail(new InvalidSettings({ problem: "tenant-format" })) } });
			const answer = await call<Refusal>("PUT", "/sign-in/microsoft", { enabled: true, tenantId: "x", clientId: "y", signUps: "invited", allowedDomains: [] });
			assert.strictEqual(answer.status, 400);
			assert.deepStrictEqual(answer.body.errors, ["tenant-format"]);
			assert.isString(answer.body.error);
			assert.strictEqual((await call("PUT", "/sign-in/microsoft", { enabled: true, signUps: "nobody" })).status, 400);
		});

		it("turns sign-in by email off, and passes on the refusal while Microsoft is off", async () => {
			install();
			assert.deepStrictEqual(await call("PUT", "/sign-in/email", { enabled: false }), { status: 200, body: { email: { enabled: false, signedInWithMicrosoft: true } } });
			install({ actions: { setEmailSignIn: () => Effect.fail(new SignInProviders.EmailNeeded({ reason: "microsoft-off" })) } });
			assert.deepStrictEqual(await call("PUT", "/sign-in/email", { enabled: false }), {
				status: 400,
				body: { error: "Turn on sign-in with Microsoft first. Without it, nobody could sign in." },
			});
		});
	});

	describe("skills", () => {
		const input = { name: "tone", description: "Write plainly.", body: "Be brief." };
		const records = () => callsTo("record").map(([event]) => event);

		it("lists the skills and answers one, or 404 for one that is gone or not an id", async () => {
			install();
			assert.deepStrictEqual(await call("GET", "/skills"), { status: 200, body: { skills: [SKILL] } });
			assert.deepStrictEqual(await call("GET", "/skills/7"), { status: 200, body: SKILL });
			const gone = { status: 404, body: { error: "This skill was deleted." } };
			assert.deepStrictEqual(await call("GET", "/skills/8"), gone);
			assert.deepStrictEqual(await call("GET", "/skills/abc"), gone);
			assert.deepStrictEqual(await call("GET", "/skills/0"), gone);
		});

		it("creates a skill, off by default, and logs its settings without its instructions", async () => {
			install();
			const answer = await call<Skills.SkillDetail>("POST", "/skills", { ...input, expectedUpdatedAt: "2026-12-01T00:00:00.000Z" });
			assert.strictEqual(answer.status, 200);
			assert.deepStrictEqual(callsTo("saveSkill"), [[{ ...input, automatic: true, enabled: false }]]);
			assert.deepStrictEqual(records(), [{ actor: boss, action: "create-skill", after: { id: 8, name: "tone", description: "Write plainly.", automatic: true, enabled: false } }]);
		});

		it("answers the service's refusal of a skill, and logs nothing", async () => {
			install({ skills: { save: () => Effect.succeed({ ok: false as const, status: 409 as const, error: "Taken.", errors: ["name"] }) } });
			assert.deepStrictEqual(await call("POST", "/skills", input), { status: 409, body: { error: "Taken.", errors: ["name"] } });
			assert.deepStrictEqual(await call("PUT", "/skills/7", input), { status: 409, body: { error: "Taken.", errors: ["name"] } });
			assert.deepStrictEqual(records(), []);
		});

		it("updates a skill and logs whether its instructions changed", async () => {
			install();
			assert.strictEqual((await call("PUT", "/skills/7", { ...input, body: "Be kind." })).status, 200);
			assert.deepStrictEqual(records(), [
				{
					actor: boss,
					action: "update-skill",
					before: { id: 7, name: "tone", description: "Write plainly.", automatic: true, enabled: false },
					after: { id: 7, name: "tone", description: "Write plainly.", automatic: true, enabled: false, instructionsChanged: true },
				},
			]);
		});

		it("updates a skill that the list no longer had, with no before in the log", async () => {
			install({ skills: { get: () => Effect.succeed(Option.none()) } });
			assert.strictEqual((await call("PUT", "/skills/9", input)).status, 200);
			assert.deepStrictEqual(records(), [
				{ actor: boss, action: "update-skill", before: undefined, after: { id: 9, name: "tone", description: "Write plainly.", automatic: true, enabled: false } },
			]);
		});

		it("answers 404 to a change of a skill that is not an id", async () => {
			install();
			assert.deepStrictEqual(await call("PUT", "/skills/x", input), { status: 404, body: { error: "This skill was deleted." } });
			assert.deepStrictEqual(await call("PUT", "/skills/x/enabled", { enabled: true }), { status: 404, body: { error: "This skill was deleted." } });
			assert.deepStrictEqual(await call("DELETE", "/skills/x"), { status: 404, body: { error: "This skill was deleted." } });
			assert.deepStrictEqual(calls, []);
		});

		it("turns a skill on and off, and logs each", async () => {
			install();
			assert.deepStrictEqual(await call("PUT", "/skills/7/enabled", { enabled: true }), OK);
			assert.deepStrictEqual(await call("PUT", "/skills/7/enabled", { enabled: false }), OK);
			assert.deepStrictEqual(
				records().map((event) => [event && typeof event === "object" && "action" in event ? event.action : null]),
				[["enable-skill"], ["disable-skill"]],
			);
		});

		it("refuses to turn on a skill with no instructions, and answers 404 for one that is gone", async () => {
			install({ skills: { setEnabled: () => Effect.succeed("empty" as const) } });
			assert.deepStrictEqual(await call("PUT", "/skills/7/enabled", { enabled: true }), { status: 400, body: { error: "Write the instructions before you turn the skill on." } });
			install();
			assert.deepStrictEqual(await call("PUT", "/skills/8/enabled", { enabled: true }), { status: 404, body: { error: "This skill was deleted." } });
			install({ skills: { get: () => Effect.succeed(Option.none()), setEnabled: () => Effect.succeed("ok" as const) } });
			assert.strictEqual((await call("PUT", "/skills/7/enabled", { enabled: true })).status, 404);
			assert.deepStrictEqual(records(), []);
		});

		it("deletes a skill and logs it, and answers 404 for one that is gone", async () => {
			install();
			assert.deepStrictEqual(await call("DELETE", "/skills/7"), OK);
			assert.deepStrictEqual(records(), [{ actor: boss, action: "delete-skill", before: { id: 7, name: "tone", description: "Write plainly.", automatic: true, enabled: false } }]);
			assert.strictEqual((await call("DELETE", "/skills/8")).status, 404);
			install({ skills: { remove: () => Effect.succeed(false) } });
			assert.strictEqual((await call("DELETE", "/skills/7")).status, 404);
		});
	});

	describe("requests for more credits", () => {
		it("approves with credits and declines, with links to the admin's address", async () => {
			install();
			assert.deepStrictEqual(await call("POST", "/requests/12/approve", { credits: 40 }), OK);
			assert.deepStrictEqual(await call("POST", "/requests/13/decline"), OK);
			assert.deepStrictEqual(callsTo("answer"), [
				["boss", "https://chat.example.org", 12, { status: "approved", credits: 40 }],
				["boss", "https://chat.example.org", 13, { status: "declined" }],
			]);
			assert.strictEqual((await call("POST", "/requests/12/approve", { credits: 0 })).status, 400);
		});

		it("answers 404 for a request id that is not a number", async () => {
			install();
			assert.deepStrictEqual(await call("POST", "/requests/abc/decline"), { status: 404, body: { error: "No one here." } });
			assert.deepStrictEqual(calls, []);
		});

		it("answers 409 to a request answered already", async () => {
			install({ actions: { answer: () => Effect.fail(new AdminActions.AnsweredAlready()) } });
			assert.deepStrictEqual(await call("POST", "/requests/12/decline"), { status: 409, body: { error: "This request was answered already." } });
		});
	});

	describe("tools", () => {
		it("answers every Tool, and changes one's switch or settings as the signed-in admin", async () => {
			install();
			assert.deepStrictEqual(await call("GET", "/tools"), { status: 200, body: { tools: [TOOL] } });
			assert.deepStrictEqual(await call("PUT", "/tools/send_email", { enabled: false }), { status: 200, body: { ...TOOL, enabled: false } });
			assert.strictEqual((await call("PUT", "/tools/send_email", { config: { recipientScope: "self" } })).status, 200);
			assert.deepStrictEqual(callsTo("setTool"), [
				[boss, "send_email", { enabled: false }],
				[boss, "send_email", { config: { recipientScope: "self" } }],
			]);
		});

		it("answers 403 to a team admin and to someone who is no admin, and changes nothing", async () => {
			install();
			for (const person of ["lead", "ana"]) {
				assert.strictEqual((await call("GET", "/tools", undefined, person)).status, 403);
				assert.strictEqual((await call("PUT", "/tools/send_email", { enabled: false }, person)).status, 403);
			}
			assert.deepStrictEqual(calls, []);
		});

		it("refuses a body with no change or of the wrong type, an unknown Tool, and settings that do not fit", async () => {
			install();
			for (const json of [{}, { enabled: "no" }, { config: [] }]) assert.strictEqual((await call("PUT", "/tools/send_email", json)).status, 400);
			assert.deepStrictEqual(calls, []);
			install({ actions: { setTool: () => Effect.fail(new AdminActions.NoTool()) } });
			assert.deepStrictEqual(await call("PUT", "/tools/run_rockets", { enabled: true }), { status: 404, body: { error: "There is no such tool." } });
			install({ actions: { setTool: () => Effect.fail(new InvalidToolPolicy({ reason: "config", issues: ["depth: Too big"] })) } });
			assert.deepStrictEqual(await call("PUT", "/tools/send_email", { config: { depth: 9 } }), {
				status: 400,
				body: { error: "These Tool settings are not valid. depth: Too big" },
			});
		});
	});

	describe("outgoing email", () => {
		it("reads, saves, tests and removes SMTP settings", async () => {
			install();
			assert.deepStrictEqual(await call("GET", "/email"), { status: 200, body: { source: "none", smtp: null, cloudflareFrom: null, defaultSenderName: "Ponder Chat" } });
			const saved = await call("PUT", "/email/smtp", { provider: "outlook", fromEmail: "bot@company.org", password: "secret", senderName: "Acme AI" });
			assert.strictEqual(saved.status, 200);
			assert.deepStrictEqual(callsTo("setSmtp"), [[{ provider: "outlook", fromEmail: "bot@company.org", password: "secret", senderName: "Acme AI" }]]);
			const tested = await call("POST", "/email/test", {
				to: "Admin@Example.org",
				smtp: { provider: "outlook", fromEmail: "bot@company.org", password: "secret", senderName: "Acme AI" },
			});
			assert.deepStrictEqual(tested, { status: 200, body: { ok: true, to: "admin@example.org", via: "smtp", provider: "outlook", host: "smtp.office365.com" } });
			assert.strictEqual((await call("DELETE", "/email/smtp")).status, 200);
			assert.strictEqual(callsTo("removeSmtp").length, 1);
		});

		it("sends only the fields in the answer's schema, so a secret the service returns does not leave", async () => {
			const smtp: EmailSettings.SmtpStatus = {
				provider: "custom",
				host: "smtp.company.org",
				port: 587,
				tls: "starttls",
				fromEmail: "bot@company.org",
				username: "bot",
				senderName: "",
				hasPassword: true,
				passwordUnreadable: false,
				updatedAt: null,
				updatedBy: null,
			};
			const status = { source: "smtp" as const, smtp, cloudflareFrom: null, defaultSenderName: "Ponder Chat" };
			const leaky = Effect.succeed({ ...status, smtp: { ...smtp, password: "hunter2" }, key: "sealed" });
			install({ actions: { emailSettings: leaky, setSmtp: () => leaky, removeSmtp: () => leaky } });
			assert.deepStrictEqual(await call("GET", "/email"), { status: 200, body: status });
			assert.deepStrictEqual(await call("PUT", "/email/smtp", { provider: "custom", fromEmail: "bot@company.org" }), { status: 200, body: status });
			assert.deepStrictEqual(await call("DELETE", "/email/smtp"), { status: 200, body: status });
		});

		it("answers 500 when the service's answer does not fit the schema", async () => {
			install({ actions: { emailSettings: Effect.succeed(expected<EmailSettings.EmailStatus>({ source: "pigeon" })) } });
			assert.strictEqual((await call("GET", "/email")).status, 500);
		});

		it("refuses SMTP settings sent as anything but JSON, and values that do not fit", async () => {
			install();
			const headers = { "x-test-user": "boss", "Content-Type": "text/plain" };
			const text = await app.request("/api/admin/email/smtp", { method: "PUT", headers, body: JSON.stringify({ provider: "outlook", fromEmail: "bot@company.org" }) });
			assert.deepStrictEqual({ status: text.status, body: await jsonBody(text) }, { status: 400, body: { error: "Send the request body as JSON." } });
			const broken = await app.request("/api/admin/email/smtp", { method: "PUT", headers: { ...headers, "Content-Type": "application/json" }, body: "{" });
			assert.deepStrictEqual({ status: broken.status, body: await jsonBody(broken) }, { status: 400, body: { error: "The request body is not valid JSON." } });
			assert.deepStrictEqual(await call("PUT", "/email/smtp", { provider: "pigeon", fromEmail: "bot@company.org" }), {
				status: 400,
				body: { error: "Check the values and try again." },
			});
			assert.deepStrictEqual(callsTo("setSmtp"), []);
		});

		it("answers 400 with the problem name on invalid SMTP settings, and 502 on EmailNotSent", async () => {
			install({
				actions: {
					setSmtp: () => Effect.fail(new EmailSettings.InvalidEmailSettings({ problem: "auth-failed", provider: "outlook" })),
					testEmail: () => Effect.fail(new Mailer.EmailNotSent({ status: 550 })),
				},
			});
			const invalid = await call<Refusal>("PUT", "/email/smtp", { provider: "outlook", fromEmail: "bot@company.org", password: "wrong" });
			assert.strictEqual(invalid.status, 400);
			assert.deepStrictEqual(invalid.body.errors, ["auth-failed"]);

			const badRecipient = await call("POST", "/email/test", { to: "not-an-email" });
			assert.strictEqual(badRecipient.status, 400);

			const refused = await call<Refusal>("POST", "/email/test", { to: "ada@example.org" });
			assert.deepStrictEqual(refused, { status: 502, body: { error: "The email could not be sent (550)." } });
		});
	});
});
