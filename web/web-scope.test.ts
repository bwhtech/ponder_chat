import { describe, expect, it } from "vitest";
import { SOURCES_ICON, scopeLabel, scopeRows } from "./web-scope";

describe("scopeLabel", () => {
	it("names deep research first, whatever else is on", () => {
		expect(scopeLabel({ web: true, research: true })).toEqual({ label: "Deep research", icon: "lucide-telescope" });
		expect(scopeLabel({ web: false, research: true, inWorkspace: true })).toEqual({ label: "Deep research", icon: "lucide-telescope" });
	});

	it("names the web, with Sources in a workspace", () => {
		expect(scopeLabel({ web: true, research: false })).toEqual({ label: "Web", icon: "lucide-globe" });
		expect(scopeLabel({ web: true, research: false, inWorkspace: true })).toEqual({ label: "Sources + web", icon: "lucide-globe" });
	});

	it("names no web, or Sources only in a workspace", () => {
		expect(scopeLabel({ web: false, research: false })).toEqual({ label: "No web", icon: "lucide-globe-lock" });
		expect(scopeLabel({ web: false, research: false, inWorkspace: true })).toEqual({ label: "Sources only", icon: SOURCES_ICON });
	});
});

describe("scopeRows", () => {
	it("gives the chat's rows outside a workspace", () => {
		const rows = scopeRows(false);
		expect(rows.off).toEqual({ label: "No web", description: "What the model already knows", icon: "lucide-globe-lock" });
		expect(rows.web.label).toBe("Web");
		expect(rows.research.description).toBe("A deep web search · this message only · more credits");
	});

	it("gives the Sources rows in a workspace", () => {
		const rows = scopeRows(true);
		expect(rows.off).toEqual({ label: "Sources only", description: "Only what the workspace's files say", icon: SOURCES_ICON });
		expect(rows.web.label).toBe("Sources + web");
		expect(rows.research.description).toContain("Sources and a deep web search");
	});
});
