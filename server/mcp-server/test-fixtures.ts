import type { Person } from "../admin/people.ts";
import * as Settings from "../settings/Settings.ts";
import type * as Skills from "../skills.ts";
import type { AdminToolEntry } from "../tools/ToolRegistry.ts";

export const TEST_SETTINGS: Settings.AppSettings = {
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

export const SETTINGS_SNAPSHOT = {
	...TEST_SETTINGS,
	admins: [{ id: "admin-1", name: "Boss", email: "boss@acme.test" }],
	openRouterKey: { source: "settings" as const, hint: "sk-...1234", unreadable: false, updatedAt: null, updatedBy: null },
	models: [{ id: "openai/gpt-5-mini", name: "GPT-5 Mini" }],
};

export const TEST_SKILL: Skills.SkillDetail = {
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

export const TEST_CHAT_TOOL: AdminToolEntry = {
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

const basePerson = (overrides: Partial<Person>): Person => ({
	id: "u2",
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
	...overrides,
});

export const TEST_PEOPLE: Person[] = [
	basePerson({}),
	basePerson({
		id: "pending@acme.test",
		name: "pending",
		email: "pending@acme.test",
		status: "invited",
		note: "Finance",
		invitedAt: "2026-11-15T00:00:00.000Z",
		invitedBy: "Boss",
		joinedAt: null,
		dailyCredits: 250,
		today: { used: 0, limit: 250, extra: 0 },
		week: 0,
	}),
];
