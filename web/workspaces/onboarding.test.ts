import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_APP_NAME, setAppName } from "../brand";
import { accessIcon, isShared, sharedWith } from "./access";
import { setupStep, type SetupStepKey } from "./onboarding";

afterEach(() => {
	setAppName(DEFAULT_APP_NAME);
});

describe("workspace empty-section setup steps", () => {
	it("returns title, action, and description for each active section", () => {
		const keys: SetupStepKey[] = ["instructions", "documents", "connectors", "dashboards"];
		expect(keys.map((key) => setupStep(key)).map((step) => [step.key, step.title, step.action])).toEqual([
			["instructions", "Instructions", "Add instructions"],
			["documents", "Sources", "Upload files"],
			["connectors", "Connectors", "Add connector"],
			["dashboards", "Dashboards", "Add dashboard"],
		]);
	});

	it("uses the configured white-label app name in setup card descriptions", () => {
		setAppName("BWH AI");
		const keys: SetupStepKey[] = ["instructions", "documents", "connectors", "dashboards"];
		expect(keys.map((key) => [key, setupStep(key).description])).toEqual([
			["instructions", "Tell BWH AI how to answer here."],
			["documents", "Add files for BWH AI to answer from."],
			["connectors", "Give BWH AI access to your tools."],
			["dashboards", "Open a live Frappe page beside your chat."],
		]);
	});
});

describe("who can use a workspace, in a word and an icon", () => {
	const summary = (orgAccess: "none" | "ask", access: string, memberCount: number, teamCount = 0) => ({ orgAccess, access, memberCount, teamCount });

	it("is open to everyone, shared, or the owner's alone", () => {
		expect(accessIcon(summary("ask", "ask", 0))).toBe("lucide-building-2");
		expect(accessIcon(summary("ask", "owner", 3))).toBe("lucide-building-2");
		expect(accessIcon(summary("none", "owner", 2))).toBe("lucide-users");
		expect(accessIcon(summary("none", "owner", 0))).toBe("lucide-folder");
		expect(sharedWith(summary("ask", "edit", 2))).toBe("Everyone");
		expect(sharedWith(summary("none", "ask", 2))).toBe("Shared with you");
		expect(sharedWith(summary("none", "owner", 1))).toBe("You and 1 person");
		expect(sharedWith(summary("none", "owner", 0))).toBe("Only you");
		expect([isShared(summary("ask", "owner", 0)), isShared(summary("none", "owner", 1)), isShared(summary("none", "owner", 0))]).toEqual([true, true, false]);
	});

	it("counts the teams added as sharing it", () => {
		expect(accessIcon(summary("none", "owner", 0, 1))).toBe("lucide-users");
		expect(sharedWith(summary("none", "owner", 0, 1))).toBe("You and 1 team");
		expect(sharedWith(summary("none", "owner", 2, 3))).toBe("You, 2 people and 3 teams");
		expect(isShared(summary("none", "owner", 0, 2))).toBe(true);
	});
});
