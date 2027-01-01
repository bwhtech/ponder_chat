import { skillTitle } from "../../../shared/skill-file";
import { brandName } from "../../brand";
import type { Activity } from "../api";
import { teamRoleName } from "../../../shared/team-role";
import { count, plural } from "../../numbers";
import { credits, date } from "./format";
import { AUTO_COST_OPTIONS } from "./settings-form";

/**
 * An event of the admin activity log in plain words, for the Activity page: what the
 * admin did, and the details below it, such as "a@example.com → b@example.com".
 */
export type Described = { text: string; details: string[] };

type Fields = Record<string, unknown>;

export function describe(event: Activity): Described {
	const before = event.before ?? {};
	const after = event.after ?? {};
	const describer = DESCRIBERS[event.action];
	// The server could not find the person (admin-auth-events.ts): say so, not "no change".
	if (after.targetNotFound) return { text: skillTitle(event.action), details: ["The server could not tell who this was"] };
	// An action with no words here yet, such as "stop-impersonating", reads "Stop impersonating".
	return describer ? describer(before, after) : { text: skillTitle(event.action), details: [] };
}

/** Why Ponder paused a Schedule (server/schedules/Schedules.ts, PauseCause). */
const PAUSE_REASONS: Record<string, string> = {
	workspace: "Its workspace was deleted, or they can no longer use it",
	model: "Its model is no longer available",
	account: "Their account is disabled",
	timezone: "Its time zone is no longer known",
	failures: "It failed too many times in a row",
};

const DESCRIBERS: Record<string, (before: Fields, after: Fields) => Described> = {
	"update-user": (before, after) => ({ text: updateText(before, after), details: userChanges(before, after) }),
	"set-role": (before, after) => ({ text: roleText(before, after), details: [] }),
	"ban-user": (_, after) => ({ text: "Banned", details: banDetails(after) }),
	"unban-user": () => ({ text: "Unbanned", details: [] }),
	"revoke-user-sessions": () => ({ text: "Signed them out everywhere", details: [] }),
	"revoke-user-session": () => ({ text: "Signed them out of one device", details: [] }),
	"set-daily-credits": (before, after) => ({
		text: "Set the daily credits",
		details: [`${limit(before.dailyCredits)} → ${limit(after.dailyCredits)}`],
	}),
	"grant-credits": (_, after) => ({ text: "Gave extra credits for today", details: [`+${credits(Number(after.credits))}`] }),
	"approve-request": (_, after) => ({ text: "Approved a request for credits", details: [`+${credits(Number(after.credits))}`] }),
	"decline-request": () => ({ text: "Declined a request for credits", details: [] }),
	invite: (_, after) => ({
		text: "Invited",
		details: [
			after.note ? `Note: ${after.note}` : "",
			after.dailyCredits == null ? "" : `Daily credits: ${credits(Number(after.dailyCredits))}`,
			after.emailed ? "Emailed the invite" : "",
		].filter(Boolean),
	}),
	"send-invite": () => ({ text: "Emailed the invite again", details: [] }),
	"remove-invite": () => ({ text: "Cancelled the invite", details: [] }),
	"update-settings": (before, after) => ({
		text: "Changed the credit settings",
		details: [
			changed("Default daily credits", before.defaultDailyCredits, after.defaultDailyCredits),
			changed("Credits per US dollar", before.creditsPerUsd, after.creditsPerUsd),
		].filter(Boolean),
	}),
	"set-org-daily-credits": (before, after) => ({
		text: "Changed the daily credits for everyone",
		details: [`${orgLimit(before.orgDailyCredits)} → ${orgLimit(after.orgDailyCredits)}`],
	}),
	"set-pdf-reading": (_, after) => ({
		text: "Changed how PDFs are read",
		details: [after.pdfTextOnServer ? `${brandName.value} reads the text` : "OpenRouter reads each PDF"],
	}),
	"set-compaction-model": (before, after) => ({
		text: "Changed the summary model",
		details: [`${before.compactionModel} → ${after.compactionModel}`],
	}),
	"set-title-model": (before, after) => ({
		text: "Changed the title model",
		details: [`${before.titleModel} → ${after.titleModel}`],
	}),
	"set-suggestions-model": (before, after) => ({
		text: "Changed the suggestions model",
		details: [`${before.suggestionsModel} → ${after.suggestionsModel}`],
	}),
	"set-suggestions-chat-model": (_, after) => ({
		text: after.suggestionsUseChatModel ? "Suggestions now use the chat's model" : "Suggestions now use DeepSeek V4.1 Flash",
		details: [],
	}),
	"set-auto-cost-tier": (before, after) => ({
		text: "Changed what Auto may spend",
		details: [`${tierName(before.autoCostTier)} → ${tierName(after.autoCostTier)}`],
	}),
	"set-schedules": (_, after) => ({ text: `Turned Schedules ${after.schedulesEnabled ? "on" : "off"}`, details: [] }),
	"set-max-schedules": (before, after) => ({
		text: "Changed the Schedules per person",
		details: [`${before.maxSchedulesPerUser} → ${after.maxSchedulesPerUser}`],
	}),
	"set-timezone": (before, after) => ({
		text: "Changed the system time zone",
		details: [`${before.timezone} → ${after.timezone}`],
	}),
	// A person's own Schedules (server/schedules/Schedules.ts): the actor and the target are the owner. The server keeps the id, never the title or prompt.
	"schedule.created": () => ({ text: "Made a Schedule", details: [] }),
	"schedule.paused": (_, after) => ({
		text: after.by === "ponder" ? `${brandName.value} paused their Schedule` : "Paused a Schedule",
		details: after.by === "ponder" ? [PAUSE_REASONS[String(after.reason)] ?? "It could not run"] : [],
	}),
	"schedule.deleted": () => ({ text: "Deleted a Schedule", details: [] }),
	"set-max-file-size": (before, after) => ({
		text: "Changed the largest file people can attach in a chat",
		details: [`${before.maxFileMb} MB → ${after.maxFileMb} MB`],
	}),
	"set-max-document-size": (before, after) => ({
		text: "Changed the largest document a workspace takes",
		details: [`${before.maxDocumentMb} MB → ${after.maxDocumentMb} MB`],
	}),
	"set-openrouter-key": () => ({ text: "Changed the OpenRouter key", details: [] }),
	"set-app-name": (before, after) => ({
		text: "Changed the app name",
		details: before.appName && after.appName ? [`${before.appName} → ${after.appName}`] : [],
	}),
	"set-logo": (_, after) => ({ text: `Changed the logo for ${themeName(after.theme)}`, details: [] }),
	"remove-logo": (before) => ({ text: `Removed the logo for ${themeName(before.theme)}`, details: [] }),
	// Sign in with Microsoft (server/auth/microsoft.ts). The server says that the secret changed, never the secret.
	"set-microsoft-sign-in": (before, after) => ({
		text: before.enabled === after.enabled ? "Changed sign-in with Microsoft" : `Turned ${after.enabled ? "on" : "off"} sign-in with Microsoft`,
		details: [
			changed("Directory (tenant) ID", before.tenantId, after.tenantId),
			changed("Application (client) ID", before.clientId, after.clientId),
			after.secretChanged ? "New client secret" : "",
			changed("Email domains", list(before.allowedDomains), list(after.allowedDomains)),
			changed("New accounts", signUpsName(before.signUps), signUpsName(after.signUps)),
			after.unlinkedEveryone ? "Unlinked everyone's Microsoft account, for the new directory" : "",
			after.emailOn ? "Sign-in by email is on again" : "",
		].filter(Boolean),
	}),
	"set-email-sign-in": (_, after) => ({ text: `Turned ${after.enabled ? "on" : "off"} sign-in by email`, details: [] }),
	"unlink-microsoft": () => ({ text: "Unlinked their Microsoft account", details: [] }),
	// Outgoing SMTP (server/email/EmailSettings.ts). The server never logs the password.
	"set-email-smtp": (before, after) => ({
		text: before.fromEmail ? `Changed the ${emailProviderName(after.provider)} email sender` : `Set up ${emailProviderName(after.provider)} to send email`,
		details: [
			changed("Provider", emailProviderName(before.provider), emailProviderName(after.provider)),
			changed("Server", before.host, after.host),
			changed("Email", before.fromEmail, after.fromEmail),
			changed("Sender name", before.senderName || null, after.senderName || null),
			after.passwordChanged ? "New password" : "",
		].filter(Boolean),
	}),
	"remove-email-smtp": (before) => ({
		text: "Removed the SMTP email sender",
		details: [emailProviderName(before.provider), typeof before.fromEmail === "string" ? before.fromEmail : ""].filter(Boolean),
	}),
	// Built-in Tools (server/tools/ToolPolicy.ts), under the label they had then.
	"set-tool": (before, after) => ({ text: toolText(before, after), details: toolSettings(before, after) }),
	"create-skill": (_, after) => ({ text: `Created the skill ${skillName(after)}`, details: [] }),
	"update-skill": (before, after) => ({ text: `Edited the skill ${skillName(after)}`, details: skillChanges(before, after) }),
	"enable-skill": (_, after) => ({ text: `Turned on the skill ${skillName(after)}`, details: [] }),
	"disable-skill": (_, after) => ({ text: `Turned off the skill ${skillName(after)}`, details: [] }),
	"delete-skill": (before) => ({ text: `Deleted the skill ${skillName(before)}`, details: [] }),
	// Workspaces open to everyone only (server/workspaces/Workspaces.ts). The server sends the instructions' length, not their text.
	"create-workspace": (_, after) => ({ text: `Made ${theWorkspace(after)}`, details: [instructionsLength(after)].filter(Boolean) }),
	"update-workspace": (before, after) => ({ text: `Edited ${theWorkspace(after)}`, details: workspaceChanges(before, after) }),
	"share-workspace": (before, after) => ({ text: sharingText(before, after), details: sharingChanges(before, after) }),
	"delete-workspace": (before) => ({ text: `Deleted ${theWorkspace(before)}`, details: [] }),
	"invite-to-workspace": (_, after) => ({
		text: `Invited them to ${theWorkspace(after)} (${accessName(String(after.access ?? "ask"))})`,
		details: [],
	}),
	"cancel-workspace-invite": (before) => ({ text: `Cancelled their invite to ${theWorkspace(before)}`, details: [] }),
	"add-workspace-member": (_, after) => ({
		text: after.byInvite
			? `Joined ${theWorkspace(after)} (${accessName(String(after.access ?? "ask"))}), by invite`
			: `Added them to ${theWorkspace(after)} (${accessName(String(after.access ?? "ask"))})`,
		details: [],
	}),
	"add-workspace-connector": (_, after) => ({
		text: `Added ${connectorLabel(after)} to ${theWorkspace(after)}`,
		details: typeof after.host === "string" ? [after.host] : [],
	}),
	"update-workspace-connector": (before, after) => ({
		text: `Edited ${connectorLabel(after)} in ${theWorkspace(after)}`,
		details: [changed("Name", before.connectorName, after.connectorName)].filter(Boolean),
	}),
	"remove-workspace-connector": (before) => ({
		text: `Removed ${connectorLabel(before)} from ${theWorkspace(before)}`,
		details: typeof before.host === "string" ? [before.host] : [],
	}),
	// Dashboards of workspaces open to everyone (server/workspaces/dashboards/Dashboards.ts): titles and connectors, never a path.
	"add-workspace-dashboard": (_, after) => ({
		text: `Added ${dashboardLabel(after)} to ${theWorkspace(after)}`,
		details: typeof after.connectorName === "string" ? [`On ${connectorLabel(after)}`] : [],
	}),
	"update-workspace-dashboard": (before, after) => ({
		text: `Edited ${dashboardLabel(after)} in ${theWorkspace(after)}`,
		details: [
			changed("Title", before.title, after.title),
			changed("Connector", before.connectorName, after.connectorName),
			after.pathChanged === true ? "New page" : "",
			after.descriptionChanged === true ? "New description" : "",
		].filter(Boolean),
	}),
	"remove-workspace-dashboard": (before) => ({
		text: `Removed ${dashboardLabel(before)} from ${theWorkspace(before)}`,
		details: [],
	}),
	// Teams (server/teams/Teams.ts). The person is the event's target: the first team admin, who was added, changed or removed, or the email invited.
	"create-team": (_, after) => ({ text: `Made the team ${teamName(after)}, with them as team admin`, details: [] }),
	"update-team": (before, after) => ({
		text: `Edited the team ${teamName(after)}`,
		details: [changed("Name", before.name, after.name), before.description !== after.description ? "New description" : ""].filter(Boolean),
	}),
	// At their first sign-in, the person joins each team that invited them (server/teams/joins.ts): they are the actor.
	"add-team-member": (_, after) => ({
		text: after.byInvite ? `Joined ${teamName(after)} as ${teamRoleName(after.role)}, by invite` : `Added them to ${teamName(after)} as ${teamRoleName(after.role)}`,
		details: [],
	}),
	"set-team-role": (_, after) => ({ text: `Made them ${teamRoleName(after.role)} of ${teamName(after)}`, details: [] }),
	"remove-team-member": (before) => ({ text: `Removed them from ${teamName(before)}`, details: [] }),
	// The target is the email: it has no account yet.
	"invite-to-team": (before, after) => ({
		text: `Invited them to ${teamName(after)} as ${teamRoleName(after.role)}`,
		details: before.role ? [`In place of ${teamRoleName(before.role)}`] : [],
	}),
	"cancel-team-invite": (before) => ({ text: `Cancelled their invite to ${teamName(before)}`, details: [] }),
	// No target: about the team, not one person.
	"archive-team": (_, after) => ({ text: `Archived the team ${teamName(after)}`, details: [] }),
	"restore-team": (_, after) => ({ text: `Restored the team ${teamName(after)}`, details: [] }),
	"delete-team": (before) => ({
		text: `Deleted the team ${teamName(before)}`,
		details: [[plural(Number(before.members ?? 0), "member"), plural(Number(before.grants ?? 0), "workspace grant"), plural(Number(before.invites ?? 0), "invite")].join(" · ")],
	}),
};

function toolText(before: Fields, after: Fields) {
	const tool = `the tool “${String(after.label ?? after.name ?? "")}”`;
	if (after.config && before.enabled === after.enabled) return `Changed the settings of ${tool}`;
	return `Turned ${after.enabled ? "on" : "off"} ${tool}`;
}

function toolSettings(before: Fields, after: Fields) {
	const old = fieldsOf(before.config);
	const now = fieldsOf(after.config);
	const shown = (raw: unknown) => (typeof raw === "object" && raw !== null ? JSON.stringify(raw) : raw);
	return [...new Set([...Object.keys(old), ...Object.keys(now)])].map((key) => changed(key, shown(old[key]), shown(now[key]))).filter(Boolean);
}

function fieldsOf(raw: unknown): Fields {
	return typeof raw === "object" && raw !== null ? { ...raw } : {};
}

/** “HR”, as the team was named then. */
function teamName(fields: Fields) {
	return `“${String(fields.name ?? "")}”`;
}

/** “the workspace “Handbook””, or “a workspace”: the server names a workspace only while it is open to everyone (server/admin/activity.ts). */
function theWorkspace(fields: Fields) {
	return typeof fields.name === "string" ? `the workspace “${fields.name}”` : "a workspace";
}

function dashboardLabel(fields: Fields) {
	return typeof fields.title === "string" ? `the Dashboard “${fields.title}”` : "a Dashboard";
}

function connectorLabel(fields: Fields) {
	return typeof fields.connectorName === "string" ? `the connector “${fields.connectorName}”` : "a connector";
}

function workspaceChanges(before: Fields, after: Fields) {
	return [
		changed("Name", before.name, after.name),
		before.description !== after.description ? "New description" : "",
		before.icon !== after.icon ? "New icon" : "",
		after.instructionsChanged ? `New instructions, ${count(Number(before.instructionsLength ?? 0))} → ${count(Number(after.instructionsLength ?? 0))} characters` : "",
	].filter(Boolean);
}

function instructionsLength(fields: Fields) {
	const length = Number(fields.instructionsLength ?? 0);
	return length ? `Instructions: ${count(length)} characters` : "";
}

/** Opened to everyone, closed to everyone, or a change of its people. */
function sharingText(before: Fields, after: Fields) {
	const opened = (fields: Fields) => fields.orgAccess === "ask";
	if (!opened(before) && opened(after)) return `Opened ${theWorkspace(after)} to everyone`;
	if (opened(before) && !opened(after)) return `Closed ${theWorkspace(after)} to everyone`;
	return `Changed who can use ${theWorkspace(after)}`;
}

function sharingChanges(before: Fields, after: Fields) {
	const members = (fields: Fields) => (Array.isArray(fields.members) ? fields.members.length : 0);
	const general = (fields: Fields) => (fields.orgAccess === "ask" ? "Everyone (can ask)" : "Only people added");
	const roles = (fields: Fields) => JSON.stringify(fields.members ?? []);
	return [
		changed("General access", general(before), general(after)),
		members(before) === members(after) ? "" : `Members: ${count(members(before))} → ${count(members(after))}`,
		members(before) === members(after) && roles(before) !== roles(after) ? "A member's role changed" : "",
		...teamChanges(before, after),
	].filter(Boolean);
}

/** The teams added, removed or given another role, by name. Events from before teams have no `teams`. */
function teamChanges(before: Fields, after: Fields) {
	const old = new Map(teamsOf(before).map((team) => [team.id, team]));
	const now = new Map(teamsOf(after).map((team) => [team.id, team]));
	const added = [...now.values()].filter((team) => !old.has(team.id)).map((team) => `Added the team ${team.name} (${accessName(team.access)})`);
	const removed = [...old.values()].filter((team) => !now.has(team.id)).map((team) => `Removed the team ${team.name}`);
	const changedRole = [...now.values()].flatMap((team) => {
		const was = old.get(team.id);
		return was && was.access !== team.access ? [`Team ${team.name}: ${accessName(was.access)} → ${accessName(team.access)}`] : [];
	});
	return [...added, ...changedRole, ...removed];
}

type TeamGrant = { id: string; name: string; access: string };

function teamsOf(fields: Fields): TeamGrant[] {
	if (!Array.isArray(fields.teams)) return [];
	return fields.teams.flatMap((raw: unknown) => {
		if (typeof raw !== "object" || raw === null) return [];
		const { id, name, access } = raw as Record<string, unknown>;
		return typeof id === "string" && typeof name === "string" && typeof access === "string" ? [{ id, name, access }] : [];
	});
}

function accessName(access: string) {
	return access === "edit" ? "can edit" : "can ask";
}

/** The logo's theme (server/branding/Branding.ts). */
function list(values: unknown) {
	return Array.isArray(values) ? values.join(", ") : "";
}

function signUpsName(signUps: unknown) {
	return signUps === "everyone" ? "Everyone in the organisation" : "Invited people only";
}

function themeName(theme: unknown) {
	return theme === "dark" ? "dark mode" : "light mode";
}

function emailProviderName(provider: unknown) {
	if (provider === "outlook") return "Outlook";
	if (provider === "gmail") return "Gmail";
	if (provider === "custom") return "Custom SMTP";
	return "";
}

function updateText(before: Fields, after: Fields) {
	const what = [before.email !== after.email && "the email", before.name !== after.name && "the name"].filter(Boolean);
	return what.length ? `Changed ${what.join(" and ")}` : "Changed the account";
}

const USER_FIELDS: [string, string][] = [
	["email", "Email"],
	["name", "Name"],
	["role", "Role"],
	["banned", "Banned"],
	["banReason", "Ban reason"],
	["banExpires", "Banned until"],
	["emailVerified", "Email verified"],
	["image", "Picture"],
];

function userChanges(before: Fields, after: Fields) {
	return USER_FIELDS.map(([field, label]) => changed(label, before[field], after[field])).filter(Boolean);
}

function banDetails(after: Fields) {
	const reason = after.banReason && after.banReason !== "No reason" ? `Reason: ${after.banReason}` : "";
	const until = typeof after.banExpires === "string" ? `Until ${date(after.banExpires)}` : "";
	return [reason, until].filter(Boolean);
}

function skillChanges(before: Fields, after: Fields) {
	return [
		changed("Name", before.name, after.name),
		before.description !== after.description ? "New description" : "",
		changed("Automatic", before.automatic, after.automatic),
		changed("On", before.enabled, after.enabled),
		after.instructionsChanged ? "New instructions" : "",
	].filter(Boolean);
}

/** "Label: old → new", or "" when the value did not change. */
function changed(label: string, before: unknown, after: unknown) {
	return JSON.stringify(before ?? null) === JSON.stringify(after ?? null) ? "" : `${label}: ${value(before)} → ${value(after)}`;
}

function value(raw: unknown) {
	if (raw === null || raw === undefined || raw === "") return "—";
	if (typeof raw === "boolean") return raw ? "Yes" : "No";
	if (typeof raw === "number") return credits(raw);
	return String(raw);
}

function orgLimit(raw: unknown) {
	return raw === null || raw === undefined ? "No limit" : credits(Number(raw));
}

function limit(raw: unknown) {
	return raw === null || raw === undefined ? "Default" : credits(Number(raw));
}

/** An older event of a role set to what it was has no role at all. */
function roleText(before: Fields, after: Fields) {
	if (!("role" in after)) return "Set the role, no change";
	const admin = isAdminRole(after.role);
	if ("role" in before && isAdminRole(before.role) === admin) return admin ? "Set the role to admin, no change" : "Set the role to user, no change";
	return admin ? "Made them an admin" : "Removed the admin role";
}

function isAdminRole(role: unknown) {
	return String(role ?? "")
		.split(",")
		.some((part) => part.trim() === "admin");
}

function tierName(tier: unknown) {
	return AUTO_COST_OPTIONS.find((option) => option.value === tier)?.label ?? String(tier ?? "—");
}

function skillName(fields: Fields) {
	return `“${skillTitle(String(fields.name ?? ""))}”`;
}
