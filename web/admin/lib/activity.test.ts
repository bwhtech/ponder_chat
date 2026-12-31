import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Activity } from "../api";

vi.mock("frappe-ui", () => ({ dayjs: () => undefined, dialog: {}, toast: {} }));

const { describe: describeEvent } = await import("./activity");

type Fields = Record<string, unknown>;
function event(action: string, before: Fields | null = null, after: Fields | null = null): Activity {
	return { id: 1, action, before, after } as unknown as Activity;
}
const text = (action: string, before: Fields | null = null, after: Fields | null = null) => describeEvent(event(action, before, after));

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date(2026, 10, 20, 12));
});
afterEach(() => vi.useRealTimers());

describe("describe", () => {
	it("says the server could not find the person", () => {
		expect(text("ban-user", {}, { targetNotFound: true })).toEqual({ text: "Ban user", details: ["The server could not tell who this was"] });
	});

	it("words an unknown action from its name", () => {
		expect(text("stop-impersonating")).toEqual({ text: "Stop impersonating", details: [] });
	});

	it("describes account changes", () => {
		expect(text("update-user", { email: "a@x.io", name: "A" }, { email: "b@x.io", name: "B" })).toEqual({
			text: "Changed the email and the name",
			details: ["Email: a@x.io → b@x.io", "Name: A → B"],
		});
		expect(text("update-user", { name: "A" }, { name: "B" }).text).toBe("Changed the name");
		expect(text("update-user", { banned: false, image: null }, { banned: true })).toEqual({ text: "Changed the account", details: ["Banned: No → Yes"] });
	});

	it("describes role changes, old and new", () => {
		expect(text("set-role", {}, {}).text).toBe("Set the role, no change");
		expect(text("set-role", { role: "admin" }, { role: "admin" }).text).toBe("Set the role to admin, no change");
		expect(text("set-role", { role: "user" }, { role: "user" }).text).toBe("Set the role to user, no change");
		expect(text("set-role", { role: "user" }, { role: "user, admin" }).text).toBe("Made them an admin");
		expect(text("set-role", { role: "admin" }, { role: "user" }).text).toBe("Removed the admin role");
		expect(text("set-role", {}, { role: null }).text).toBe("Removed the admin role");
	});

	it("describes bans", () => {
		expect(text("ban-user", null, { banReason: "Spam", banExpires: "2026-12-01" })).toEqual({ text: "Banned", details: ["Reason: Spam", "Until 1 Dec 2026"] });
		expect(text("ban-user", null, { banReason: "No reason", banExpires: null })).toEqual({ text: "Banned", details: [] });
		expect(text("unban-user").text).toBe("Unbanned");
	});

	it("describes sessions and invites", () => {
		expect(text("revoke-user-sessions").text).toBe("Signed them out everywhere");
		expect(text("revoke-user-session").text).toBe("Signed them out of one device");
		expect(text("invite", null, { note: "Hi", dailyCredits: 50, emailed: true })).toEqual({ text: "Invited", details: ["Note: Hi", "Daily credits: 50", "Emailed the invite"] });
		expect(text("invite", null, {})).toEqual({ text: "Invited", details: [] });
		expect(text("send-invite").text).toBe("Emailed the invite again");
		expect(text("remove-invite").text).toBe("Cancelled the invite");
	});

	it("describes credits", () => {
		expect(text("set-daily-credits", { dailyCredits: null }, { dailyCredits: 250.4 }).details).toEqual(["Default → 250"]);
		expect(text("set-daily-credits", { dailyCredits: 10 }, {}).details).toEqual(["10 → Default"]);
		expect(text("grant-credits", null, { credits: 20 })).toEqual({ text: "Gave extra credits for today", details: ["+20"] });
		expect(text("approve-request", null, { credits: 5.5 })).toEqual({ text: "Approved a request for credits", details: ["+5.5"] });
		expect(text("decline-request").text).toBe("Declined a request for credits");
	});

	it("describes the settings", () => {
		expect(text("update-settings", { defaultDailyCredits: 100, creditsPerUsd: 1000 }, { defaultDailyCredits: 200, creditsPerUsd: 1000 })).toEqual({
			text: "Changed the credit settings",
			details: ["Default daily credits: 100 → 200"],
		});
		expect(text("set-pdf-reading", null, { pdfTextOnServer: true }).details).toEqual(["Ponder reads the text"]);
		expect(text("set-pdf-reading", null, { pdfTextOnServer: false }).details).toEqual(["OpenRouter reads each PDF"]);
		expect(text("set-compaction-model", { compactionModel: "a" }, { compactionModel: "b" }).details).toEqual(["a → b"]);
		expect(text("set-title-model", { titleModel: "a" }, { titleModel: "b" })).toEqual({ text: "Changed the title model", details: ["a → b"] });
		expect(text("set-suggestions-model", { suggestionsModel: "a" }, { suggestionsModel: "b" })).toEqual({ text: "Changed the suggestions model", details: ["a → b"] });
		expect(text("set-suggestions-chat-model", null, { suggestionsUseChatModel: true }).text).toBe("Suggestions now use the chat's model");
		expect(text("set-auto-cost-tier", { autoCostTier: "low" }, { autoCostTier: "high" }).details).toEqual(["Low → High"]);
		expect(text("set-auto-cost-tier", {}, { autoCostTier: "weird" }).details).toEqual(["— → weird"]);
		expect(text("set-schedules", null, { schedulesEnabled: true }).text).toBe("Turned Schedules on");
		expect(text("set-schedules", null, { schedulesEnabled: false }).text).toBe("Turned Schedules off");
		expect(text("set-max-schedules", { maxSchedulesPerUser: 10 }, { maxSchedulesPerUser: 20 }).details).toEqual(["10 → 20"]);
		expect(text("set-timezone", { timezone: "Asia/Kolkata" }, { timezone: "Europe/London" }).details).toEqual(["Asia/Kolkata → Europe/London"]);
		expect(text("set-org-daily-credits", { orgDailyCredits: null }, { orgDailyCredits: 5000 }).details).toEqual(["No limit → 5,000"]);
		expect(text("set-openrouter-key").text).toBe("Changed the OpenRouter key");
	});

	it("describes Schedules", () => {
		expect(text("schedule.created").text).toBe("Made a Schedule");
		expect(text("schedule.deleted").text).toBe("Deleted a Schedule");
		expect(text("schedule.paused", null, { by: "owner" })).toEqual({ text: "Paused a Schedule", details: [] });
		expect(text("schedule.paused", null, { by: "ponder", reason: "model" })).toEqual({ text: "Ponder paused their Schedule", details: ["Its model is no longer available"] });
		expect(text("schedule.paused", null, { by: "ponder", reason: "mystery" }).details).toEqual(["It could not run"]);
	});

	it("describes the logo", () => {
		expect(text("set-logo", null, { theme: "dark" }).text).toBe("Changed the logo for dark mode");
		expect(text("remove-logo", { theme: "light" }).text).toBe("Removed the logo for light mode");
	});

	it("describes Microsoft and email sign-in", () => {
		const before = { enabled: false, tenantId: "t1", clientId: "c1", allowedDomains: ["a.io"], signUps: "invited" };
		const after = {
			enabled: true,
			tenantId: "t2",
			clientId: "c1",
			allowedDomains: ["a.io", "b.io"],
			signUps: "everyone",
			secretChanged: true,
			unlinkedEveryone: true,
			emailOn: true,
		};
		expect(text("set-microsoft-sign-in", before, after)).toEqual({
			text: "Turned on sign-in with Microsoft",
			details: [
				"Directory (tenant) ID: t1 → t2",
				"New client secret",
				"Email domains: a.io → a.io, b.io",
				"New accounts: Invited people only → Everyone in the organisation",
				"Unlinked everyone's Microsoft account, for the new directory",
				"Sign-in by email is on again",
			],
		});
		expect(text("set-microsoft-sign-in", { enabled: true }, { enabled: false }).text).toBe("Turned off sign-in with Microsoft");
		expect(text("set-microsoft-sign-in", { enabled: true, allowedDomains: "x" }, { enabled: true, allowedDomains: "y" })).toEqual({
			text: "Changed sign-in with Microsoft",
			details: [],
		});
		expect(text("set-email-sign-in", null, { enabled: true }).text).toBe("Turned on sign-in by email");
		expect(text("set-email-sign-in", null, { enabled: false }).text).toBe("Turned off sign-in by email");
		expect(text("unlink-microsoft").text).toBe("Unlinked their Microsoft account");
	});

	it("describes changes to a built-in tool", () => {
		const tool = { name: "send_email", label: "Send email" };
		expect(text("set-tool", { ...tool, enabled: false }, { ...tool, enabled: true })).toEqual({ text: "Turned on the tool “Send email”", details: [] });
		expect(text("set-tool", { ...tool, enabled: true }, { ...tool, enabled: false })).toEqual({ text: "Turned off the tool “Send email”", details: [] });
		expect(
			text("set-tool", { ...tool, enabled: true, config: { scope: "self", signed: true } }, { ...tool, enabled: true, config: { scope: "team", signed: true, domains: ["a.io"] } }),
		).toEqual({ text: "Changed the settings of the tool “Send email”", details: ["scope: self → team", 'domains: — → ["a.io"]'] });
		expect(text("set-tool", { ...tool, enabled: true, config: { scope: "self" } }, { ...tool, enabled: false, config: { scope: "team" } })).toEqual({
			text: "Turned off the tool “Send email”",
			details: ["scope: self → team"],
		});
	});

	it("describes SMTP email settings", () => {
		expect(text("set-app-name", { appName: "Ponder Chat" }, { appName: "Foundation AI" })).toEqual({
			text: "Changed the app name",
			details: ["Ponder Chat → Foundation AI"],
		});
		expect(
			text(
				"set-email-smtp",
				{ provider: null, host: null, fromEmail: null, senderName: null },
				{ provider: "outlook", host: "smtp.office365.com", fromEmail: "bot@company.org", senderName: "Acme AI", passwordChanged: true },
			),
		).toEqual({
			text: "Set up Outlook to send email",
			details: ["Provider: — → Outlook", "Server: — → smtp.office365.com", "Email: — → bot@company.org", "Sender name: — → Acme AI", "New password"],
		});
		expect(
			text(
				"set-email-smtp",
				{ provider: "outlook", host: "smtp.office365.com", fromEmail: "a@company.org", senderName: "Acme AI" },
				{ provider: "gmail", host: "smtp.gmail.com", fromEmail: "b@gmail.com", senderName: "Acme AI" },
			),
		).toEqual({
			text: "Changed the Gmail email sender",
			details: ["Provider: Outlook → Gmail", "Server: smtp.office365.com → smtp.gmail.com", "Email: a@company.org → b@gmail.com"],
		});
		expect(text("remove-email-smtp", { provider: "outlook", fromEmail: "bot@company.org" })).toEqual({
			text: "Removed the SMTP email sender",
			details: ["Outlook", "bot@company.org"],
		});
	});

	it("describes skills", () => {
		expect(text("create-skill", null, { name: "write-memo" }).text).toBe("Created the skill “Write memo”");
		expect(text("enable-skill", null, { name: "x" }).text).toBe("Turned on the skill “X”");
		expect(text("disable-skill", null, {}).text).toBe("Turned off the skill “”");
		expect(text("delete-skill", { name: "y" }).text).toBe("Deleted the skill “Y”");
		expect(
			text(
				"update-skill",
				{ name: "a", description: "d", automatic: false, enabled: true },
				{ name: "b", description: "e", automatic: true, enabled: true, instructionsChanged: true },
			),
		).toEqual({ text: "Edited the skill “B”", details: ["Name: a → b", "New description", "Automatic: No → Yes", "New instructions"] });
	});

	it("describes workspaces", () => {
		expect(text("create-workspace", null, { name: "Handbook", instructionsLength: 1200 })).toEqual({
			text: "Made the workspace “Handbook”",
			details: ["Instructions: 1,200 characters"],
		});
		expect(text("create-workspace", null, {})).toEqual({ text: "Made a workspace", details: [] });
		expect(text("delete-workspace", { name: "Old" }).text).toBe("Deleted the workspace “Old”");
		expect(
			text(
				"update-workspace",
				{ name: "A", description: "x", icon: "a", instructionsLength: 10 },
				{ name: "B", description: "y", icon: "b", instructionsChanged: true, instructionsLength: 2000 },
			),
		).toEqual({ text: "Edited the workspace “B”", details: ["Name: A → B", "New description", "New icon", "New instructions, 10 → 2,000 characters"] });
		expect(text("update-workspace", {}, { instructionsChanged: true }).details).toEqual(["New instructions, 0 → 0 characters"]);
	});

	it("describes sharing a workspace", () => {
		expect(text("share-workspace", { orgAccess: "none" }, { orgAccess: "ask", name: "W" })).toEqual({
			text: "Opened the workspace “W” to everyone",
			details: ["General access: Only people added → Everyone (can ask)"],
		});
		expect(text("share-workspace", { orgAccess: "ask" }, { orgAccess: "none" }).text).toBe("Closed a workspace to everyone");
		expect(text("share-workspace", { members: [{ id: 1 }] }, { members: [{ id: 1 }, { id: 2 }] })).toEqual({
			text: "Changed who can use a workspace",
			details: ["Members: 1 → 2"],
		});
		expect(text("share-workspace", { members: [{ id: 1, access: "ask" }] }, { members: [{ id: 1, access: "edit" }] }).details).toEqual(["A member's role changed"]);
		expect(text("share-workspace", {}, {}).details).toEqual([]);
	});

	it("describes team grants on a workspace", () => {
		const before = { teams: [{ id: "t1", name: "HR", access: "ask" }, { id: "t2", name: "Ops", access: "ask" }, "junk", null, { id: 3 }] };
		const after = {
			teams: [
				{ id: "t1", name: "HR", access: "edit" },
				{ id: "t3", name: "Sales", access: "ask" },
			],
		};
		expect(text("share-workspace", before, after).details).toEqual(["Added the team Sales (can ask)", "Team HR: can ask → can edit", "Removed the team Ops"]);
		expect(text("share-workspace", { teams: "none" }, { teams: [{ id: "t", name: "T", access: "edit" }] }).details).toEqual(["Added the team T (can edit)"]);
	});

	it("describes workspace invites and invite joins", () => {
		expect(text("invite-to-workspace", null, { name: "Handbook", access: "edit" })).toEqual({
			text: "Invited them to the workspace “Handbook” (can edit)",
			details: [],
		});
		expect(text("cancel-workspace-invite", { name: "Handbook" })).toEqual({
			text: "Cancelled their invite to the workspace “Handbook”",
			details: [],
		});
		expect(text("add-workspace-member", null, { name: "Handbook", access: "ask", byInvite: true })).toEqual({
			text: "Joined the workspace “Handbook” (can ask), by invite",
			details: [],
		});
		expect(text("add-workspace-member", null, { access: "edit" })).toEqual({
			text: "Added them to a workspace (can edit)",
			details: [],
		});
	});

	it("describes teams", () => {
		expect(text("create-team", null, { name: "HR" }).text).toBe("Made the team “HR”, with them as team admin");
		expect(text("update-team", { name: "HR", description: "a" }, { name: "People", description: "b" })).toEqual({
			text: "Edited the team “People”",
			details: ["Name: HR → People", "New description"],
		});
		expect(text("add-team-member", null, { name: "HR", role: "admin", byInvite: true }).text).toBe("Joined “HR” as a team admin, by invite");
		expect(text("add-team-member", null, { name: "HR", role: "member" }).text).toBe("Added them to “HR” as a member");
		expect(text("set-team-role", null, { name: "HR", role: "admin" }).text).toBe("Made them a team admin of “HR”");
		expect(text("remove-team-member", { name: "HR" }).text).toBe("Removed them from “HR”");
		expect(text("invite-to-team", { role: "member" }, { name: "HR", role: "admin" })).toEqual({ text: "Invited them to “HR” as a team admin", details: ["In place of a member"] });
		expect(text("invite-to-team", {}, { name: "HR", role: "member" }).details).toEqual([]);
		expect(text("cancel-team-invite", { name: "HR" }).text).toBe("Cancelled their invite to “HR”");
		expect(text("archive-team", null, { name: "HR" }).text).toBe("Archived the team “HR”");
		expect(text("restore-team", null, { name: "HR" }).text).toBe("Restored the team “HR”");
		expect(text("delete-team", { name: "HR", members: 1, grants: 2, invites: 0 })).toEqual({
			text: "Deleted the team “HR”",
			details: ["1 member · 2 workspace grants · 0 invites"],
		});
		expect(text("delete-team", {}).details).toEqual(["0 members · 0 workspace grants · 0 invites"]);
	});
});
