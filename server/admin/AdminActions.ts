import * as PgClient from "@effect/sql-pg/PgClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";
import { CREATE_SCHEDULE, LIST_SCHEDULES } from "../../shared/schedules.ts";
import * as Auth from "../auth/Auth.ts";
import type { InvalidSettings, MicrosoftSettings, MicrosoftStatus } from "../auth/microsoft.ts";
import * as SignInProviders from "../auth/SignInProviders.ts";
import * as Branding from "../branding/Branding.ts";
import * as Credits from "../credits/Credits.ts";
import * as ExtraCredits from "../credits/ExtraCredits.ts";
import * as EmailSettings from "../email/EmailSettings.ts";
import * as Mailer from "../email/Mailer.ts";
import * as Models from "../models/Models.ts";
import * as OpenRouterKey from "../openrouter/OpenRouterKey.ts";
import * as Accounts from "../people/Accounts.ts";
import * as Invites from "../people/Invites.ts";
import * as Settings from "../settings/Settings.ts";
import * as Skills from "../skills.ts";
import { ToolPolicy, InvalidToolPolicy, type PolicyDefaults, type ResolvedPolicy, type ToolConfig } from "../tools/ToolPolicy.ts";
import { ToolRegistry, type AdminToolEntry, type ServerTool } from "../tools/ToolRegistry.ts";
import * as AdminEvents from "./AdminEvents.ts";
import * as AdminReports from "./AdminReports.ts";
import { makeActorModeration } from "./moderation-ops.ts";
import { makeOrgSettingsPatch, type OrgSettingsPatch, type OrgSettingsPatchResult } from "./org-settings-patch.ts";
import { makeSkillOps } from "./skill-ops.ts";

export type { OrgSettingsPatch, OrgSettingsPatchResult } from "./org-settings-patch.ts";

/**
 * What admins change on /admin (admin/routes.ts): people's limits and roles, bans, invites,
 * requests for more credits, the settings, the Tools, the logo and sign-in with Microsoft.
 *
 * Role, ban and sign-out go through Better Auth's admin plugin (auth.api), which checks
 * the admin's session again (the request's headers) and ends a banned person's sessions.
 *
 * Each change goes to the admin activity log (AdminEvents.ts). The changes made through
 * Better Auth are logged in its hooks (auth/AdminAuthEvents.ts), so not here.
 */

/** The admin who makes the change. */
export type Actor = { id: string; email: string };
export type EmailSignIn = { enabled: boolean; signedInWithMicrosoft: boolean };

/** No such person or invite. */
export class NoOne extends Schema.TaggedError<NoOne>()("NoOne", {}) {
	override get message() {
		return "No one here.";
	}
}

/** The last admin can't become a user. */
export class LastAdmin extends Schema.TaggedError<LastAdmin>()("LastAdmin", { appName: Schema.optional(Schema.String) }) {
	override get message() {
		return `${this.appName ?? Branding.DEFAULT_APP_NAME} needs at least one admin.`;
	}
}

/** An invite whose person has an account: it can't be taken back. */
export class SignedInAlready extends Schema.TaggedError<SignedInAlready>()("SignedInAlready", {}) {
	override get message() {
		return "They have signed in already. Ban them instead.";
	}
}

/** The summary, title and suggestions models must have a private (ZDR) endpoint. */
export class NoPrivateEndpoint extends Schema.TaggedError<NoPrivateEndpoint>()("NoPrivateEndpoint", {}) {
	override get message() {
		return "That model has no private endpoint now. Choose another.";
	}
}

/** OpenRouter did not accept the key, or could not check it: OpenRouterKey.check's fixed text. */
export class KeyRefused extends Schema.TaggedError<KeyRefused>()("KeyRefused", { reason: Schema.String }) {
	override get message() {
		return this.reason;
	}
}

/** The request for more credits was answered already. */
export class AnsweredAlready extends Schema.TaggedError<AnsweredAlready>()("AnsweredAlready", {}) {
	override get message() {
		return "This request was answered already.";
	}
}

/** No built-in Tool of that name is registered. */
export class NoTool extends Schema.TaggedError<NoTool>()("NoTool", {}) {
	override get message() {
		return "There is no such tool.";
	}
}

/** What an admin changes of a Tool: its switch, its settings, or both. */
export type ToolChange = { enabled?: boolean; config?: ToolConfig };

export type NewInvites = {
	emails: string[];
	note: string;
	dailyCredits: number | null;
	sendEmail: boolean;
	teams?: Invites.TeamAssignment[];
	workspaces?: Invites.WorkspaceAssignment[];
};
/** Emails invited or with an account already, and none invited; or how many were, and those whose email was not sent. */
export type InviteResult = { taken: string[] } | { invited: number; notSent: string[] };
export type Ban = { userId: string; reason: string; days: number | null };

export class AdminActions extends Context.Service<
	AdminActions,
	{
		/** Sets a person's daily limit, or an invite's (by email: the limit then waits in the invite); null for the default. */
		readonly setDailyCredits: (actor: Actor, id: string, credits: number | null) => Effect.Effect<void, NoOne | SqlError>;
		/** Extra credits for today. */
		readonly grant: (actor: Actor, userId: string, credits: number) => Effect.Effect<void, NoOne | SqlError>;
		readonly setRole: (headers: Headers, userId: string, role: Accounts.Role) => Effect.Effect<void, LastAdmin | Auth.AuthRefused | SqlError>;
		/** Ends every session of the person. */
		readonly signOut: (headers: Headers, userId: string) => Effect.Effect<void, Auth.AuthRefused>;
		readonly ban: (headers: Headers, ban: Ban) => Effect.Effect<void, Auth.AuthRefused>;
		readonly unban: (headers: Headers, userId: string) => Effect.Effect<void, Auth.AuthRefused>;
		/** Non-cookie actor-based moderation (MCP Server): atomic advisory lock, OAuth revocation, cache eviction, and audit. */
		readonly setRoleByActor: (actor: Actor, userId: string, role: Accounts.Role) => Effect.Effect<void, LastAdmin | NoOne | SqlError>;
		readonly banByActor: (actor: Actor, ban: Ban) => Effect.Effect<void, LastAdmin | NoOne | Auth.AuthRefused | SqlError>;
		readonly unbanByActor: (actor: Actor, userId: string) => Effect.Effect<void, NoOne | SqlError>;
		readonly signOutByActor: (actor: Actor, userId: string) => Effect.Effect<void, NoOne | SqlError>;
		/** Invites these lowercase emails, none if any is taken, and emails them if asked, with links to `origin`. */
		readonly invite: (actor: Actor, origin: string, invites: NewInvites) => Effect.Effect<InviteResult, Invites.AssignmentRefused | SqlError>;
		/** Emails an invite again. */
		readonly sendInvite: (actor: Actor, origin: string, email: string) => Effect.Effect<void, NoOne | Mailer.EmailNotSent | SqlError>;
		readonly removeInvite: (actor: Actor, email: string) => Effect.Effect<void, NoOne | SignedInAlready | SqlError>;
		/** The Settings page: the settings, the admins, the OpenRouter key's state and the models with a private endpoint. */
		readonly settings: Effect.Effect<SettingsPage, SqlError>;
		/** These return the settings after the change. */
		readonly updateSettings: (actor: Actor, input: Settings.CreditSettings) => Effect.Effect<Settings.AppSettings, SqlError>;
		/** Credits a day for everyone together, or null for no limit (credits/Credits.ts). */
		readonly setOrgDailyCredits: (actor: Actor, credits: number | null) => Effect.Effect<Settings.AppSettings, SqlError>;
		readonly setPdfReading: (actor: Actor, onServer: boolean) => Effect.Effect<Settings.AppSettings, SqlError>;
		readonly setCompactionModel: (actor: Actor, model: string) => Effect.Effect<Settings.AppSettings, NoPrivateEndpoint | SqlError>;
		readonly setTitleModel: (actor: Actor, model: string) => Effect.Effect<Settings.AppSettings, NoPrivateEndpoint | SqlError>;
		readonly setSuggestionsModel: (actor: Actor, model: string) => Effect.Effect<Settings.AppSettings, NoPrivateEndpoint | SqlError>;
		readonly setSuggestionsUseChatModel: (actor: Actor, on: boolean) => Effect.Effect<Settings.AppSettings, SqlError>;
		readonly setAutoCostTier: (actor: Actor, tier: Settings.AutoCostTier) => Effect.Effect<Settings.AppSettings, SqlError>;
		/** Schedules on or off for everyone (schedules/), and with them the chat's two Schedule Tools. */
		readonly setSchedulesEnabled: (actor: Actor, on: boolean) => Effect.Effect<Settings.AppSettings, SqlError>;
		/** The most Schedules one person may have, within Settings.MAX_SCHEDULES_RANGE. */
		readonly setMaxSchedulesPerUser: (actor: Actor, max: number) => Effect.Effect<Settings.AppSettings, SqlError>;
		readonly setTimezone: (actor: Actor, timezone: string) => Effect.Effect<Settings.AppSettings, SqlError>;
		readonly setMaxFileMb: (actor: Actor, mb: number) => Effect.Effect<Settings.AppSettings, SqlError>;
		readonly setMaxDocumentMb: (actor: Actor, mb: number) => Effect.Effect<Settings.AppSettings, SqlError>;
		/** Saves the key once OpenRouter accepts it: a wrong key would stop every reply. The key's state after it. */
		readonly setOpenRouterKey: (actor: Actor, key: string) => Effect.Effect<OpenRouterKey.KeyStatus, KeyRefused | SqlError>;
		/** Sets the organisation's app name (branding/Branding.ts). Empty resets to "Ponder Chat". Returns the effective name. */
		readonly setAppName: (actor: Actor, appName: string) => Effect.Effect<string, SqlError>;
		/** Sets the organisation's logo for a theme (branding/Branding.ts). Which logos are set, after it. */
		readonly setLogo: (actor: Actor, theme: Branding.Theme, upload: Buffer) => Effect.Effect<Branding.LogoVersions, Branding.LogoRefused | SqlError>;
		/** Back to Ponder's logo for a theme. Which logos are set, after it. */
		readonly removeLogo: (actor: Actor, theme: Branding.Theme) => Effect.Effect<Branding.LogoVersions, SqlError>;
		/** Sign in with Microsoft, as the Settings page shows it: without the client secret. */
		readonly microsoftSignIn: Effect.Effect<MicrosoftStatus, SqlError>;
		/** Checks and saves Microsoft sign-in (auth/microsoft.ts). Without a client secret, the saved one stays. The settings after it. */
		readonly setMicrosoftSignIn: (actor: Actor, settings: MicrosoftSettings, clientSecret: string | undefined) => Effect.Effect<MicrosoftStatus, InvalidSettings | SqlError>;
		/**
		 * Forgets which Microsoft account a person signs in with: for a person whose account the
		 * directory made again, whom sign-in refuses as "linked to another account".
		 */
		readonly unlinkMicrosoft: (actor: Actor, userId: string) => Effect.Effect<void, NoOne | SqlError>;
		/**
		 * Whether people can sign in by email now (auth/SignInProviders.ts), and whether the admin
		 * signed in with Microsoft since its settings were saved, which turning it off needs.
		 */
		readonly emailSignIn: (actor: Actor) => Effect.Effect<EmailSignIn, SqlError>;
		/** Turns sign-in by email on or off: off only while Microsoft works for this admin. How it is after. */
		readonly setEmailSignIn: (actor: Actor, enabled: boolean) => Effect.Effect<EmailSignIn, SignInProviders.EmailNeeded | SqlError>;
		/** Outgoing email settings (email/EmailSettings.ts), without the SMTP password. */
		readonly emailSettings: Effect.Effect<EmailSettings.EmailStatus, SqlError>;
		/** Verifies and saves SMTP credentials (Outlook, Gmail or Custom) encrypted. The email status after it. */
		readonly setSmtp: (actor: Actor, input: EmailSettings.SaveSmtpInput) => Effect.Effect<EmailSettings.EmailStatus, EmailSettings.InvalidEmailSettings | SqlError>;
		/** Removes the saved SMTP sender so Ponder falls back to Cloudflare (if set) or logs. */
		readonly removeSmtp: (actor: Actor) => Effect.Effect<EmailSettings.EmailStatus, SqlError>;
		/** Every built-in Tool, with the organisation's policy and whether what it needs is set up. */
		readonly tools: Effect.Effect<readonly AdminToolEntry[], SqlError>;
		/**
		 * Turns a Tool on or off for everyone, or saves its settings over its defaults: `{}` goes
		 * back to them. The Tool after it. Schedules are on while one of their Tools is.
		 */
		readonly setTool: (actor: Actor, name: string, change: ToolChange) => Effect.Effect<AdminToolEntry, NoTool | InvalidToolPolicy | SqlError>;
		/** Sends a test email using the given SMTP settings (or the active saved sender). */
		readonly testEmail: (input: {
			to: string;
			smtp?: EmailSettings.SaveSmtpInput;
		}) => Effect.Effect<
			{ to: string; via: "smtp" | "cloudflare"; provider: string | null; host: string | null },
			EmailSettings.InvalidEmailSettings | Mailer.EmailNotSent | SqlError
		>;
		/** Answers a request for more credits, then emails the person, with a link to `origin`. A failed email does not undo the answer. */
		readonly answer: (actor: Actor, origin: string, requestId: number, decision: ExtraCredits.Decision) => Effect.Effect<void, AnsweredAlready | SqlError>;
		/** Atomically pre-validates models, locks the settings row, and applies org settings + built-in Tool updates. */
		readonly patchOrgSettings: (actor: Actor, patch: OrgSettingsPatch) => Effect.Effect<OrgSettingsPatchResult, NoPrivateEndpoint | NoTool | InvalidToolPolicy | SqlError>;
		/** Audited Platform Skill mutations shared by `/api/admin/skills` and `/mcp`. */
		readonly createSkill: (actor: Actor, input: Omit<Skills.SkillInput, "id" | "expectedUpdatedAt">) => Effect.Effect<Skills.SaveResult, SqlError>;
		readonly updateSkill: (actor: Actor, id: number, changes: Skills.PatchSkillInput) => Effect.Effect<Skills.SaveResult, SqlError>;
		readonly setSkillEnabled: (actor: Actor, id: number, enabled: boolean) => Effect.Effect<"ok" | "missing" | "empty", SqlError>;
		readonly deleteSkill: (actor: Actor, id: number) => Effect.Effect<boolean, SqlError>;
	}
>()("ponder/admin/AdminActions") {}

/** The policy rows that /admin changes: the whole organisation's. */
const ORG = { scopeType: "org", scopeId: "" } as const;
const SCHEDULE_TOOLS: readonly string[] = [LIST_SCHEDULES, CREATE_SCHEDULE];

type SettingsPage = Settings.AppSettings & {
	admins: { id: string; name: string; email: string }[];
	openRouterKey: OpenRouterKey.KeyStatus;
	models: { id: string; name: string }[];
};

const make = Effect.gen(function* () {
	const sql = yield* PgClient.PgClient;
	const auth = yield* Auth.Auth;
	const accounts = yield* Accounts.Accounts;
	const invites = yield* Invites.Invites;
	const credits = yield* Credits.Credits;
	const extraCredits = yield* ExtraCredits.ExtraCredits;
	const settings = yield* Settings.Settings;
	const skills = yield* Skills.Skills;
	const branding = yield* Branding.Branding;
	const signInProviders = yield* SignInProviders.SignInProviders;
	const openRouterKey = yield* OpenRouterKey.OpenRouterKey;
	const models = yield* Models.Models;
	const emailSettings = yield* EmailSettings.EmailSettings;
	const mailer = yield* Mailer.Mailer;
	const adminEvents = yield* AdminEvents.AdminEvents;
	const reports = yield* AdminReports.AdminReports;
	const toolRegistry = yield* ToolRegistry;
	const toolPolicy = yield* ToolPolicy;

	const record = (actor: Actor, action: string, details: Pick<AdminEvents.AdminEvent, "target" | "before" | "after"> = {}) =>
		adminEvents.record({ actor: { id: actor.id, email: actor.email }, action, ...details });

	const logEmailError = (error: Mailer.EmailNotSent) => Effect.logError("email:", error.message);

	/** A person's own daily limit, or an invite's (by email). null for the default. */
	const ownDailyCredits = (id: string) =>
		id.includes("@") ? Effect.map(invites.inviteCredits(id), (limit) => Option.getOrNull(limit)) : Effect.map(credits.ownLimit(id), (limit) => Option.getOrNull(limit));

	/** False when there is no such person or invite. */
	const saveDailyCredits = Effect.fnUntraced(function* (id: string, dailyCredits: number | null) {
		if (id.includes("@")) return yield* invites.setInviteCredits(id, dailyCredits);
		if (!(yield* accounts.hasAccount(id))) return false;
		yield* credits.setDailyCredits(id, dailyCredits);
		return true;
	});

	const setDailyCredits = Effect.fn("AdminActions.setDailyCredits")(function* (actor: Actor, id: string, dailyCredits: number | null) {
		const target = id.includes("@") ? id.toLowerCase() : id;
		const before = { dailyCredits: yield* ownDailyCredits(target) };
		if (!(yield* saveDailyCredits(target, dailyCredits))) return yield* new NoOne();
		yield* record(actor, "set-daily-credits", { target, before, after: { dailyCredits } });
	});

	const grant = Effect.fn("AdminActions.grant")(function* (actor: Actor, userId: string, amount: number) {
		if (!(yield* accounts.hasAccount(userId))) return yield* new NoOne();
		yield* extraCredits.grant(userId, amount, actor.id);
		yield* record(actor, "grant-credits", { target: userId, after: { credits: amount } });
	});

	const setRole = Effect.fn("AdminActions.setRole")(function* (headers: Headers, userId: string, role: Accounts.Role) {
		if (role === "user" && (yield* reports.admins).every((admin) => admin.id === userId)) return yield* new LastAdmin({ appName: yield* branding.appName });
		yield* auth.call((api) => api.setRole({ body: { userId, role }, headers }));
	});

	const signOut = Effect.fn("AdminActions.signOut")(function* (headers: Headers, userId: string) {
		yield* auth.call((api) => api.revokeUserSessions({ body: { userId }, headers }));
	});

	const ban = Effect.fn("AdminActions.ban")(function* (headers: Headers, { userId, reason, days }: Ban) {
		const banned = { userId, banReason: reason || undefined, banExpiresIn: days ? days * 86_400 : undefined };
		yield* auth.call((api) => api.banUser({ body: banned, headers }));
	});

	const unban = Effect.fn("AdminActions.unban")(function* (headers: Headers, userId: string) {
		yield* auth.call((api) => api.unbanUser({ body: { userId }, headers }));
	});

	/** Sends the invite emails. Returns the addresses that could not be sent to. */
	const emailInvites = Effect.fnUntraced(function* (origin: string, emails: ReadonlyArray<string>) {
		const notSent: string[] = [];
		const withMicrosoft = !(yield* signInProviders.active).email;
		for (const email of emails) {
			yield* mailer.send(Mailer.inviteEmail(email, origin, withMicrosoft)).pipe(
				Effect.catchTags({
					EmailNotSent: (error) =>
						Effect.andThen(
							logEmailError(error),
							Effect.sync(() => notSent.push(email)),
						),
				}),
			);
		}
		return notSent;
	});

	const invite = Effect.fn("AdminActions.invite")(function* (actor: Actor, origin: string, input: NewInvites) {
		const emails = [...new Set(input.emails)];
		const saved = yield* invites.allowMany(emails, {
			note: input.note,
			invitedBy: actor.id,
			dailyCredits: input.dailyCredits,
			teams: input.teams,
			workspaces: input.workspaces,
		});
		if ("taken" in saved) return { taken: saved.taken } satisfies InviteResult;
		const notSent = input.sendEmail ? yield* emailInvites(origin, emails) : [];
		for (const email of emails) {
			const emailed = input.sendEmail && !notSent.includes(email);
			yield* record(actor, "invite", { target: email, after: { note: input.note, dailyCredits: input.dailyCredits, emailed } });
			for (const { team, name, role } of saved.teams) {
				yield* record(actor, "invite-to-team", { target: email, after: { team, name, role } });
			}
			for (const { workspace, access, orgAccess } of saved.workspaces) {
				if (orgAccess !== "none") yield* record(actor, "invite-to-workspace", { target: email, after: { workspace, access } });
			}
		}
		return { invited: emails.length, notSent } satisfies InviteResult;
	});

	const sendInvite = Effect.fn("AdminActions.sendInvite")(function* (actor: Actor, origin: string, email: string) {
		if (!(yield* invites.invited(email))) return yield* new NoOne();
		const withMicrosoft = !(yield* signInProviders.active).email;
		yield* mailer.send(Mailer.inviteEmail(email, origin, withMicrosoft)).pipe(Effect.tapError(logEmailError));
		yield* record(actor, "send-invite", { target: email });
	});

	const removeInvite = Effect.fn("AdminActions.removeInvite")(function* (actor: Actor, email: string) {
		if (yield* accounts.hasAccount(email)) return yield* new SignedInAlready();
		const removed = yield* invites.disallow(email);
		if (!removed.invited && !removed.teamInvites.length && !removed.workspaceInvites.length) return yield* new NoOne();
		if (removed.invited) yield* record(actor, "remove-invite", { target: email });
		for (const before of removed.teamInvites) yield* record(actor, "cancel-team-invite", { target: email, before });
		for (const { workspace, access, orgAccess } of removed.workspaceInvites) {
			if (orgAccess !== "none") yield* record(actor, "cancel-workspace-invite", { target: email, before: { workspace, access } });
		}
	});

	const settingsPage = Effect.gen(function* () {
		const { current, admins, key, available } = yield* Effect.all({ current: settings.get, admins: reports.admins, key: openRouterKey.status, available: models.privateModels });
		return {
			...current,
			admins,
			openRouterKey: key,
			// Only models with a private (ZDR) endpoint: another would fall back to the chat's own model.
			models: available.map(({ id, name }) => ({ id, name })),
		} satisfies SettingsPage;
	}).pipe(Effect.withSpan("AdminActions.settings"));

	const updateSettings = Effect.fn("AdminActions.updateSettings")(function* (actor: Actor, input: Settings.CreditSettings) {
		const { defaultDailyCredits, creditsPerUsd } = yield* settings.get;
		yield* settings.update(input, actor.id);
		yield* record(actor, "update-settings", { before: { defaultDailyCredits, creditsPerUsd }, after: input });
		return yield* settings.get;
	});

	const setOrgDailyCredits = Effect.fn("AdminActions.setOrgDailyCredits")(function* (actor: Actor, credits: number | null) {
		const before = { orgDailyCredits: (yield* settings.get).orgDailyCredits };
		yield* settings.setOrgDailyCredits(credits, actor.id);
		yield* record(actor, "set-org-daily-credits", { before, after: { orgDailyCredits: credits } });
		return yield* settings.get;
	});

	const setPdfReading = Effect.fn("AdminActions.setPdfReading")(function* (actor: Actor, onServer: boolean) {
		const before = { pdfTextOnServer: (yield* settings.get).pdfTextOnServer };
		yield* settings.setPdfTextOnServer(onServer, actor.id);
		yield* record(actor, "set-pdf-reading", { before, after: { pdfTextOnServer: onServer } });
		return yield* settings.get;
	});

	const setCompactionModel = Effect.fn("AdminActions.setCompactionModel")(function* (actor: Actor, model: string) {
		const available = yield* models.privateModels;
		if (!available.some((one) => one.id === model)) return yield* new NoPrivateEndpoint();
		const before = { compactionModel: (yield* settings.get).compactionModel };
		yield* settings.setCompactionModel(model, actor.id);
		yield* record(actor, "set-compaction-model", { before, after: { compactionModel: model } });
		return yield* settings.get;
	});

	const setTitleModel = Effect.fn("AdminActions.setTitleModel")(function* (actor: Actor, model: string) {
		const available = yield* models.privateModels;
		if (!available.some((one) => one.id === model)) return yield* new NoPrivateEndpoint();
		const before = { titleModel: (yield* settings.get).titleModel };
		yield* settings.setTitleModel(model, actor.id);
		yield* record(actor, "set-title-model", { before, after: { titleModel: model } });
		return yield* settings.get;
	});

	const setSuggestionsModel = Effect.fn("AdminActions.setSuggestionsModel")(function* (actor: Actor, model: string) {
		const available = yield* models.privateModels;
		if (!available.some((one) => one.id === model)) return yield* new NoPrivateEndpoint();
		const before = { suggestionsModel: (yield* settings.get).suggestionsModel };
		yield* settings.setSuggestionsModel(model, actor.id);
		yield* record(actor, "set-suggestions-model", { before, after: { suggestionsModel: model } });
		return yield* settings.get;
	});

	const setSuggestionsUseChatModel = Effect.fn("AdminActions.setSuggestionsUseChatModel")(function* (actor: Actor, on: boolean) {
		const before = { suggestionsUseChatModel: (yield* settings.get).suggestionsUseChatModel };
		yield* settings.setSuggestionsUseChatModel(on, actor.id);
		yield* record(actor, "set-suggestions-chat-model", { before, after: { suggestionsUseChatModel: on } });
		return yield* settings.get;
	});

	const setAutoCostTier = Effect.fn("AdminActions.setAutoCostTier")(function* (actor: Actor, tier: Settings.AutoCostTier) {
		const before = { autoCostTier: (yield* settings.get).autoCostTier };
		yield* settings.setAutoCostTier(tier, actor.id);
		yield* record(actor, "set-auto-cost-tier", { before, after: { autoCostTier: tier } });
		return yield* settings.get;
	});

	/** Inside withSchedulesLocked, which gives `before`. */
	const saveSchedulesEnabled = Effect.fnUntraced(function* (actor: Actor, before: boolean, on: boolean) {
		yield* settings.setSchedulesEnabled(on, actor.id);
		yield* record(actor, "set-schedules", { before: { schedulesEnabled: before }, after: { schedulesEnabled: on } });
	});

	const setSchedulesEnabled = Effect.fn("AdminActions.setSchedulesEnabled")(function* (actor: Actor, on: boolean) {
		yield* settings.withSchedulesLocked(
			Effect.fnUntraced(function* (before) {
				for (const toolName of SCHEDULE_TOOLS) {
					// Without a config there is nothing to refuse.
					yield* toolPolicy.set({ ...ORG, toolName, enabled: on, updatedBy: actor.id }).pipe(Effect.catchTags({ InvalidToolPolicy: Effect.die }));
				}
				yield* saveSchedulesEnabled(actor, before, on);
			}),
		);
		return yield* settings.get;
	});

	/** The organisation's policies of these Tools now. Not the catalog: that also checks what each Tool needs, which has no place in a transaction. */
	const policiesOf = (tools: readonly ServerTool[]) => {
		const defaults: PolicyDefaults = new Map(tools.map(({ name, admin }) => [name, { enabled: admin.defaultEnabled, config: admin.defaultConfig ?? {} }]));
		return toolPolicy.evaluate(defaults, {}, { fresh: true });
	};

	const setTool = Effect.fn("AdminActions.setTool")(function* (actor: Actor, name: string, change: ToolChange) {
		const tool = yield* Effect.flatMap(toolRegistry.get(name), Effect.fromOption).pipe(Effect.catchTags({ NoSuchElementError: () => new NoTool() }));
		const { label, configSchema, defaultConfig } = tool.admin;
		if (change.config && !configSchema) return yield* new InvalidToolPolicy({ reason: "config", issues: ["This tool has no settings."] });
		const scheduleTools = (yield* toolRegistry.list).filter((each) => SCHEDULE_TOOLS.includes(each.name));
		const now = Effect.map(policiesOf([tool]), (policies) => policies[name]!);
		const shown = ({ enabled, config }: ResolvedPolicy) => ({ name, label, enabled, ...(change.config && { config }) });
		yield* settings.withSchedulesLocked(
			Effect.fnUntraced(function* (schedulesEnabled) {
				const before = yield* now;
				yield* toolPolicy.set({
					...ORG,
					toolName: name,
					enabled: change.enabled ?? before.enabled,
					...(change.config && { config: { ...defaultConfig, ...change.config }, configSchema }),
					updatedBy: actor.id,
				});
				yield* record(actor, "set-tool", { before: shown(before), after: shown(yield* now) });
				if (!SCHEDULE_TOOLS.includes(name)) return;
				const on = Object.values(yield* policiesOf(scheduleTools)).some(({ enabled }) => enabled);
				if (schedulesEnabled !== on) yield* saveSchedulesEnabled(actor, schedulesEnabled, on);
			}),
		);
		const entry = (yield* toolRegistry.adminCatalog).find((each) => each.name === name);
		return entry ?? (yield* new NoTool());
	});

	const setMaxSchedulesPerUser = Effect.fn("AdminActions.setMaxSchedulesPerUser")(function* (actor: Actor, max: number) {
		const before = { maxSchedulesPerUser: (yield* settings.get).maxSchedulesPerUser };
		yield* settings.setMaxSchedulesPerUser(max, actor.id);
		yield* record(actor, "set-max-schedules", { before, after: { maxSchedulesPerUser: max } });
		return yield* settings.get;
	});

	const setTimezone = Effect.fn("AdminActions.setTimezone")(function* (actor: Actor, timezone: string) {
		const before = { timezone: (yield* settings.get).timezone };
		yield* settings.setTimezone(timezone, actor.id);
		yield* record(actor, "set-timezone", { before, after: { timezone } });
		return yield* settings.get;
	});

	const setMaxFileMb = Effect.fn("AdminActions.setMaxFileMb")(function* (actor: Actor, mb: number) {
		const before = { maxFileMb: (yield* settings.get).maxFileMb };
		yield* settings.setMaxFileMb(mb, actor.id);
		yield* record(actor, "set-max-file-size", { before, after: { maxFileMb: mb } });
		return yield* settings.get;
	});

	const setMaxDocumentMb = Effect.fn("AdminActions.setMaxDocumentMb")(function* (actor: Actor, mb: number) {
		const before = { maxDocumentMb: (yield* settings.get).maxDocumentMb };
		yield* settings.setMaxDocumentMb(mb, actor.id);
		yield* record(actor, "set-max-document-size", { before, after: { maxDocumentMb: mb } });
		return yield* settings.get;
	});

	const setOpenRouterKey = Effect.fn("AdminActions.setOpenRouterKey")(function* (actor: Actor, key: string) {
		const problem = yield* openRouterKey.check(key);
		if (Option.isSome(problem)) return yield* new KeyRefused({ reason: problem.value });
		yield* openRouterKey.save(key, actor.id);
		// That the key changed, never the key or any part of it.
		yield* record(actor, "set-openrouter-key");
		return yield* openRouterKey.status;
	});

	const setAppName = Effect.fn("AdminActions.setAppName")(function* (actor: Actor, appName: string) {
		const before = yield* branding.appName;
		const after = yield* branding.saveAppName(appName, actor.id);
		if (after !== before) yield* record(actor, "set-app-name", { before: { appName: before }, after: { appName: after } });
		return after;
	});

	// The log keeps the type and size of the image, not the image.
	const setLogo = Effect.fn("AdminActions.setLogo")(function* (actor: Actor, theme: Branding.Theme, upload: Buffer) {
		const logo = yield* branding.save(theme, upload, actor.id);
		yield* record(actor, "set-logo", { after: { theme, mediaType: logo.mediaType, bytes: logo.data.length } });
		return yield* branding.versions;
	});

	const removeLogo = Effect.fn("AdminActions.removeLogo")(function* (actor: Actor, theme: Branding.Theme) {
		if (yield* branding.remove(theme)) yield* record(actor, "remove-logo", { before: { theme } });
		return yield* branding.versions;
	});

	// The log keeps what was set and that the secret changed, never the secret.
	const setMicrosoftSignIn = Effect.fn("AdminActions.setMicrosoftSignIn")(function* (actor: Actor, input: MicrosoftSettings, clientSecret: string | undefined) {
		const shown = ({ enabled, tenantId, clientId, signUps, allowedDomains }: MicrosoftStatus) => ({ enabled, tenantId, clientId, signUps, allowedDomains });
		const before = yield* signInProviders.microsoft;
		const emailBefore = (yield* signInProviders.active).email;
		const after = yield* signInProviders.saveMicrosoft(input, clientSecret, actor.id);
		// A new tenant unlinks everyone, and Microsoft off turns email on again (SignInProviders.ts): the log says so.
		const unlinked = before.tenantId !== "" && before.tenantId !== after.tenantId;
		const emailOn = !emailBefore && (yield* signInProviders.active).email;
		yield* record(actor, "set-microsoft-sign-in", {
			before: shown(before),
			after: { ...shown(after), ...(clientSecret?.trim() && { secretChanged: true }), ...(unlinked && { unlinkedEveryone: true }), ...(emailOn && { emailOn: true }) },
		});
		return after;
	});

	const emailSignIn = Effect.fn("AdminActions.emailSignIn")(function* (actor: Actor) {
		const enabled = (yield* signInProviders.active).email;
		return { enabled, signedInWithMicrosoft: yield* signInProviders.signedInSinceSaved(actor.id) } satisfies EmailSignIn;
	});

	const setEmailSignIn = Effect.fn("AdminActions.setEmailSignIn")(function* (actor: Actor, enabled: boolean) {
		const before = (yield* signInProviders.active).email;
		const after = yield* signInProviders.saveEmail(enabled, actor.id);
		if (after !== before) yield* record(actor, "set-email-sign-in", { before: { enabled: before }, after: { enabled: after } });
		return yield* emailSignIn(actor);
	});

	const unlinkMicrosoft = Effect.fn("AdminActions.unlinkMicrosoft")(function* (actor: Actor, userId: string) {
		if (!(yield* signInProviders.unlink(userId))) return yield* new NoOne();
		yield* record(actor, "unlink-microsoft", { target: userId });
	});

	// The log keeps the provider, host, sender email and name, and that the password changed — never the password.
	const setSmtp = Effect.fn("AdminActions.setSmtp")(function* (actor: Actor, input: EmailSettings.SaveSmtpInput) {
		const before = yield* emailSettings.status;
		const after = yield* emailSettings.saveSmtp(input, actor.id);
		const summary = (smtp: EmailSettings.EmailStatus["smtp"]) =>
			smtp
				? { provider: smtp.provider, host: smtp.host, fromEmail: smtp.fromEmail, senderName: smtp.senderName }
				: { provider: null, host: null, fromEmail: null, senderName: null };
		yield* record(actor, "set-email-smtp", {
			before: summary(before.smtp),
			after: { ...summary(after.smtp), ...(input.password?.trim() && { passwordChanged: true }) },
		});
		return after;
	});

	const removeSmtp = Effect.fn("AdminActions.removeSmtp")(function* (actor: Actor) {
		const { removed, status } = yield* emailSettings.removeSmtp;
		if (Option.isSome(removed)) yield* record(actor, "remove-email-smtp", { before: removed.value });
		return status;
	});

	const testEmail = Effect.fn("AdminActions.testEmail")(function* (input: { to: string; smtp?: EmailSettings.SaveSmtpInput }) {
		const [smtp, appName] = yield* Effect.all([emailSettings.resolveSmtp(input.smtp), branding.appName], { concurrency: "unbounded" });
		if (Option.isSome(smtp)) {
			const effectiveSmtp = { ...smtp.value, senderName: smtp.value.senderName || appName };
			yield* emailSettings.sendSmtp(effectiveSmtp, Mailer.testEmail(input.to, appName)).pipe(
				Effect.catchTags({
					SmtpError: (error) => {
						if (error.reason === "auth") return Effect.fail(new EmailSettings.InvalidEmailSettings({ problem: "auth-failed", provider: smtp.value.provider }));
						if (error.reason === "unreachable") return Effect.fail(new EmailSettings.InvalidEmailSettings({ problem: "unreachable", provider: smtp.value.provider }));
						return Effect.fail(new Mailer.EmailNotSent({ status: error.status, cause: error.cause }));
					},
				}),
			);
			return { to: input.to, via: "smtp" as const, provider: smtp.value.provider, host: smtp.value.host };
		}
		const current = yield* emailSettings.status;
		if (current.source === "cloudflare") {
			yield* mailer.send(Mailer.testEmail(input.to));
			return { to: input.to, via: "cloudflare" as const, provider: null, host: null };
		}
		return yield* new EmailSettings.InvalidEmailSettings({ problem: "no-sender" });
	});

	const answer = Effect.fn("AdminActions.answer")(function* (actor: Actor, origin: string, requestId: number, decision: ExtraCredits.Decision) {
		const userId = yield* extraCredits.decide(requestId, decision, actor.id);
		if (Option.isNone(userId)) return yield* new AnsweredAlready();
		yield* record(actor, `${decision.status === "approved" ? "approve" : "decline"}-request`, { target: userId.value, after: { request: requestId, ...decision } });
		const email = yield* accounts.emailOf(userId.value);
		const granted = decision.status === "approved" ? decision.credits : null;
		if (Option.isSome(email)) yield* mailer.send(Mailer.creditAnswerEmail(email.value, origin, granted)).pipe(Effect.catchTags({ EmailNotSent: logEmailError }));
	});

	const moderation = makeActorModeration({
		sql,
		auth,
		events: adminEvents,
		branding,
		noOne: () => new NoOne(),
		lastAdmin: (appName) => new LastAdmin({ appName }),
	});
	const skillOps = makeSkillOps({ skills, events: adminEvents });
	const patchOrgSettings = makeOrgSettingsPatch({
		sql,
		settings,
		models,
		branding,
		noPrivateEndpoint: () => new NoPrivateEndpoint(),
		mutators: {
			settings: settingsPage,
			updateSettings,
			setOrgDailyCredits,
			setPdfReading,
			setCompactionModel,
			setTitleModel,
			setSuggestionsModel,
			setSuggestionsUseChatModel,
			setAutoCostTier,
			setSchedulesEnabled,
			setMaxSchedulesPerUser,
			setTimezone,
			setMaxFileMb,
			setMaxDocumentMb,
			setAppName,
			setTool,
		},
	});

	return AdminActions.of({
		setDailyCredits,
		grant,
		setRole,
		signOut,
		ban,
		unban,
		...moderation,
		invite,
		sendInvite,
		removeInvite,
		settings: settingsPage,
		updateSettings,
		setOrgDailyCredits,
		setPdfReading,
		setCompactionModel,
		setTitleModel,
		setSuggestionsModel,
		setSuggestionsUseChatModel,
		setAutoCostTier,
		setSchedulesEnabled,
		setMaxSchedulesPerUser,
		setTimezone,
		setMaxFileMb,
		setMaxDocumentMb,
		setOpenRouterKey,
		setAppName,
		setLogo,
		removeLogo,
		microsoftSignIn: signInProviders.microsoft,
		setMicrosoftSignIn,
		emailSignIn,
		setEmailSignIn,
		unlinkMicrosoft,
		emailSettings: emailSettings.status,
		setSmtp,
		removeSmtp,
		tools: toolRegistry.adminCatalog,
		setTool,
		testEmail,
		answer,
		patchOrgSettings,
		...skillOps,
	});
});

export const layer = Layer.effect(AdminActions, make);
