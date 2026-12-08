import type { UIMessage } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fromBootMock = vi.fn<(...args: unknown[]) => unknown>();
const skillsGetMock = vi.fn<(...args: unknown[]) => unknown>();

vi.mock("../boot", () => ({
	fromBoot: (...args: unknown[]) => fromBootMock(...args),
}));

vi.mock("../api", () => ({
	client: {
		api: {
			skills: { $get: (...args: unknown[]) => skillsGetMock(...args) },
		},
	},
}));

import {
	chosenSkills,
	loadSkills,
	SKILL_PART,
	skillDescription,
	skillPart,
	skills,
	skillTitle,
	withSkillsHint,
} from "./skills";

beforeEach(() => {
	skills.value = [];
	fromBootMock.mockReset();
	skillsGetMock.mockReset();
});

describe("web/skills/skills", () => {
	it("loads skills from boot data first, else fetches from API and ignores failures", async () => {
		fromBootMock.mockReturnValueOnce([{ name: "boot-skill", description: "Booted" }]);
		await loadSkills();
		expect(skills.value).toEqual([{ name: "boot-skill", description: "Booted" }]);
		expect(skillsGetMock).not.toHaveBeenCalled();

		fromBootMock.mockReturnValueOnce(undefined);
		skillsGetMock.mockResolvedValueOnce({
			ok: true,
			json: () => Promise.resolve({ skills: [{ name: "api-skill", description: "From API" }] }),
		});
		await loadSkills();
		expect(skills.value).toEqual([{ name: "api-skill", description: "From API" }]);

		// Non-ok response and network rejection preserve existing skills
		fromBootMock.mockReturnValueOnce(undefined);
		skillsGetMock.mockResolvedValueOnce({ ok: false });
		await loadSkills();
		expect(skills.value).toEqual([{ name: "api-skill", description: "From API" }]);

		fromBootMock.mockReturnValueOnce(undefined);
		skillsGetMock.mockRejectedValueOnce(new Error("offline"));
		await loadSkills();
		expect(skills.value).toEqual([{ name: "api-skill", description: "From API" }]);
	});

	it("formats placeholders, descriptions, skill parts, chosen skills, and re-exports skillTitle", () => {
		expect(withSkillsHint("Ask anything")).toBe("Ask anything");
		expect(skillDescription("sql")).toBeUndefined();
		expect(skillTitle("sql-query")).toBe("Sql query");

		skills.value = [{ name: "sql", description: "Write SQL" }];
		expect(withSkillsHint("Ask anything")).toBe("Ask anything. Type $ for skills");
		expect(skillDescription("sql")).toBe("Write SQL");
		expect(skillPart("sql")).toEqual({ type: SKILL_PART, data: { name: "sql" } });

		expect(chosenSkills(undefined)).toEqual([]);
		const assistant = {
			id: "a1",
			role: "assistant",
			parts: [skillPart("sql")],
		} as unknown as UIMessage;
		expect(chosenSkills(assistant)).toEqual([]);

		const user = {
			id: "u1",
			role: "user",
			parts: [
				{ type: "text", text: "Hi" },
				skillPart("sql"),
				{ type: SKILL_PART, data: { name: "" } },
				{ type: SKILL_PART, data: {} },
			],
		} as unknown as UIMessage;
		expect(chosenSkills(user)).toEqual(["sql"]);
	});
});
