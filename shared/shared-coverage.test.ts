/**
 * The plain functions that the server and the page share (shared/): names, the web choice,
 * Schedules' words, skill files, the cards' library and the calls a new message closes.
 */
import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";
import { AUTO_MODEL_ID, isAuto } from "./auto-model.ts";
import { ARTIFACT_CDNS } from "./cdns.ts";
import { CONNECTOR_CALL, CONNECTOR_SEARCH, CONNECTOR_SKILL } from "./connectors.ts";
import { displayName, nameFromEmail } from "./display-name.ts";
import { COMPONENT_NAMES, genuiLibrary, genuiPrompt, GENUI_PROMPT_OPTIONS, SHOW_UI } from "./genui.ts";
import { closeOpenCalls } from "./open-calls.ts";
import { cadenceText, clockText, describeRule, isTimeZone, ordinal, scheduleState, zonedRunText, zoneName, type ScheduleView } from "./schedules.ts";
import { buildSkillFile, checkDetails, checkSkill, MAX_BODY, MAX_DESCRIPTION, parseSkillFile, skillTitle, toSkillName } from "./skill-file.ts";
import { teamRoleName } from "./team-role.ts";
import { THREAD_CHANGED } from "./replies.ts";
import { nameFromFirstMessage } from "./thread-name.ts";
import { keptMode, latestWebChoice, RESEARCH_MODEL, webChoiceOf, webModeFor } from "./web-mode.ts";
import { OFFER_WEB_SEARCH, WEB_FETCH, WEB_SEARCH } from "./web-tools.ts";
import { MAX_INSTRUCTIONS } from "./workspaces.ts";

describe("names", () => {
	it("uses the person's name, or makes one from their email", () => {
		expect(displayName("  Asha Rao ", "x@y.z")).toBe("Asha Rao");
		expect(displayName(null, "asha.rao+work@example.com")).toBe("Asha Rao Work");
		expect(displayName("   ", "j_doe@example.com")).toBe("J Doe");
		expect(nameFromEmail("...@example.com")).toBe("...");
		expect(nameFromEmail("")).toBe("");
	});

	it("names a chat from the first line of its first message", () => {
		expect(nameFromFirstMessage(undefined)).toBe("New chat");
		expect(nameFromFirstMessage("   \nsecond line")).toBe("New chat");
		expect(nameFromFirstMessage("Plan a trip\nwith details")).toBe("Plan a trip");
		const words = "Plan a long trip to Lisbon and Porto with stops in Sintra and the Douro valley";
		expect(nameFromFirstMessage(words)).toBe("Plan a long trip to Lisbon and Porto with stops in Sintra…");
		expect(nameFromFirstMessage("x".repeat(80))).toBe(`${"x".repeat(60)}…`);
	});

	it("names a team role and the Auto model", () => {
		expect(teamRoleName("admin")).toBe("a team admin");
		expect(teamRoleName("member")).toBe("a member");
		expect(isAuto(AUTO_MODEL_ID)).toBe(true);
		expect(isAuto("openai/gpt")).toBe(false);
	});
});

describe("shared names and limits", () => {
	it("are the ones both sides use", () => {
		expect(ARTIFACT_CDNS.every((cdn) => cdn.startsWith("https://"))).toBe(true);
		expect([CONNECTOR_SEARCH, CONNECTOR_CALL, CONNECTOR_SKILL]).toEqual(["connector_search", "connector_call", "connector_skill"]);
		expect([WEB_SEARCH, WEB_FETCH, OFFER_WEB_SEARCH]).toEqual(["web_search", "web_fetch", "offer_web_search"]);
		expect(THREAD_CHANGED).toBe("data-thread-changed");
		expect(MAX_INSTRUCTIONS).toBe(20_000);
	});
});

describe("the web choice", () => {
	it("reads a message's choice, and what it keeps after deep research", () => {
		expect(webChoiceOf(undefined)).toBeUndefined();
		expect(webChoiceOf("search")).toBeUndefined();
		expect(webChoiceOf({})).toBeUndefined();
		expect(webChoiceOf({ web: "everything" })).toBeUndefined();
		expect(webChoiceOf({ web: "off" })).toEqual({ web: "off" });
		expect(webChoiceOf({ web: "research", keep: "search" })).toEqual({ web: "research", keep: "search" });
		expect(webChoiceOf({ web: "research", keep: "research" })).toEqual({ web: "research" });
	});

	it("takes the person's latest message, and searches when it says nothing", () => {
		const messages = [
			{ role: "user", metadata: { web: "off" } },
			{ role: "assistant", metadata: { web: "research" } },
		];
		expect(latestWebChoice(messages)).toEqual({ web: "off" });
		expect(webModeFor(messages)).toBe("off");
		expect(latestWebChoice([{ role: "assistant" }])).toBeUndefined();
		expect(webModeFor([{ role: "user" }])).toBe("search");
		expect(keptMode({ web: "research" }, "off")).toBe("off");
		expect(keptMode({ web: "research", keep: "search" }, "off")).toBe("search");
		expect(keptMode({ web: "search" }, "off")).toBe("search");
		expect(RESEARCH_MODEL.id).toMatch(/deep-research/);
	});
});

describe("closeOpenCalls", () => {
	const reply = (parts: unknown[]): UIMessage => ({ id: "a1", role: "assistant", parts: parts as UIMessage["parts"] });

	it("denies unanswered approvals, and errors unanswered questions and cut-off calls, leaving the rest", () => {
		const user: UIMessage = { id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] };
		const messages = [
			user,
			reply([
				{ type: "text", text: "Let me check." },
				{ type: "tool-web_fetch", toolCallId: "c1", state: "approval-requested", input: {}, approval: { id: "ap1" } },
				{ type: "tool-run_python", toolCallId: "c2", state: "input-streaming", input: {} },
				{ type: "tool-run_python", toolCallId: "c3", state: "input-available", input: {} },
				{ type: "tool-web_search", toolCallId: "c4", state: "output-available", input: {}, output: [] },
				{ type: "tool-ask_user", toolCallId: "c5", state: "input-available", input: {} },
			]),
		];
		const closed = closeOpenCalls(messages);
		expect(closed?.[0]).toBe(user);
		const parts = closed?.[1]?.parts ?? [];
		expect(parts[1]).toMatchObject({ state: "output-denied", approval: { id: "ap1", approved: false, reason: "The person sent a new message instead of answering." } });
		expect(parts[2]).toMatchObject({ state: "output-error" });
		expect(JSON.stringify(parts[2])).toMatch(/"errorText":"Stopped before it finished/);
		expect(parts[3]).toMatchObject({ state: "output-error" });
		expect(parts[5]).toMatchObject({ state: "output-error", errorText: "The person sent a new message instead of answering." });
		expect(parts[4]).toEqual(messages[1]?.parts[4]);
	});

	it("goes by what the caller says a tool waits for", () => {
		const calls = [
			{ type: "tool-quiz", toolCallId: "c1", state: "input-available", input: {} },
			{ type: "tool-watch", toolCallId: "c2", state: "approval-requested", input: {}, approval: { id: "ap1" } },
		];
		const closed = closeOpenCalls([reply(calls)], (type) => (type === "tool-quiz" ? "question" : "ignore"));
		expect(closed?.[0]?.parts).toEqual([{ ...calls[0], state: "output-error", errorText: "The person sent a new message instead of answering." }, calls[1]]);
	});

	it("changes nothing when the last message is the person's, or has no open call", () => {
		expect(closeOpenCalls([])).toBeNull();
		expect(closeOpenCalls([{ id: "u1", role: "user", parts: [] }])).toBeNull();
		expect(closeOpenCalls([reply([{ type: "text", text: "done" }])])).toBeNull();
	});
});

describe("Schedules", () => {
	const view = (fields: Partial<ScheduleView>) => ({
		enabled: true,
		rule: { freq: "daily" as const, hour: 9, minute: 0 },
		timezone: "Asia/Kolkata",
		lastRunAt: null,
		lastRunStatus: null,
		...fields,
	});

	it("says a schedule's state", () => {
		expect(scheduleState(view({ lastRunStatus: "needs_approval" }))).toBe("needs-approval");
		expect(scheduleState(view({}))).toBe("active");
		expect(scheduleState(view({ enabled: false, rule: { freq: "once", runAt: "2026-12-08T19:00" }, lastRunAt: "2026-12-08T13:30:00Z" }))).toBe("done");
		expect(scheduleState(view({ enabled: false, rule: { freq: "once", runAt: "2026-12-08T19:00" } }))).toBe("paused");
		expect(scheduleState(view({ enabled: false }))).toBe("paused");
		expect(scheduleState(view({ enabled: false, rule: { freq: "daily", hour: 10, minute: 0, until: "2026-12-18" }, lastRunAt: "2026-12-18T04:30:00Z" }))).toBe("done");
		expect(scheduleState(view({ enabled: false, rule: { freq: "daily", hour: 10, minute: 0, until: "2026-12-18" }, lastRunAt: "2026-12-12T04:30:00Z" }))).toBe("paused");
	});

	it("knows IANA zones, and refuses offsets and abbreviations", () => {
		for (const zone of ["UTC", "Asia/Kolkata", "America/New_York", "Asia/Calcutta"]) expect(isTimeZone(zone), zone).toBe(true);
		for (const zone of ["+05:00", "EST", "Not/AZone", "Mars/Olympus_Mons", ""]) expect(isTimeZone(zone), zone).toBe(false);
	});

	it("writes times, days and rules as people read them", () => {
		expect([clockText(0, 5), clockText(12, 0), clockText(19, 30), clockText(11, 59)]).toEqual(["12:05 AM", "12:00 PM", "7:30 PM", "11:59 AM"]);
		expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 31, 111].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "31st", "111th"]);
		expect(describeRule({ freq: "once", runAt: "2026-12-08T19:00" })).toBe("Once, on 8 Dec 2026 at 7:00 PM");
		expect(describeRule({ freq: "once", runAt: "next Tuesday" })).toBe("Once, on next Tuesday");
		expect(describeRule({ freq: "hourly", minute: 0 })).toBe("Every hour, on the hour");
		expect(describeRule({ freq: "hourly", minute: 15 })).toBe("Every hour at 15 past");
		expect(describeRule({ freq: "daily", hour: 7, minute: 0 })).toBe("Every day at 7:00 AM");
		expect(describeRule({ freq: "weekly", byweekday: [0, 1, 2, 3, 4, 5, 6], hour: 9, minute: 0 })).toBe("Every day at 9:00 AM");
		expect(describeRule({ freq: "weekly", byweekday: [5, 4, 3, 2, 1, 1], hour: 9, minute: 0 })).toBe("Every weekday at 9:00 AM");
		expect(describeRule({ freq: "weekly", byweekday: [6, 0], hour: 9, minute: 0 })).toBe("Every Saturday and Sunday at 9:00 AM");
		expect(describeRule({ freq: "weekly", byweekday: [1], hour: 9, minute: 0 })).toBe("Every Monday at 9:00 AM");
		expect(describeRule({ freq: "weekly", byweekday: [0, 1, 3], hour: 9, minute: 0 })).toBe("Every Monday, Wednesday and Sunday at 9:00 AM");
		expect(describeRule({ freq: "weekly", byweekday: [], hour: 9, minute: 0 })).toBe("Every  at 9:00 AM");
		expect(describeRule({ freq: "weekly", byweekday: [9], hour: 9, minute: 0 })).toBe("Every ? at 9:00 AM");
		expect(describeRule({ freq: "monthly", bymonthday: 1, hour: 18, minute: 0 })).toBe("Every month on the 1st at 6:00 PM");
		expect(describeRule({ freq: "monthly", bymonthday: 31, hour: 18, minute: 0 })).toBe("Every month on the 31st (or the month's last day) at 6:00 PM");
	});

	it("writes an instant in the schedule's zone, and the cadence with the zone", () => {
		expect(zonedRunText("2026-12-07T13:30:00Z", "Asia/Kolkata")).toBe("Mon 7 Dec, 7:00 PM");
		expect(zonedRunText("2026-12-08T05:00:00Z", "America/New_York")).toBe("Tue 8 Dec, 12:00 AM");
		expect(zoneName("America/New_York")).toBe("America/New York");
		expect(cadenceText({ freq: "daily", hour: 9, minute: 0 }, "Asia/Kolkata")).toBe("Every day at 9:00 AM · Asia/Kolkata");
	});
});

describe("skill files", () => {
	const skill = { name: "meeting-notes", description: "Turn a transcript into decisions.", automatic: true, body: "# Meeting notes\n\nWrite them." };

	it("checks a skill's name, description and instructions", () => {
		expect(checkDetails(skill)).toEqual([]);
		expect(checkDetails({ name: "", description: "" })).toEqual(["Add a name.", "Add a description. Ponder reads it to decide when the skill applies."]);
		expect(checkDetails({ name: "Meeting Notes", description: "d" })[0]).toMatch(/^The name can have only lowercase/);
		expect(checkDetails({ name: `a${"-b".repeat(40)}`, description: "d" })[0]).toMatch(/at most 64 characters/);
		expect(checkDetails({ name: "ok", description: "d".repeat(MAX_DESCRIPTION + 1) })).toEqual([`Make the description ${MAX_DESCRIPTION} characters or fewer.`]);
		expect(checkSkill({ ...skill, body: "  " }, true)).toEqual(["Write the instructions before you turn the skill on."]);
		expect(checkSkill({ ...skill, body: "  " }, false)).toEqual([]);
		expect(checkSkill({ ...skill, body: "b".repeat(MAX_BODY + 1) }, false)).toEqual(["Make the instructions 20,000 characters or fewer."]);
	});

	it("writes a SKILL.md and reads it back the same", () => {
		const file = buildSkillFile(skill);
		expect(file).toBe("---\nname: meeting-notes\ndescription: Turn a transcript into decisions.\n---\n\n# Meeting notes\n\nWrite them.\n");
		expect(parseSkillFile(file)).toEqual(skill);
		const manual = { ...skill, automatic: false, description: 'Use "quotes": and \\ slashes' };
		const written = buildSkillFile(manual);
		expect(written).toContain('description: "Use \\"quotes\\": and \\\\ slashes"');
		expect(written).toContain("disable-model-invocation: true");
		expect(parseSkillFile(written)).toEqual(manual);
		for (const description of ["- a list", "true", "12.5", "ends with:", "has # hash", ""]) {
			expect(parseSkillFile(buildSkillFile({ ...skill, description }))?.description, description).toBe(description);
		}
	});

	it("reads quoted values, folded and literal blocks, and CRLF files", () => {
		const folded =
			"---\r\nname: notes\r\ndescription: >\r\n  Long description\r\n\r\n  over lines\r\nother: |\r\n  keep\r\n  lines\r\nquoted: 'it''s'\r\nnot a key line\r\n---\r\nBody";
		expect(parseSkillFile(folded)).toEqual({ name: "notes", description: "Long description over lines", automatic: true, body: "Body" });
		expect(parseSkillFile('---\ndescription: "a \\"b\\""\n---')).toEqual({ name: "", description: 'a "b"', automatic: true, body: "" });
		expect(parseSkillFile("no frontmatter")).toBeNull();
	});

	it("makes a typed name a skill name, and a skill name a title", () => {
		expect(toSkillName("Meeting  Notes_v2!")).toBe("meeting-notes-v2");
		expect(toSkillName("a -- b")).toBe("a-b");
		expect(skillTitle("meeting-notes")).toBe("Meeting notes");
		expect(skillTitle("")).toBe("");
	});
});

const isRenderer = (value: unknown): value is { render: () => unknown } => typeof value === "object" && value !== null && "render" in value && typeof value.render === "function";

describe("cards (genui)", () => {
	it("defines every component, and a prompt that names the tool and the components", () => {
		const library = genuiLibrary();
		const prompt = genuiPrompt(library);
		expect(prompt).toContain(SHOW_UI);
		for (const name of COMPONENT_NAMES) expect(prompt).toContain(name);
		expect(GENUI_PROMPT_OPTIONS.toolCalls).toBe(false);
		expect(genuiPrompt()).toBe(prompt);
	});

	it("uses the page's renderers when it gives them, and a placeholder that draws nothing for the rest", () => {
		const Text = { name: "PageText" };
		const library = genuiLibrary({ Text });
		expect(library.root).toBe("Stack");
		expect(Object.keys(library.components).sort()).toEqual([...COMPONENT_NAMES].sort());
		expect(library.components.Text?.component).toBe(Text);
		const placeholder: unknown = library.components.Stack?.component;
		expect(isRenderer(placeholder) ? placeholder.render() : "no render").toBeNull();
	});
});
