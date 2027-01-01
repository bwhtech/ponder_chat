import { describe, expect, it } from "vitest";
import { DOCUMENT_TYPES } from "../../shared/document-types";
import { ARTIFACT_LOOK, FILE_LOOK, officeLook, panelStandIn, sourceLook } from "./look";

describe("web/side-panel/look", () => {
	it("defines icon, ink, and labels for artifacts and files plus stand-in state", () => {
		expect(Object.keys(ARTIFACT_LOOK)).toEqual(["document", "slides", "html"]);
		expect(ARTIFACT_LOOK.document.label).toBe("Document");
		expect(ARTIFACT_LOOK.slides.label).toBe("Slides");
		expect(ARTIFACT_LOOK.html.label).toBe("Web page");

		expect(Object.keys(FILE_LOOK)).toEqual(["pdf", "word", "excel", "image", "table", "text"]);
		expect(FILE_LOOK.pdf.ink).toContain("red");
		expect(FILE_LOOK.word.ink).toContain("blue");
		expect(FILE_LOOK.excel.icon).toContain("spreadsheet");
		expect(FILE_LOOK.table.icon).toContain("spreadsheet");

		expect(officeLook("Contract.docx")).toEqual(FILE_LOOK.word);
		expect(officeLook("Rates.XLSX")).toEqual(FILE_LOOK.excel);
		expect(officeLook("file", DOCUMENT_TYPES.docx)).toEqual(FILE_LOOK.word);
		expect(officeLook("file", DOCUMENT_TYPES.xlsx)).toEqual(FILE_LOOK.excel);
		expect(officeLook("Manual.pdf", DOCUMENT_TYPES.pdf)).toBeNull();
		expect(sourceLook("Manual.pdf")).toEqual(FILE_LOOK.pdf);
		expect(sourceLook("Contract.docx")).toEqual(FILE_LOOK.word);
		expect(sourceLook("Rates.xlsx")).toEqual(FILE_LOOK.excel);

		expect(panelStandIn.shown).toBe(false);
		panelStandIn.shown = true;
		expect(panelStandIn.shown).toBe(true);
		panelStandIn.shown = false;
	});
});
