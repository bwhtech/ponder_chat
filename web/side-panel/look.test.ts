import { describe, expect, it } from "vitest";
import { ARTIFACT_LOOK, FILE_LOOK, panelStandIn } from "./look";

describe("web/side-panel/look", () => {
	it("defines icon, ink, and labels for artifacts and files plus stand-in state", () => {
		expect(Object.keys(ARTIFACT_LOOK)).toEqual(["document", "slides", "html"]);
		expect(ARTIFACT_LOOK.document.label).toBe("Document");
		expect(ARTIFACT_LOOK.slides.label).toBe("Slides");
		expect(ARTIFACT_LOOK.html.label).toBe("Web page");

		expect(Object.keys(FILE_LOOK)).toEqual(["pdf", "image", "table", "text"]);
		expect(FILE_LOOK.pdf.ink).toContain("red");
		expect(FILE_LOOK.table.icon).toContain("spreadsheet");

		expect(panelStandIn.shown).toBe(false);
		panelStandIn.shown = true;
		expect(panelStandIn.shown).toBe(true);
		panelStandIn.shown = false;
	});
});
