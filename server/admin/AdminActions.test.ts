/**
 * What admins change on /admin (AdminActions.ts), on stand-ins for every service it uses:
 * each action's checks and refusals, what it changes, and what it records in the activity
 * log. No database: the stand-ins keep their state in memory, so each test sees exactly
 * which calls an action made.
 */
import * as PgClient from "@effect/sql-pg/PgClient";
import { assert, describe, it } from "@effect/vitest";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import { z } from "zod";
import * as Auth from "../auth/Auth.ts";
import { InvalidSettings, type MicrosoftSettings, type MicrosoftStatus } from "../auth/microsoft.ts";
import * as SignInProviders from "../auth/SignInProviders.ts";
import * as Branding from "../branding/Branding.ts";
import * as Credits from "../credits/Credits.ts";
import * as ExtraCredits from "../credits/ExtraCredits.ts";
import * as EmailSettings from "../email/EmailSettings.ts";
import * as Mailer from "../email/Mailer.ts";
import { PROVIDER_SERVERS, SmtpError, type SmtpConfig } from "../email/smtp.ts";
import * as Models from "../models/Models.ts";
import * as OpenRouterKey from "../openrouter/OpenRouterKey.ts";
import * as Accounts from "../people/Accounts.ts";
import * as Invites from "../people/Invites.ts";
import * as Settings from "../settings/Settings.ts";
import * as Skills from "../skills.ts";
import * as RateLimits from "../limits/RateLimits.ts";
import * as ToolPolicy from "../tools/ToolPolicy.ts";
import * as ToolRegistry from "../tools/ToolRegistry.ts";
import { expected } from "../test-json.ts";
import * as AdminActions from "./AdminActions.ts";
import * as AdminEvents from "./AdminEvents.ts";
import * as AdminReports from "./AdminReports.ts";

const admin: AdminActions.Actor = { id: "admin-1", email: "admin@example.invalid" };
const ORIGIN = "https://ponder.example";
const headers = new Headers({ cookie: "session=1" });

/** A service with only the methods a test needs: a call to any other fails the test as a defect. */
const stub = <I, S>(tag: Context.Key<I, S>, impl: Partial<S>) => Layer.succeed(tag, expected<S>(impl));

const MICROSOFT_OFF: MicrosoftStatus = {
	enabled: false,
	tenantId: "",
	clientId: "",
	signUps: "invited",
	allowedDomains: [],
	hasSecret: false,
	secretUnreadable: false,
	updatedAt: null,
};
const TENANT_A = "11111111-1111-1111-1111-111111111111";
const TENANT_B = "22222222-2222-2222-2222-222222222222";

/** A built-in Tool that does nothing, with any part of what admins see changed. */
const toolOf = (name: string, changes: Partial<ToolRegistry.ServerTool["admin"]> = {}, more: Partial<ToolRegistry.ServerTool> = {}): ToolRegistry.ServerTool => ({
	name,
	admin: { label: `The ${name}`, summary: "For the test.", category: "communication", defaultEnabled: true, ...changes },
	description: "Does nothing.",
	inputSchema: z.object({}),
	mode: "step",
	approval: "none",
	execute: () => Effect.succeed({}),
	...more,
});

type AuthCall = { endpoint: string; body: unknown; headers: Headers };

function makeFakeSql(state: { settings: Settings.AppSettings; appName: string; events: AdminEvents.AdminEvent[]; sqlLocks: number }): PgClient.PgClient {
	const fakeSqlTag = (strings: TemplateStringsArray) =>
		Effect.sync(() => {
			const query = strings.join("?").replace(/\s+/g, " ").trim().toLowerCase();
			if (query.startsWith("select default_daily_credits, credits_per_usd from settings where id = 1 for update")) {
				state.sqlLocks += 1;
				return [{ default_daily_credits: state.settings.defaultDailyCredits, credits_per_usd: state.settings.creditsPerUsd }];
			}
			throw new Error(`Unexpected SQL in AdminActions.test.ts: ${query}`);
		});
	return Object.assign(fakeSqlTag, {
		withTransaction: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
			Effect.suspend(() => {
				const prevSettings = { ...state.settings };
				const prevAppName = state.appName;
				const prevEventsLen = state.events.length;
				return effect.pipe(
					Effect.onError(() =>
						Effect.sync(() => {
							Object.assign(state.settings, prevSettings);
							state.appName = prevAppName;
							state.events.length = prevEventsLen;
						}),
					),
				);
			}),
	}) as unknown as PgClient.PgClient;
}

function makeSkillsStub(options: {
	skills?: readonly Skills.SkillDetail[];
	saveSkillResult?: Skills.SaveResult;
	patchSkillResult?: Skills.PatchResult;
	setSkillEnabledResult?: "ok" | "empty" | "missing";
}) {
	const skills = new Map<number, Skills.SkillDetail>((options.skills ?? []).map((skill) => [skill.id, { ...skill }]));
	const layer = stub(Skills.Skills, {
		get: (id) => Effect.sync(() => Option.fromNullishOr(skills.get(id))),
		save: (input, by) =>
			Effect.sync(() => {
				if (options.saveSkillResult !== undefined) return options.saveSkillResult;
				const id = input.id ?? skills.size + 1;
				const skill: Skills.SkillDetail = {
					id,
					name: input.name,
					description: input.description,
					automatic: input.automatic,
					enabled: input.enabled,
					body: input.body,
					source: `---\nname: ${input.name}\n---\n${input.body}`,
					updatedAt: "2026-12-09T00:00:00.000Z",
					updatedBy: by,
				};
				skills.set(id, skill);
				return { ok: true as const, skill };
			}),
		patch: (id, changes, by) =>
			Effect.sync(() => {
				if (options.patchSkillResult !== undefined) return options.patchSkillResult;
				const before = skills.get(id);
				if (before === undefined) return { ok: false as const, status: 404 as const, error: "This skill was deleted." };
				const skill: Skills.SkillDetail = {
					...before,
					name: changes.name ?? before.name,
					description: changes.description ?? before.description,
					automatic: changes.automatic ?? before.automatic,
					body: changes.body ?? before.body,
					enabled: changes.enabled ?? before.enabled,
					updatedAt: "2026-12-10T00:00:00.000Z",
					updatedBy: by,
				};
				skills.set(id, skill);
				return { ok: true as const, skill, before };
			}),
		setEnabled: (id, enabled) =>
			Effect.sync(() => {
				if (options.setSkillEnabledResult !== undefined) return options.setSkillEnabledResult;
				const existing = skills.get(id);
				if (existing === undefined) return "missing" as const;
				if (enabled && existing.body.trim().length === 0) return "empty" as const;
				skills.set(id, { ...existing, enabled });
				return "ok" as const;
			}),
		remove: (id) => Effect.sync(() => skills.delete(id)),
	});
	return { skills, layer };
}

/** The stand-ins' state, and the layer of AdminActions on them. */
function world(
	options: {
		accounts?: Record<string, string>;
		invited?: Record<string, number | null>;
		ownLimits?: Record<string, number>;
		admins?: string[];
		taken?: string[];
		teamInvites?: Invites.CancelledTeamInvite[];
		workspaceInvites?: Invites.CancelledWorkspaceInvite[];
		appliedTeams?: Invites.AppliedTeamInvite[];
		appliedWorkspaces?: Invites.AppliedWorkspaceInvite[];
		assignmentRefused?: Invites.AssignmentRefused;
		emailOn?: boolean;
		microsoft?: MicrosoftStatus;
		signedInWithMicrosoft?: boolean;
		linked?: string[];
		failEmailTo?: string[];
		privateModels?: string[];
		keyProblem?: string;
		logoRefused?: Branding.LogoRefused;
		logos?: Branding.LogoVersions;
		saveMicrosoft?: (settings: MicrosoftSettings) => Effect.Effect<MicrosoftStatus, InvalidSettings>;
		saveEmail?: (enabled: boolean) => Effect.Effect<boolean, SignInProviders.EmailNeeded>;
		authRefusal?: Auth.AuthRefused;
		decide?: Option.Option<string>;
		emailStatus?: EmailSettings.EmailStatus;
		saveSmtp?: (input: EmailSettings.SaveSmtpInput) => Effect.Effect<EmailSettings.EmailStatus, EmailSettings.InvalidEmailSettings>;
		resolveSmtp?: (input?: EmailSettings.SaveSmtpInput) => Effect.Effect<Option.Option<SmtpConfig>, EmailSettings.InvalidEmailSettings>;
		failSmtpSend?: SmtpError;
		policies?: readonly ToolPolicy.PolicySeed[];
		skills?: readonly Skills.SkillDetail[];
		saveSkillResult?: Skills.SaveResult;
		patchSkillResult?: Skills.PatchResult;
		setSkillEnabledResult?: "ok" | "empty" | "missing";
	} = {},
) {
	const accounts = new Map(Object.entries(options.accounts ?? { "ana-1": "ana@example.invalid", "admin-1": admin.email }));
	const invited = new Map(Object.entries(options.invited ?? {}));
	const ownLimits = new Map(Object.entries(options.ownLimits ?? {}));
	const linked = new Set(options.linked ?? []);
	const skillsStub = makeSkillsStub(options);
	const state = {
		events: [] as AdminEvents.AdminEvent[],
		sent: [] as Mailer.Email[],
		sentSmtp: [] as { config: SmtpConfig; email: Mailer.Email }[],
		authCalls: [] as AuthCall[],
		grants: [] as { user: string; credits: number; by: string }[],
		allowed: [] as { email: string; invite: Invites.Invite | undefined }[],
		allowedBatches: [] as { emails: ReadonlyArray<string>; invite: Invites.BatchInvite }[],
		decisions: [] as { id: number; decision: ExtraCredits.Decision; by: string }[],
		savedKeys: [] as string[],
		savedLogos: [] as { theme: Branding.Theme; bytes: number; by: string }[],
		appName: Branding.DEFAULT_APP_NAME,
		logs: [] as string[],
		settings: {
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
		} satisfies Settings.AppSettings as Settings.AppSettings,
		emailOn: options.emailOn ?? true,
		microsoft: options.microsoft ?? MICROSOFT_OFF,
		emailStatus: options.emailStatus ?? { source: "none", smtp: null, cloudflareFrom: null, defaultSenderName: "Ponder Chat" },
		logos: options.logos ?? { light: null, dark: null },
		skills: skillsStub.skills,
		sqlLocks: 0,
		ownLimits,
		invited,
	};

	const fakeSql = makeFakeSql(state);

	const recordAuth = (endpoint: string) => (input: { body: unknown; headers: Headers }) => {
		state.authCalls.push({ endpoint, ...input });
		return Promise.resolve({ status: true });
	};
	const api = expected<Auth.AuthApi>({
		setRole: recordAuth("setRole"),
		revokeUserSessions: recordAuth("revokeUserSessions"),
		banUser: recordAuth("banUser"),
		unbanUser: recordAuth("unbanUser"),
	});
	const schedulesLock = Semaphore.makeUnsafe(1);
	const settingsChange = (change: (on: Settings.AppSettings) => void) => Effect.sync(() => change(state.settings));

	const services = Layer.mergeAll(
		stub(Auth.Auth, {
			call: <A>(endpoint: (api: Auth.AuthApi) => Promise<A>) => (options.authRefusal ? Effect.fail(options.authRefusal) : Effect.promise(() => endpoint(api))),
		}),
		stub(Accounts.Accounts, {
			hasAccount: (idOrEmail) => Effect.succeed(accounts.has(idOrEmail) || [...accounts.values()].includes(idOrEmail)),
			emailOf: (userId) => Effect.succeed(Option.fromNullishOr(accounts.get(userId))),
		}),
		stub(Invites.Invites, {
			inviteCredits: (email) => Effect.succeed(invited.has(email) ? Option.some(invited.get(email) ?? null) : Option.none()),
			setInviteCredits: (email, credits) =>
				Effect.sync(() => {
					if (!invited.has(email)) return false;
					invited.set(email, credits);
					return true;
				}),
			taken: (emails) => Effect.succeed(emails.filter((email) => (options.taken ?? []).includes(email))),
			allow: (email, invite) => Effect.sync(() => void (state.allowed.push({ email, invite }), invited.set(email, invite?.dailyCredits ?? null))),
			allowMany: (emails, invite) => {
				if (options.assignmentRefused) return Effect.fail(options.assignmentRefused);
				const taken = emails.filter((email) => (options.taken ?? []).includes(email));
				if (taken.length) return Effect.succeed({ taken });
				return Effect.sync(() => {
					state.allowedBatches.push({ emails, invite });
					for (const email of emails) {
						state.allowed.push({ email, invite: { note: invite.note, invitedBy: invite.invitedBy, dailyCredits: invite.dailyCredits } });
						invited.set(email, invite.dailyCredits ?? null);
					}
					return {
						teams: options.appliedTeams ?? [],
						workspaces: options.appliedWorkspaces ?? [],
					};
				});
			},
			invited: (email) => Effect.succeed(invited.has(email)),
			disallow: (email) =>
				Effect.sync(() => {
					const was = invited.delete(email);
					return { invited: was, teamInvites: options.teamInvites ?? [], workspaceInvites: options.workspaceInvites ?? [] };
				}),
		}),
		stub(Credits.Credits, {
			ownLimit: (user) => Effect.succeed(Option.fromNullishOr(ownLimits.get(user))),
			setDailyCredits: (user, credits) => Effect.sync(() => void (credits === null ? ownLimits.delete(user) : ownLimits.set(user, credits))),
		}),
		stub(ExtraCredits.ExtraCredits, {
			grant: (user, credits, by) => Effect.sync(() => void state.grants.push({ user, credits, by })),
			decide: (id, decision, by) => Effect.sync(() => (state.decisions.push({ id, decision, by }), options.decide ?? Option.some("ana-1"))),
		}),
		stub(Settings.Settings, {
			get: Effect.sync(() => ({ ...state.settings })),
			update: (input) => settingsChange((on) => Object.assign(on, input)),
			setPdfTextOnServer: (on) => settingsChange((settings) => (settings.pdfTextOnServer = on)),
			setCompactionModel: (model) => settingsChange((settings) => (settings.compactionModel = model)),
			setTitleModel: (model) => settingsChange((settings) => (settings.titleModel = model)),
			setSuggestionsModel: (model) => settingsChange((settings) => (settings.suggestionsModel = model)),
			setSuggestionsUseChatModel: (on) => settingsChange((settings) => (settings.suggestionsUseChatModel = on)),
			setAutoCostTier: (tier) => settingsChange((settings) => (settings.autoCostTier = tier)),
			setSchedulesEnabled: (on) => settingsChange((settings) => (settings.schedulesEnabled = on)),
			// One at a time, as the row's lock has it.
			withSchedulesLocked: (change) => Effect.suspend(() => change(state.settings.schedulesEnabled)).pipe(schedulesLock.withPermits(1)),
			setMaxSchedulesPerUser: (max) => settingsChange((settings) => (settings.maxSchedulesPerUser = max)),
			setTimezone: (timezone) => settingsChange((settings) => (settings.timezone = timezone)),
			setOrgDailyCredits: (credits) => settingsChange((settings) => (settings.orgDailyCredits = credits)),
			setMaxFileMb: (mb) => settingsChange((settings) => (settings.maxFileMb = mb)),
			setMaxDocumentMb: (mb) => settingsChange((settings) => (settings.maxDocumentMb = mb)),
		}),
		stub(Branding.Branding, {
			appName: Effect.sync(() => state.appName),
			saveAppName: (name) =>
				Effect.sync(() => {
					state.appName = Branding.normalizeAppName(name) || Branding.DEFAULT_APP_NAME;
					return state.appName;
				}),
			save: (theme, upload, by) =>
				options.logoRefused
					? Effect.fail(options.logoRefused)
					: Effect.sync(() => {
							state.savedLogos.push({ theme, bytes: upload.length, by });
							state.logos = { ...state.logos, [theme]: 7 };
							return { data: upload, mediaType: "image/png", version: 7 };
						}),
			remove: (theme) =>
				Effect.sync(() => {
					const had = state.logos[theme] !== null;
					state.logos = { ...state.logos, [theme]: null };
					return had;
				}),
			versions: Effect.sync(() => state.logos),
		}),
		stub(SignInProviders.SignInProviders, {
			active: Effect.sync(() => ({ version: 1, microsoft: Option.none(), email: state.emailOn })),
			microsoft: Effect.sync(() => state.microsoft),
			saveMicrosoft: (settings) =>
				(options.saveMicrosoft ?? ((input) => Effect.succeed({ ...MICROSOFT_OFF, ...input, hasSecret: true })))(settings).pipe(
					Effect.tap((saved) =>
						Effect.sync(() => {
							state.microsoft = saved;
							if (!saved.enabled) state.emailOn = true;
						}),
					),
				),
			saveEmail: (enabled) => (options.saveEmail ?? Effect.succeed)(enabled).pipe(Effect.tap((after) => Effect.sync(() => (state.emailOn = after)))),
			signedInSinceSaved: () => Effect.succeed(options.signedInWithMicrosoft ?? false),
			unlink: (userId) => Effect.sync(() => linked.delete(userId)),
		}),
		stub(OpenRouterKey.OpenRouterKey, {
			check: () => Effect.succeed(Option.fromNullishOr(options.keyProblem)),
			save: (key) => Effect.sync(() => void state.savedKeys.push(key)),
			status: Effect.sync(() => ({ source: state.savedKeys.length ? "settings" : "environment", unreadable: false, updatedAt: null, updatedBy: null })),
		}),
		stub(Models.Models, {
			privateModels: Effect.succeed(
				(options.privateModels ?? ["deepseek/deepseek-v4.1-flash", "openai/gpt-zdr"]).map((id) => ({
					id,
					name: `Name of ${id}`,
					provider: "p",
					description: "d",
					readsPdf: false,
				})),
			),
		}),
		stub(EmailSettings.EmailSettings, {
			status: Effect.sync(() => state.emailStatus),
			saveSmtp: (input) =>
				(
					options.saveSmtp ??
					((entry) => {
						const preset = entry.provider === "custom" ? null : PROVIDER_SERVERS[entry.provider];
						return Effect.succeed<EmailSettings.EmailStatus>({
							source: "smtp",
							smtp: {
								provider: entry.provider,
								host: preset?.host ?? entry.host ?? "smtp.example.com",
								port: preset?.port ?? entry.port ?? 587,
								tls: preset?.tls ?? entry.tls ?? "starttls",
								fromEmail: entry.fromEmail.toLowerCase(),
								username: entry.username ?? entry.fromEmail.toLowerCase(),
								senderName: entry.senderName ?? "",
								hasPassword: true,
								passwordUnreadable: false,
								updatedAt: "2026-12-08T00:00:00.000Z",
								updatedBy: "admin",
							},
							cloudflareFrom: state.emailStatus.cloudflareFrom,
							defaultSenderName: "Ponder Chat",
						});
					})
				)(input).pipe(Effect.tap((saved) => Effect.sync(() => (state.emailStatus = saved)))),
			removeSmtp: Effect.sync(() => {
				const removed = state.emailStatus.smtp ? Option.some({ provider: state.emailStatus.smtp.provider, fromEmail: state.emailStatus.smtp.fromEmail }) : Option.none();
				state.emailStatus = {
					source: state.emailStatus.cloudflareFrom ? "cloudflare" : "none",
					smtp: null,
					cloudflareFrom: state.emailStatus.cloudflareFrom,
					defaultSenderName: "Ponder Chat",
				};
				return { removed, status: state.emailStatus };
			}),
			resolveSmtp: (input) =>
				(
					options.resolveSmtp ??
					((entry) => {
						if (entry) {
							const preset = entry.provider === "custom" ? null : PROVIDER_SERVERS[entry.provider];
							return Effect.succeed(
								Option.some<SmtpConfig>({
									provider: entry.provider,
									host: preset?.host ?? entry.host ?? "smtp.example.com",
									port: preset?.port ?? entry.port ?? 587,
									tls: preset?.tls ?? entry.tls ?? "starttls",
									fromEmail: entry.fromEmail.toLowerCase(),
									username: entry.username ?? entry.fromEmail.toLowerCase(),
									password: entry.password ?? "saved-pass",
									senderName: entry.senderName ?? "",
								}),
							);
						}
						if (state.emailStatus.smtp) {
							const s = state.emailStatus.smtp;
							return Effect.succeed(
								Option.some<SmtpConfig>({
									provider: s.provider,
									host: s.host,
									port: s.port,
									tls: s.tls,
									fromEmail: s.fromEmail,
									username: s.username,
									password: "saved-pass",
									senderName: s.senderName,
								}),
							);
						}
						return Effect.succeedNone;
					})
				)(input),
			sendSmtp: (config, email) => (options.failSmtpSend ? Effect.fail(options.failSmtpSend) : Effect.sync(() => void state.sentSmtp.push({ config, email }))),
		}),
		stub(Mailer.Mailer, {
			send: (email) => ((options.failEmailTo ?? []).includes(email.to) ? Effect.fail(new Mailer.EmailNotSent({ status: 500 })) : Effect.sync(() => void state.sent.push(email))),
		}),
		stub(AdminEvents.AdminEvents, { record: (event) => Effect.sync(() => void state.events.push(event)) }),
		stub(AdminReports.AdminReports, {
			admins: Effect.succeed((options.admins ?? ["admin-1"]).map((id) => ({ id, name: id, email: `${id}@example.invalid` }))),
		}),
		Layer.succeed(PgClient.PgClient, fakeSql),
		skillsStub.layer,
	);
	const logger = Logger.make(({ message }) => state.logs.push((Array.isArray(message) ? message : [message]).join(" ")));
	const sender = Effect.sync((): ToolRegistry.PrerequisiteStatus => (state.emailStatus.source === "none" ? { met: false, reason: "No sender." } : { met: true }));
	const tools = Layer.effectDiscard(
		ToolRegistry.ToolRegistry.use((registry) =>
			Effect.forEach(
				[
					toolOf("list_schedules"),
					toolOf("create_schedule"),
					toolOf("send_email", { settingsLink: { tab: "email", label: "Email settings" } }, { prerequisite: sender }),
					toolOf("tuned_tool", { configSchema: z.object({ depth: z.number().max(5), signed: z.boolean() }), defaultConfig: { depth: 2, signed: true } }),
				],
				registry.register,
			),
		).pipe(Effect.orDie),
	).pipe(
		Layer.provideMerge(ToolRegistry.memory()),
		Layer.provideMerge(Layer.mergeAll(ToolPolicy.memory(options.policies), RateLimits.layer)),
		Layer.provide(stub(Accounts.Accounts, {})),
	);
	const layer = AdminActions.layer.pipe(Layer.provide(services), Layer.provideMerge(tools), Layer.provideMerge(Logger.layer([logger])));
	// One runtime for the world: the policies are in it, and stay from one action to the next.
	const worldRuntime = ManagedRuntime.make(layer);
	/** Runs one of the actions on this world. */
	const run = <A, E>(use: (actions: AdminActions.AdminActions["Service"]) => Effect.Effect<A, E>) => worldRuntime.runPromise(AdminActions.AdminActions.use(use));
	/** The refusal of one of the actions on this world. */
	const refusal = <A, E>(use: (actions: AdminActions.AdminActions["Service"]) => Effect.Effect<A, E>) =>
		worldRuntime.runPromise(AdminActions.AdminActions.use(use).pipe(Effect.flip));
	/** Which Tools are on, by name. */
	const toolsOn = async () => Object.fromEntries((await run((actions) => actions.tools)).map(({ name, enabled }) => [name, enabled]));
	return { state, run, refusal, linked, toolsOn };
}

describe("AdminActions", () => {
	describe("setDailyCredits", () => {
		it("sets a person's own limit, and logs the limit before and after", async () => {
			const { state, run } = world({ ownLimits: { "ana-1": 50 } });
			await run((actions) => actions.setDailyCredits(admin, "ana-1", 300));
			assert.strictEqual(state.ownLimits.get("ana-1"), 300);
			assert.deepStrictEqual(state.events, [{ actor: admin, action: "set-daily-credits", target: "ana-1", before: { dailyCredits: 50 }, after: { dailyCredits: 300 } }]);
		});

		it("puts a person back on the default with null", async () => {
			const { state, run } = world({ ownLimits: { "ana-1": 50 } });
			await run((actions) => actions.setDailyCredits(admin, "ana-1", null));
			assert.isFalse(state.ownLimits.has("ana-1"));
			assert.deepStrictEqual(state.events[0]?.after, { dailyCredits: null });
		});

		it("sets an invite's limit by its email, in lowercase", async () => {
			const { state, run } = world({ invited: { "new@example.invalid": null } });
			await run((actions) => actions.setDailyCredits(admin, "New@Example.invalid", 40));
			assert.strictEqual(state.invited.get("new@example.invalid"), 40);
			assert.deepInclude(state.events[0], { target: "new@example.invalid", before: { dailyCredits: null }, after: { dailyCredits: 40 } });
		});

		it("refuses no one: an unknown person or an email with no invite, and logs nothing", async () => {
			const { state, refusal } = world();
			assert.strictEqual((await refusal((actions) => actions.setDailyCredits(admin, "ghost", 10)))._tag, "NoOne");
			const noInvite = await refusal((actions) => actions.setDailyCredits(admin, "ghost@example.invalid", 10));
			assert.instanceOf(noInvite, AdminActions.NoOne);
			assert.strictEqual(noInvite.message, "No one here.");
			assert.deepStrictEqual(state.events, []);
		});
	});

	describe("grant", () => {
		it("grants extra credits for today and logs them", async () => {
			const { state, run } = world();
			await run((actions) => actions.grant(admin, "ana-1", 25));
			assert.deepStrictEqual(state.grants, [{ user: "ana-1", credits: 25, by: "admin-1" }]);
			assert.deepStrictEqual(state.events, [{ actor: admin, action: "grant-credits", target: "ana-1", after: { credits: 25 } }]);
		});

		it("refuses a person with no account", async () => {
			const { state, refusal } = world();
			assert.strictEqual((await refusal((actions) => actions.grant(admin, "ghost", 5)))._tag, "NoOne");
			assert.deepStrictEqual(state.grants, []);
		});
	});

	describe("setRole", () => {
		it("makes a person an admin through Better Auth, with the admin's headers", async () => {
			const { state, run } = world();
			await run((actions) => actions.setRole(headers, "ana-1", "admin"));
			assert.deepStrictEqual(state.authCalls, [{ endpoint: "setRole", body: { userId: "ana-1", role: "admin" }, headers }]);
		});

		it("refuses to make the last admin a user", async () => {
			const { state, refusal } = world({ admins: ["admin-1"] });
			const error = await refusal((actions) => actions.setRole(headers, "admin-1", "user"));
			assert.instanceOf(error, AdminActions.LastAdmin);
			assert.strictEqual(error.message, "Ponder Chat needs at least one admin.");
			assert.deepStrictEqual(state.authCalls, []);
		});

		it("lets an admin become a user while another admin stays", async () => {
			const { state, run } = world({ admins: ["admin-1", "admin-2"] });
			await run((actions) => actions.setRole(headers, "admin-2", "user"));
			assert.deepStrictEqual(
				state.authCalls.map((call) => call.body),
				[{ userId: "admin-2", role: "user" }],
			);
		});

		it("passes on Better Auth's refusal", async () => {
			const { refusal } = world({ authRefusal: new Auth.AuthRefused({ status: 403, reason: "You cannot change your own role" }) });
			const error = await refusal((actions) => actions.setRole(headers, "ana-1", "admin"));
			assert.deepInclude(error, { _tag: "AuthRefused", status: 403, reason: "You cannot change your own role" });
		});
	});

	describe("sign-out, ban and unban", () => {
		it("ends a person's sessions", async () => {
			const { state, run } = world();
			await run((actions) => actions.signOut(headers, "ana-1"));
			assert.deepStrictEqual(state.authCalls, [{ endpoint: "revokeUserSessions", body: { userId: "ana-1" }, headers }]);
		});

		it("bans for some days with a reason, in seconds", async () => {
			const { state, run } = world();
			await run((actions) => actions.ban(headers, { userId: "ana-1", reason: "Spam", days: 2 }));
			assert.deepStrictEqual(state.authCalls[0]?.body, { userId: "ana-1", banReason: "Spam", banExpiresIn: 172_800 });
		});

		it("bans for good without a reason: neither goes to Better Auth", async () => {
			const { state, run } = world();
			await run((actions) => actions.ban(headers, { userId: "ana-1", reason: "", days: null }));
			assert.deepStrictEqual(state.authCalls[0]?.body, { userId: "ana-1", banReason: undefined, banExpiresIn: undefined });
		});

		it("unbans", async () => {
			const { state, run } = world();
			await run((actions) => actions.unban(headers, "ana-1"));
			assert.deepStrictEqual(
				state.authCalls.map(({ endpoint, body }) => ({ endpoint, body })),
				[{ endpoint: "unbanUser", body: { userId: "ana-1" } }],
			);
		});

		it("passes on a refused ban", async () => {
			const { refusal } = world({ authRefusal: new Auth.AuthRefused({ status: 400, reason: "You cannot ban yourself" }) });
			assert.strictEqual((await refusal((actions) => actions.ban(headers, { userId: "admin-1", reason: "", days: 1 }))).message, "You cannot ban yourself");
		});
	});

	describe("invite", () => {
		it("invites each email once, without emails unless asked, and logs each", async () => {
			const { state, run } = world();
			const result = await run((actions) =>
				actions.invite(admin, ORIGIN, { emails: ["a@example.invalid", "b@example.invalid", "a@example.invalid"], note: "Pilot", dailyCredits: 30, sendEmail: false }),
			);
			assert.deepStrictEqual(result, { invited: 2, notSent: [] });
			assert.deepStrictEqual(state.allowed, [
				{ email: "a@example.invalid", invite: { note: "Pilot", invitedBy: "admin-1", dailyCredits: 30 } },
				{ email: "b@example.invalid", invite: { note: "Pilot", invitedBy: "admin-1", dailyCredits: 30 } },
			]);
			assert.deepStrictEqual(state.sent, []);
			assert.deepStrictEqual(
				state.events.map((event) => [event.action, event.target, event.after]),
				[
					["invite", "a@example.invalid", { note: "Pilot", dailyCredits: 30, emailed: false }],
					["invite", "b@example.invalid", { note: "Pilot", dailyCredits: 30, emailed: false }],
				],
			);
		});

		it("invites none when any email is taken, and says which", async () => {
			const { state, run } = world({ taken: ["b@example.invalid"] });
			const result = await run((actions) => actions.invite(admin, ORIGIN, { emails: ["a@example.invalid", "b@example.invalid"], note: "", dailyCredits: null, sendEmail: true }));
			assert.deepStrictEqual(result, { taken: ["b@example.invalid"] });
			assert.deepStrictEqual([state.allowed, state.sent, state.events], [[], [], []]);
		});

		it("emails the invites with links to the origin, and lists those it could not send", async () => {
			const { state, run } = world({ failEmailTo: ["b@example.invalid"] });
			const result = await run((actions) => actions.invite(admin, ORIGIN, { emails: ["a@example.invalid", "b@example.invalid"], note: "", dailyCredits: null, sendEmail: true }));
			assert.deepStrictEqual(result, { invited: 2, notSent: ["b@example.invalid"] });
			assert.deepStrictEqual(
				state.sent.map((email) => email.to),
				["a@example.invalid"],
			);
			assert.include(state.sent[0]?.text, ORIGIN);
			assert.include(state.sent[0]?.text, "sends you a code");
			assert.deepStrictEqual(
				state.events.map((event) => event.after?.emailed),
				[true, false],
			);
			assert.isTrue(state.logs.some((line) => line.includes("The email could not be sent (500).")));
		});

		it("tells the invited to sign in with Microsoft while email sign-in is off", async () => {
			const { state, run } = world({ emailOn: false });
			await run((actions) => actions.invite(admin, ORIGIN, { emails: ["a@example.invalid"], note: "", dailyCredits: null, sendEmail: true }));
			assert.include(state.sent[0]?.text, "Sign in with Microsoft");
		});

		it("logs assigned teams and org-wide workspaces, keeping private workspaces out of the activity log", async () => {
			const { state, run } = world({
				appliedTeams: [{ team: "t1", name: "Ops", role: "admin" }],
				appliedWorkspaces: [
					{ workspace: "w-org", access: "edit", orgAccess: "ask" },
					{ workspace: "w-priv", access: "ask", orgAccess: "none" },
				],
			});
			const result = await run((actions) =>
				actions.invite(admin, ORIGIN, {
					emails: ["a@example.invalid"],
					note: "",
					dailyCredits: null,
					sendEmail: false,
					teams: [{ id: "t1", role: "admin" }],
					workspaces: [
						{ id: "w-org", access: "edit" },
						{ id: "w-priv", access: "ask" },
					],
				}),
			);
			assert.deepStrictEqual(result, { invited: 1, notSent: [] });
			assert.deepStrictEqual(
				state.events.map((event) => [event.action, event.target, event.after]),
				[
					["invite", "a@example.invalid", { note: "", dailyCredits: null, emailed: false }],
					["invite-to-team", "a@example.invalid", { team: "t1", name: "Ops", role: "admin" }],
					["invite-to-workspace", "a@example.invalid", { workspace: "w-org", access: "edit" }],
				],
			);
		});

		it("passes on an unavailable team or workspace refusal without emailing or logging", async () => {
			const { state, refusal } = world({ assignmentRefused: new Invites.AssignmentRefused({ reason: "workspace-unavailable" }) });
			const error = await refusal((actions) =>
				actions.invite(admin, ORIGIN, { emails: ["a@example.invalid"], note: "", dailyCredits: null, sendEmail: true, workspaces: [{ id: "w-priv", access: "ask" }] }),
			);
			assert.instanceOf(error, Invites.AssignmentRefused);
			assert.deepStrictEqual([state.sent, state.events], [[], []]);
		});
	});

	describe("sendInvite", () => {
		it("emails an invite again and logs it", async () => {
			const { state, run } = world({ invited: { "a@example.invalid": null }, emailOn: false });
			await run((actions) => actions.sendInvite(admin, ORIGIN, "a@example.invalid"));
			assert.deepStrictEqual(
				state.sent.map((email) => email.to),
				["a@example.invalid"],
			);
			assert.include(state.sent[0]?.text, "Sign in with Microsoft");
			assert.deepStrictEqual(state.events, [{ actor: admin, action: "send-invite", target: "a@example.invalid" }]);
		});

		it("refuses an email with no invite", async () => {
			const { refusal } = world();
			assert.strictEqual((await refusal((actions) => actions.sendInvite(admin, ORIGIN, "ghost@example.invalid")))._tag, "NoOne");
		});

		it("fails when the email is not sent, logs why, and records nothing", async () => {
			const { state, refusal } = world({ invited: { "a@example.invalid": null }, failEmailTo: ["a@example.invalid"] });
			const error = await refusal((actions) => actions.sendInvite(admin, ORIGIN, "a@example.invalid"));
			assert.instanceOf(error, Mailer.EmailNotSent);
			assert.deepStrictEqual(state.events, []);
			assert.isTrue(state.logs.some((line) => line.includes("email:")));
		});
	});

	describe("removeInvite", () => {
		it("takes an invite back and logs it", async () => {
			const { state, run } = world({ invited: { "a@example.invalid": null } });
			await run((actions) => actions.removeInvite(admin, "a@example.invalid"));
			assert.isFalse(state.invited.has("a@example.invalid"));
			assert.deepStrictEqual(state.events, [{ actor: admin, action: "remove-invite", target: "a@example.invalid" }]);
		});

		it("logs each team invite it cancelled, also when there was no org invite", async () => {
			const teamInvites = [{ team: "t1", name: "Design", role: "member" as const }];
			const { state, run } = world({ teamInvites });
			await run((actions) => actions.removeInvite(admin, "a@example.invalid"));
			assert.deepStrictEqual(state.events, [{ actor: admin, action: "cancel-team-invite", target: "a@example.invalid", before: teamInvites[0] }]);
		});

		it("logs cancelled org-wide workspace invites, never private ones", async () => {
			const workspaceInvites = [
				{ workspace: "w-org", access: "edit" as const, orgAccess: "ask" as const },
				{ workspace: "w-priv", access: "ask" as const, orgAccess: "none" as const },
			];
			const { state, run } = world({ invited: { "a@example.invalid": null }, workspaceInvites });
			await run((actions) => actions.removeInvite(admin, "a@example.invalid"));
			assert.deepStrictEqual(state.events, [
				{ actor: admin, action: "remove-invite", target: "a@example.invalid" },
				{ actor: admin, action: "cancel-workspace-invite", target: "a@example.invalid", before: { workspace: "w-org", access: "edit" } },
			]);
		});

		it("refuses an email that signed in already", async () => {
			const { state, refusal } = world();
			const error = await refusal((actions) => actions.removeInvite(admin, "ana@example.invalid"));
			assert.instanceOf(error, AdminActions.SignedInAlready);
			assert.strictEqual(error.message, "They have signed in already. Ban them instead.");
			assert.deepStrictEqual(state.events, []);
		});

		it("refuses an email with no invite of any kind", async () => {
			const { refusal } = world();
			assert.strictEqual((await refusal((actions) => actions.removeInvite(admin, "ghost@example.invalid")))._tag, "NoOne");
		});
	});

	describe("tools", () => {
		const find = (tools: readonly ToolRegistry.AdminToolEntry[], name: string) => tools.find((tool) => tool.name === name);

		it("lists every registered Tool with its policy and whether its prerequisite is met now", async () => {
			const { state, run } = world({ policies: [{ toolName: "send_email", enabled: false }] });
			const before = await run((actions) => actions.tools);
			assert.deepStrictEqual(
				before.map(({ name }) => name),
				["create_schedule", "list_schedules", "send_email", "tuned_tool"],
			);
			assert.deepInclude(find(before, "send_email"), {
				enabled: false,
				source: "org",
				prerequisite: { met: false, reason: "No sender." },
				settingsLink: { tab: "email", label: "Email settings" },
			});
			state.emailStatus = { ...state.emailStatus, source: "cloudflare" };
			assert.deepInclude(find(await run((actions) => actions.tools), "send_email"), { enabled: false, prerequisite: { met: true } });
		});

		it("turns a Tool off and on for everyone, and logs each change", async () => {
			const { state, run, toolsOn } = world();
			const off = await run((actions) => actions.setTool(admin, "send_email", { enabled: false }));
			assert.deepInclude(off, { name: "send_email", enabled: false, source: "org", updatedBy: "admin-1" });
			assert.isFalse((await toolsOn()).send_email);
			assert.isTrue((await run((actions) => actions.setTool(admin, "send_email", { enabled: true }))).enabled);
			const shown = { name: "send_email", label: "The send_email" };
			assert.deepStrictEqual(state.events, [
				{ actor: admin, action: "set-tool", before: { ...shown, enabled: true }, after: { ...shown, enabled: false } },
				{ actor: admin, action: "set-tool", before: { ...shown, enabled: false }, after: { ...shown, enabled: true } },
			]);
			assert.isTrue(state.settings.schedulesEnabled);
		});

		it("saves a Tool's settings over its defaults, keeps them when only the switch changes, and goes back to them with {}", async () => {
			const { state, run } = world();
			const saved = await run((actions) => actions.setTool(admin, "tuned_tool", { config: { depth: 4 } }));
			assert.deepInclude(saved, { enabled: true, config: { depth: 4, signed: true } });
			assert.deepInclude(state.events[0], { before: { name: "tuned_tool", label: "The tuned_tool", enabled: true, config: { depth: 2, signed: true } } });
			assert.deepInclude(await run((actions) => actions.setTool(admin, "tuned_tool", { enabled: false })), { enabled: false, config: { depth: 4, signed: true } });
			assert.deepInclude(await run((actions) => actions.setTool(admin, "tuned_tool", { config: {} })), { enabled: false, config: { depth: 2, signed: true } });
		});

		it("recovers a Tool whose saved settings are not valid any more", async () => {
			const { run } = world({ policies: [{ toolName: "tuned_tool", enabled: true, config: { depth: 99 } }] });
			assert.isFalse(find(await run((actions) => actions.tools), "tuned_tool")?.configValid);
			assert.isTrue((await run((actions) => actions.setTool(admin, "tuned_tool", { config: {} }))).configValid);
		});

		it("refuses a Tool that is not registered and settings that do not fit, and then changes and logs nothing", async () => {
			const { state, run, refusal } = world();
			assert.instanceOf(await refusal((actions) => actions.setTool(admin, "run_rockets", { enabled: true })), AdminActions.NoTool);
			const invalid = await refusal((actions) => actions.setTool(admin, "tuned_tool", { enabled: false, config: { depth: 9 } }));
			assert.instanceOf(invalid, ToolPolicy.InvalidToolPolicy);
			assert.include(invalid.message, "depth");
			assert.instanceOf(await refusal((actions) => actions.setTool(admin, "send_email", { config: { to: "all" } })), ToolPolicy.InvalidToolPolicy);
			assert.isTrue((await run((actions) => actions.tools)).every(({ enabled, source }) => enabled && source === "default"));
			assert.deepStrictEqual(state.events, []);
		});

		it("turns both Schedule Tools with Schedules", async () => {
			const { state, run, toolsOn } = world();
			assert.isFalse((await run((actions) => actions.setSchedulesEnabled(admin, false))).schedulesEnabled);
			assert.deepInclude(await toolsOn(), { list_schedules: false, create_schedule: false, send_email: true });
			await run((actions) => actions.setSchedulesEnabled(admin, true));
			assert.deepInclude(await toolsOn(), { list_schedules: true, create_schedule: true });
			assert.deepStrictEqual(
				state.events.map(({ action }) => action),
				["set-schedules", "set-schedules"],
			);
		});

		it("keeps Schedules on while one of their Tools is, and logs when they go off or on", async () => {
			const { state, run } = world();
			await run((actions) => actions.setTool(admin, "create_schedule", { enabled: false }));
			assert.isTrue(state.settings.schedulesEnabled);
			await run((actions) => actions.setTool(admin, "list_schedules", { enabled: false }));
			assert.isFalse(state.settings.schedulesEnabled);
			assert.deepInclude(state.events.at(-1), { action: "set-schedules", before: { schedulesEnabled: true }, after: { schedulesEnabled: false } });
			await run((actions) => actions.setTool(admin, "create_schedule", { enabled: true }));
			assert.isTrue(state.settings.schedulesEnabled);
		});

		it("leaves Schedules off when both of their Tools go off at the same time", async () => {
			const { state, run } = world();
			await run((actions) =>
				Effect.all([actions.setTool(admin, "create_schedule", { enabled: false }), actions.setTool(admin, "list_schedules", { enabled: false })], { concurrency: "unbounded" }),
			);
			assert.isFalse(state.settings.schedulesEnabled);
		});
	});

	describe("settings", () => {
		it("shows the settings with the admins, the key's state and the private models", async () => {
			const { run } = world({ admins: ["admin-1", "admin-2"], privateModels: ["m/one"] });
			const page = await run((actions) => actions.settings);
			assert.strictEqual(page.defaultDailyCredits, 100);
			assert.deepStrictEqual(
				page.admins.map((one) => one.id),
				["admin-1", "admin-2"],
			);
			assert.deepStrictEqual(page.openRouterKey, { source: "environment", unreadable: false, updatedAt: null, updatedBy: null });
			assert.deepStrictEqual(page.models, [{ id: "m/one", name: "Name of m/one" }]);
		});

		it("updates the credits and logs them before and after", async () => {
			const { state, run } = world();
			const after = await run((actions) => actions.updateSettings(admin, { defaultDailyCredits: 500, creditsPerUsd: 2000 }));
			assert.deepInclude(after, { defaultDailyCredits: 500, creditsPerUsd: 2000 });
			assert.deepStrictEqual(state.events, [
				{ actor: admin, action: "update-settings", before: { defaultDailyCredits: 100, creditsPerUsd: 1000 }, after: { defaultDailyCredits: 500, creditsPerUsd: 2000 } },
			]);
		});

		it("turns PDF reading on the server off", async () => {
			const { state, run } = world();
			assert.isFalse((await run((actions) => actions.setPdfReading(admin, false))).pdfTextOnServer);
			assert.deepInclude(state.events[0], { action: "set-pdf-reading", before: { pdfTextOnServer: true }, after: { pdfTextOnServer: false } });
		});

		it("sets a compaction model with a private endpoint", async () => {
			const { state, run } = world();
			assert.strictEqual((await run((actions) => actions.setCompactionModel(admin, "openai/gpt-zdr"))).compactionModel, "openai/gpt-zdr");
			assert.deepInclude(state.events[0], {
				action: "set-compaction-model",
				before: { compactionModel: Settings.DEFAULT_COMPACTION_MODEL },
				after: { compactionModel: "openai/gpt-zdr" },
			});
		});

		it("refuses a compaction model with no private endpoint", async () => {
			const { state, refusal } = world();
			const error = await refusal((actions) => actions.setCompactionModel(admin, "open/leaky"));
			assert.instanceOf(error, AdminActions.NoPrivateEndpoint);
			assert.strictEqual(error.message, "That model has no private endpoint now. Choose another.");
			assert.strictEqual(state.settings.compactionModel, Settings.DEFAULT_COMPACTION_MODEL);
			assert.deepStrictEqual(state.events, []);
		});

		it("sets a title and a suggestions model with a private endpoint", async () => {
			const { state, run } = world();
			assert.strictEqual((await run((actions) => actions.setTitleModel(admin, "openai/gpt-zdr"))).titleModel, "openai/gpt-zdr");
			assert.strictEqual((await run((actions) => actions.setSuggestionsModel(admin, "openai/gpt-zdr"))).suggestionsModel, "openai/gpt-zdr");
			assert.deepInclude(state.events[0], { action: "set-title-model", before: { titleModel: Settings.DEFAULT_TITLE_MODEL }, after: { titleModel: "openai/gpt-zdr" } });
			assert.deepInclude(state.events[1], {
				action: "set-suggestions-model",
				before: { suggestionsModel: Settings.DEFAULT_SUGGESTIONS_MODEL },
				after: { suggestionsModel: "openai/gpt-zdr" },
			});
		});

		it("refuses a title or suggestions model with no private endpoint", async () => {
			const { state, refusal } = world();
			assert.instanceOf(await refusal((actions) => actions.setTitleModel(admin, "open/leaky")), AdminActions.NoPrivateEndpoint);
			assert.instanceOf(await refusal((actions) => actions.setSuggestionsModel(admin, "open/leaky")), AdminActions.NoPrivateEndpoint);
			assert.strictEqual(state.settings.titleModel, Settings.DEFAULT_TITLE_MODEL);
			assert.strictEqual(state.settings.suggestionsModel, Settings.DEFAULT_SUGGESTIONS_MODEL);
			assert.deepStrictEqual(state.events, []);
		});

		it("sets suggestions to use the chat's model", async () => {
			const { state, run } = world();
			assert.isTrue((await run((actions) => actions.setSuggestionsUseChatModel(admin, true))).suggestionsUseChatModel);
			assert.deepInclude(state.events[0], { action: "set-suggestions-chat-model", before: { suggestionsUseChatModel: false }, after: { suggestionsUseChatModel: true } });
		});

		it("sets Auto's cost tier", async () => {
			const { state, run } = world();
			assert.strictEqual((await run((actions) => actions.setAutoCostTier(admin, "high"))).autoCostTier, "high");
			assert.deepInclude(state.events[0], { action: "set-auto-cost-tier", before: { autoCostTier: "medium" }, after: { autoCostTier: "high" } });
		});

		it("sets the time zone", async () => {
			const { state, run } = world();
			assert.strictEqual((await run((actions) => actions.setTimezone(admin, "Europe/London"))).timezone, "Europe/London");
			assert.deepInclude(state.events[0], { action: "set-timezone", before: { timezone: "Asia/Kolkata" }, after: { timezone: "Europe/London" } });
		});

		it("turns Schedules off and sets the most per person", async () => {
			const { state, run } = world();
			assert.isFalse((await run((actions) => actions.setSchedulesEnabled(admin, false))).schedulesEnabled);
			assert.strictEqual((await run((actions) => actions.setMaxSchedulesPerUser(admin, 3))).maxSchedulesPerUser, 3);
			assert.deepStrictEqual(
				state.events.map((event) => [event.action, event.before, event.after]),
				[
					["set-schedules", { schedulesEnabled: true }, { schedulesEnabled: false }],
					["set-max-schedules", { maxSchedulesPerUser: 10 }, { maxSchedulesPerUser: 3 }],
				],
			);
		});
	});

	describe("setOpenRouterKey", () => {
		it("saves a key OpenRouter accepts, and logs that it changed, never the key", async () => {
			const { state, run } = world();
			const status = await run((actions) => actions.setOpenRouterKey(admin, "sk-or-v1-secret-key-1234"));
			assert.deepStrictEqual(state.savedKeys, ["sk-or-v1-secret-key-1234"]);
			assert.deepStrictEqual(state.events, [{ actor: admin, action: "set-openrouter-key" }]);
			assert.notInclude(JSON.stringify(state.events), "secret");
			assert.strictEqual(status.unreadable, false);
		});

		it("refuses a key OpenRouter does not accept, with its reason", async () => {
			const { state, refusal } = world({ keyProblem: "OpenRouter did not accept this key." });
			const error = await refusal((actions) => actions.setOpenRouterKey(admin, "sk-or-v1-wrong-key-12345"));
			assert.instanceOf(error, AdminActions.KeyRefused);
			assert.strictEqual(error.message, "OpenRouter did not accept this key.");
			assert.deepStrictEqual([state.savedKeys, state.events], [[], []]);
		});
	});

	describe("logos", () => {
		it("saves a logo, logs its type and size, not the image, and answers the versions", async () => {
			const { state, run } = world();
			const versions = await run((actions) => actions.setLogo(admin, "dark", Buffer.from("png-bytes")));
			assert.deepStrictEqual(versions, { light: null, dark: 7 });
			assert.deepStrictEqual(state.savedLogos, [{ theme: "dark", bytes: 9, by: "admin-1" }]);
			assert.deepStrictEqual(state.events, [{ actor: admin, action: "set-logo", after: { theme: "dark", mediaType: "image/png", bytes: 9 } }]);
		});

		it("passes on a refused upload", async () => {
			const { state, refusal } = world({ logoRefused: new Branding.LogoRefused({ reason: "not-image" }) });
			const error = await refusal((actions) => actions.setLogo(admin, "light", Buffer.from("text")));
			assert.deepInclude(error, { _tag: "LogoRefused", reason: "not-image" });
			assert.deepStrictEqual(state.events, []);
		});

		it("removes a logo and logs it; removing none logs nothing", async () => {
			const { state, run } = world({ logos: { light: 3, dark: null } });
			assert.deepStrictEqual(await run((actions) => actions.removeLogo(admin, "light")), { light: null, dark: null });
			assert.deepStrictEqual(await run((actions) => actions.removeLogo(admin, "dark")), { light: null, dark: null });
			assert.deepStrictEqual(state.events, [{ actor: admin, action: "remove-logo", before: { theme: "light" } }]);
		});

		it("saves and resets the app name, logging only actual changes", async () => {
			const { state, run } = world();
			assert.strictEqual(await run((actions) => actions.setAppName(admin, "Foundation AI")), "Foundation AI");
			assert.strictEqual(await run((actions) => actions.setAppName(admin, "Foundation AI")), "Foundation AI");
			assert.strictEqual(await run((actions) => actions.setAppName(admin, "")), "Ponder Chat");
			assert.deepStrictEqual(state.events, [
				{ actor: admin, action: "set-app-name", before: { appName: "Ponder Chat" }, after: { appName: "Foundation AI" } },
				{ actor: admin, action: "set-app-name", before: { appName: "Foundation AI" }, after: { appName: "Ponder Chat" } },
			]);
		});
	});

	describe("sign in with Microsoft", () => {
		const on: MicrosoftSettings = { enabled: true, tenantId: TENANT_A, clientId: TENANT_B, signUps: "invited", allowedDomains: ["example.org"] };

		it("shows the settings as saved", async () => {
			const { run } = world({ microsoft: { ...MICROSOFT_OFF, tenantId: TENANT_A } });
			assert.strictEqual((await run((actions) => actions.microsoftSignIn)).tenantId, TENANT_A);
		});

		it("saves the settings and logs them, with a changed secret marked but never shown", async () => {
			const { state, run } = world();
			const saved = await run((actions) => actions.setMicrosoftSignIn(admin, on, " the-secret "));
			assert.isTrue(saved.enabled);
			assert.deepStrictEqual(state.events, [
				{
					actor: admin,
					action: "set-microsoft-sign-in",
					before: { enabled: false, tenantId: "", clientId: "", signUps: "invited", allowedDomains: [] },
					after: { enabled: true, tenantId: TENANT_A, clientId: TENANT_B, signUps: "invited", allowedDomains: ["example.org"], secretChanged: true },
				},
			]);
			assert.notInclude(JSON.stringify(state.events), "the-secret");
		});

		it("logs that a new tenant unlinked everyone, and that Microsoft off turned email on", async () => {
			const { state, run } = world({ microsoft: { ...MICROSOFT_OFF, enabled: true, tenantId: TENANT_A }, emailOn: false });
			await run((actions) => actions.setMicrosoftSignIn(admin, { ...on, enabled: false, tenantId: TENANT_B }, undefined));
			assert.deepInclude(state.events[0]?.after, { tenantId: TENANT_B, unlinkedEveryone: true, emailOn: true });
			assert.notProperty(state.events[0]?.after, "secretChanged");
		});

		it("logs no unlink for the same tenant, nor a blank secret as changed", async () => {
			const { state, run } = world({ microsoft: { ...MICROSOFT_OFF, enabled: true, tenantId: TENANT_A } });
			await run((actions) => actions.setMicrosoftSignIn(admin, on, "   "));
			const after = state.events[0]?.after ?? {};
			assert.notProperty(after, "unlinkedEveryone");
			assert.notProperty(after, "secretChanged");
			assert.notProperty(after, "emailOn");
		});

		it("passes on settings that do not work, and logs nothing", async () => {
			const { state, refusal } = world({ saveMicrosoft: () => Effect.fail(new InvalidSettings({ problem: "tenant-format" })) });
			const error = await refusal((actions) => actions.setMicrosoftSignIn(admin, on, undefined));
			assert.deepInclude(error, { _tag: "InvalidSettings", problem: "tenant-format" });
			assert.deepStrictEqual(state.events, []);
		});

		it("forgets a person's linked Microsoft account and logs it", async () => {
			const { state, run, linked } = world({ linked: ["ana-1"] });
			await run((actions) => actions.unlinkMicrosoft(admin, "ana-1"));
			assert.isFalse(linked.has("ana-1"));
			assert.deepStrictEqual(state.events, [{ actor: admin, action: "unlink-microsoft", target: "ana-1" }]);
		});

		it("refuses to unlink a person with no linked account", async () => {
			const { state, refusal } = world();
			assert.strictEqual((await refusal((actions) => actions.unlinkMicrosoft(admin, "ana-1")))._tag, "NoOne");
			assert.deepStrictEqual(state.events, []);
		});
	});

	describe("sign in by email", () => {
		it("says whether it is on, and whether the admin signed in with Microsoft since", async () => {
			const { run } = world({ emailOn: true, signedInWithMicrosoft: true });
			assert.deepStrictEqual(await run((actions) => actions.emailSignIn(admin)), { enabled: true, signedInWithMicrosoft: true });
		});

		it("turns it off and logs the change", async () => {
			const { state, run } = world({ signedInWithMicrosoft: true });
			assert.deepStrictEqual(await run((actions) => actions.setEmailSignIn(admin, false)), { enabled: false, signedInWithMicrosoft: true });
			assert.deepStrictEqual(state.events, [{ actor: admin, action: "set-email-sign-in", before: { enabled: true }, after: { enabled: false } }]);
		});

		it("logs nothing when nothing changed", async () => {
			const { state, run } = world();
			assert.deepStrictEqual(await run((actions) => actions.setEmailSignIn(admin, true)), { enabled: true, signedInWithMicrosoft: false });
			assert.deepStrictEqual(state.events, []);
		});

		it("passes on the refusal to turn it off while Microsoft is off", async () => {
			const { state, refusal } = world({ saveEmail: () => Effect.fail(new SignInProviders.EmailNeeded({ reason: "microsoft-off" })) });
			const error = await refusal((actions) => actions.setEmailSignIn(admin, false));
			assert.deepInclude(error, { _tag: "EmailNeeded", reason: "microsoft-off" });
			assert.deepStrictEqual(state.events, []);
		});
	});

	describe("answer", () => {
		it("approves a request, logs it, and emails the person the credits", async () => {
			const { state, run } = world();
			await run((actions) => actions.answer(admin, ORIGIN, 12, { status: "approved", credits: 40 }));
			assert.deepStrictEqual(state.decisions, [{ id: 12, decision: { status: "approved", credits: 40 }, by: "admin-1" }]);
			assert.deepStrictEqual(state.events, [{ actor: admin, action: "approve-request", target: "ana-1", after: { request: 12, status: "approved", credits: 40 } }]);
			assert.deepStrictEqual(
				state.sent.map((email) => [email.to, email.subject]),
				[["ana@example.invalid", "You have more credits for today"]],
			);
			assert.include(state.sent[0]?.text, ORIGIN);
		});

		it("declines a request and emails the person that it was declined", async () => {
			const { state, run } = world();
			await run((actions) => actions.answer(admin, ORIGIN, 13, { status: "declined" }));
			assert.strictEqual(state.events[0]?.action, "decline-request");
			assert.strictEqual(state.sent[0]?.subject, "About your request for more credits");
		});

		it("keeps the answer when the email fails, and logs the failure", async () => {
			const { state, run } = world({ failEmailTo: ["ana@example.invalid"] });
			await run((actions) => actions.answer(admin, ORIGIN, 14, { status: "declined" }));
			assert.strictEqual(state.events.length, 1);
			assert.deepStrictEqual(state.sent, []);
			assert.isTrue(state.logs.some((line) => line.includes("The email could not be sent (500).")));
		});

		it("emails no one when the person's account is gone", async () => {
			const { state, run } = world({ decide: Option.some("gone-1") });
			await run((actions) => actions.answer(admin, ORIGIN, 15, { status: "approved", credits: 5 }));
			assert.strictEqual(state.events[0]?.target, "gone-1");
			assert.deepStrictEqual(state.sent, []);
		});

		it("refuses a request answered already", async () => {
			const { state, refusal } = world({ decide: Option.none() });
			const error = await refusal((actions) => actions.answer(admin, ORIGIN, 16, { status: "declined" }));
			assert.instanceOf(error, AdminActions.AnsweredAlready);
			assert.strictEqual(error.message, "This request was answered already.");
			assert.deepStrictEqual([state.events, state.sent], [[], []]);
		});
	});

	describe("outgoing email (SMTP)", () => {
		it("saves Outlook SMTP settings with sender name and logs metadata without the password", async () => {
			const { state, run } = world();
			const after = await run((actions) => actions.setSmtp(admin, { provider: "outlook", fromEmail: "Bot@Company.org", password: "secret-password", senderName: "Acme AI" }));
			assert.strictEqual(after.source, "smtp");
			assert.strictEqual(after.smtp?.fromEmail, "bot@company.org");
			assert.strictEqual(after.smtp?.senderName, "Acme AI");
			assert.deepStrictEqual(state.events, [
				{
					actor: admin,
					action: "set-email-smtp",
					before: { provider: null, host: null, fromEmail: null, senderName: null },
					after: { provider: "outlook", host: "smtp.office365.com", fromEmail: "bot@company.org", senderName: "Acme AI", passwordChanged: true },
				},
			]);
			assert.notInclude(JSON.stringify(state.events), "secret-password");
		});

		it("removes saved SMTP settings and logs what was removed", async () => {
			const { state, run } = world({
				emailStatus: {
					source: "smtp",
					smtp: {
						provider: "outlook",
						host: "smtp.office365.com",
						port: 587,
						tls: "starttls",
						fromEmail: "bot@company.org",
						username: "bot@company.org",
						senderName: "Acme AI",
						hasPassword: true,
						passwordUnreadable: false,
						updatedAt: null,
						updatedBy: null,
					},
					cloudflareFrom: "Ponder <chat@example.org>",
					defaultSenderName: "Ponder Chat",
				},
			});
			const after = await run((actions) => actions.removeSmtp(admin));
			assert.strictEqual(after.source, "cloudflare");
			assert.isNull(after.smtp);
			assert.deepStrictEqual(state.events, [{ actor: admin, action: "remove-email-smtp", before: { provider: "outlook", fromEmail: "bot@company.org" } }]);
		});

		it("sends a branded test email via SMTP, or via Cloudflare when only Cloudflare is set", async () => {
			const smtpWorld = world();
			await smtpWorld.run((actions) => actions.setAppName(admin, "Acme AI"));
			const smtpResult = await smtpWorld.run((actions) =>
				actions.testEmail({
					to: "ada@example.org",
					smtp: { provider: "outlook", fromEmail: "bot@company.org", password: "pass" },
				}),
			);
			assert.deepStrictEqual(smtpResult, { to: "ada@example.org", via: "smtp", provider: "outlook", host: "smtp.office365.com" });
			assert.strictEqual(smtpWorld.state.sentSmtp.length, 1);
			assert.strictEqual(smtpWorld.state.sentSmtp[0]?.config.senderName, "Acme AI");
			assert.strictEqual(smtpWorld.state.sentSmtp[0]?.email.subject, "Test email from Acme AI");

			const cfWorld = world({
				emailStatus: { source: "cloudflare", smtp: null, cloudflareFrom: "Ponder <chat@example.org>", defaultSenderName: "Ponder Chat" },
			});
			const cfResult = await cfWorld.run((actions) => actions.testEmail({ to: "ada@example.org" }));
			assert.deepStrictEqual(cfResult, { to: "ada@example.org", via: "cloudflare", provider: null, host: null });
			assert.strictEqual(cfWorld.state.sent.length, 1);
		});

		it("reports auth failure or missing sender on testEmail", async () => {
			const noSender = world();
			const err1 = await noSender.refusal((actions) => actions.testEmail({ to: "ada@example.org" }));
			assert.deepInclude(err1, { _tag: "InvalidEmailSettings", problem: "no-sender" });

			const badAuth = world({ failSmtpSend: new SmtpError({ reason: "auth", status: 535 }) });
			const err2 = await badAuth.refusal((actions) => actions.testEmail({ to: "ada@example.org", smtp: { provider: "outlook", fromEmail: "bot@company.org", password: "wrong" } }));
			assert.deepInclude(err2, { _tag: "InvalidEmailSettings", problem: "auth-failed", provider: "outlook" });
		});
	});

	describe("patchOrgSettings", () => {
		it("pre-validates private ZDR models before mutating any field or recording events", async () => {
			const { state, refusal } = world();
			const err = await refusal((actions) => actions.patchOrgSettings(admin, { defaultDailyCredits: 250, appName: "Changed Name", compactionModel: "not-a-private-model" }));
			assert.instanceOf(err, AdminActions.NoPrivateEndpoint);
			assert.strictEqual(state.settings.defaultDailyCredits, 100);
			assert.strictEqual(state.appName, Branding.DEFAULT_APP_NAME);
			assert.strictEqual(state.sqlLocks, 0);
			assert.deepStrictEqual(state.events, []);
		});

		it("locks settings row for update, preserves omitted creditsPerUsd, and updates appName and chatTools atomically", async () => {
			const { state, run } = world();
			const result = await run((actions) =>
				actions.patchOrgSettings(admin, {
					defaultDailyCredits: 250,
					orgDailyCredits: 5000,
					appName: "Acme AI",
					chatTools: [{ name: "tuned_tool", enabled: false, config: { depth: 4, signed: false } }],
				}),
			);
			assert.strictEqual(state.sqlLocks, 1);
			assert.strictEqual(result.settings.defaultDailyCredits, 250);
			assert.strictEqual(result.settings.creditsPerUsd, 1000);
			assert.strictEqual(result.settings.orgDailyCredits, 5000);
			assert.strictEqual(result.appName, "Acme AI");
			const tuned = result.chatTools.find((tool) => tool.name === "tuned_tool");
			assert.strictEqual(tuned?.enabled, false);
			assert.deepStrictEqual(tuned?.config, { depth: 4, signed: false });
		});

		it("rolls back earlier settings writes when a chatTool policy fails validation", async () => {
			const { state, refusal } = world();
			const err = await refusal((actions) =>
				actions.patchOrgSettings(admin, {
					defaultDailyCredits: 400,
					chatTools: [{ name: "unknown_tool", enabled: false }],
				}),
			);
			assert.instanceOf(err, AdminActions.NoTool);
			assert.strictEqual(state.settings.defaultDailyCredits, 100);
			assert.deepStrictEqual(state.events, []);
		});
	});

	describe("platform skills", () => {
		const sample: Skills.SkillDetail = {
			id: 7,
			name: "tone",
			description: "Write plainly.",
			automatic: true,
			enabled: false,
			body: "Be brief.",
			source: "---\nname: tone\n---\nBe brief.",
			updatedAt: "2026-12-01T00:00:00.000Z",
			updatedBy: null,
		};

		it("creates a platform skill and records audit without instructions body", async () => {
			const { state, run } = world();
			const res = await run((actions) => actions.createSkill(admin, { name: "tone", description: "Write plainly.", body: "Secret prompt.", automatic: true, enabled: false }));
			assert.isTrue(res.ok);
			assert.deepStrictEqual(state.events, [
				{ actor: admin, action: "create-skill", after: { id: 1, name: "tone", description: "Write plainly.", automatic: true, enabled: false } },
			]);
			assert.notInclude(JSON.stringify(state.events), "Secret prompt.");
		});

		it("logs nothing when createSkill or updateSkill is refused", async () => {
			const conflict: Skills.SaveResult = { ok: false, status: 409, error: "Taken.", errors: ["name"] };
			const { state, run } = world({ saveSkillResult: conflict, patchSkillResult: conflict });
			assert.deepStrictEqual(await run((actions) => actions.createSkill(admin, { name: "tone", description: "d", body: "b", automatic: true, enabled: false })), conflict);
			assert.deepStrictEqual(await run((actions) => actions.updateSkill(admin, 7, { description: "new" })), conflict);
			assert.deepStrictEqual(state.events, []);
		});

		it("updates a platform skill via locked patch and records instructionsChanged", async () => {
			const { state, run } = world({ skills: [sample] });
			const res = await run((actions) => actions.updateSkill(admin, 7, { body: "Be kind." }));
			assert.isTrue(res.ok);
			assert.deepStrictEqual(state.events, [
				{
					actor: admin,
					action: "update-skill",
					before: { id: 7, name: "tone", description: "Write plainly.", automatic: true, enabled: false },
					after: { id: 7, name: "tone", description: "Write plainly.", automatic: true, enabled: false, instructionsChanged: true },
				},
			]);
		});

		it("enables, disables, refuses empty, and deletes platform skills with audit trails", async () => {
			const emptySkill: Skills.SkillDetail = { ...sample, id: 8, name: "blank", body: "" };
			const { state, run } = world({ skills: [sample, emptySkill] });
			assert.strictEqual(await run((actions) => actions.setSkillEnabled(admin, 8, true)), "empty");
			assert.strictEqual(await run((actions) => actions.setSkillEnabled(admin, 99, true)), "missing");
			assert.strictEqual(await run((actions) => actions.setSkillEnabled(admin, 7, true)), "ok");
			assert.strictEqual(await run((actions) => actions.setSkillEnabled(admin, 7, false)), "ok");
			assert.isFalse(await run((actions) => actions.deleteSkill(admin, 99)));
			assert.isTrue(await run((actions) => actions.deleteSkill(admin, 7)));
			assert.deepStrictEqual(
				state.events.map((event) => event.action),
				["enable-skill", "disable-skill", "delete-skill"],
			);
		});
	});
});
