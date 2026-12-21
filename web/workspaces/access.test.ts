import { describe, expect, it } from "vitest";
import { accessIcon, canEdit, canShare, isShared, people, sharedWith } from "./access";

describe("web/workspaces/access", () => {
	it("checks edit and share permissions", () => {
		expect(canEdit({ access: "owner" })).toBe(true);
		expect(canEdit({ access: "edit" })).toBe(true);
		expect(canEdit({ access: "ask" })).toBe(false);
		expect(canShare({ access: "owner" })).toBe(true);
		expect(canShare({ access: "edit" })).toBe(true);
		expect(canShare({ access: "ask" })).toBe(false);
	});

	it("reports isShared and accessIcon for org, member/team, and private workspaces", () => {
		expect(isShared({ orgAccess: "ask", memberCount: 0, teamCount: 0 })).toBe(true);
		expect(isShared({ orgAccess: "none", memberCount: 1, teamCount: 0 })).toBe(true);
		expect(isShared({ orgAccess: "none", memberCount: 0, teamCount: 2 })).toBe(true);
		expect(isShared({ orgAccess: "none", memberCount: 0, teamCount: 0 })).toBe(false);

		expect(accessIcon({ orgAccess: "ask", memberCount: 0, teamCount: 0 })).toBe("lucide-building-2");
		expect(accessIcon({ orgAccess: "none", memberCount: 1, teamCount: 0 })).toBe("lucide-users");
		expect(accessIcon({ orgAccess: "none", memberCount: 0, teamCount: 1 })).toBe("lucide-users");
		expect(accessIcon({ orgAccess: "none", memberCount: 0, teamCount: 0 })).toBe("lucide-folder");
	});

	it("formats sharedWith summaries and people plurals", () => {
		expect(people(1)).toBe("1 person");
		expect(people(3)).toBe("3 people");

		expect(sharedWith({ access: "owner", orgAccess: "ask", memberCount: 2, teamCount: 1 })).toBe("Everyone");
		expect(sharedWith({ access: "ask", orgAccess: "none", memberCount: 2, teamCount: 0 })).toBe("Shared with you");
		expect(sharedWith({ access: "owner", orgAccess: "none", memberCount: 0, teamCount: 0 })).toBe("Only you");
		expect(sharedWith({ access: "owner", orgAccess: "none", memberCount: 1, teamCount: 0 })).toBe("You and 1 person");
		expect(sharedWith({ access: "owner", orgAccess: "none", memberCount: 0, teamCount: 2 })).toBe("You and 2 teams");
		expect(sharedWith({ access: "owner", orgAccess: "none", memberCount: 2, teamCount: 1 })).toBe("You, 2 people and 1 team");
	});
});
