// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { ref } from "vue";
import { DOCUMENT_TYPES } from "../../shared/document-types";
import type { WorkspaceDocument } from "../workspaces/documents";
import { ARTIFACT_LOOK, panelHeader } from "./header";
import type { Artifact, PanelItem } from "./panel";

function makeArtifactItem(artifact: Artifact): PanelItem {
	return { type: "artifact", key: artifact.id, artifact: ref(artifact) };
}

describe("web/side-panel/header", () => {
	it("returns empty header for null item and re-exports ARTIFACT_LOOK", () => {
		expect(ARTIFACT_LOOK.slides.label).toBe("Slides");
		expect(panelHeader(null, null)).toEqual({
			title: "",
			label: "",
			icon: "",
			ink: "",
			meta: "",
			copyLabel: "",
			download: null,
			inset: false,
		});
	});

	it("builds headers for writing and finished document, slides, and html artifacts", () => {
		const writingDoc = panelHeader(makeArtifactItem({ id: "a1", kind: "document", title: "", content: "Hello world", writing: true }), null);
		expect(writingDoc).toMatchObject({
			title: "Untitled",
			label: "Untitled",
			meta: "Writing…",
			copyLabel: "Copy Markdown",
			download: null,
			inset: false,
		});

		const doneDoc = panelHeader(makeArtifactItem({ id: "a2", kind: "document", title: 'Q1/Report:*?"<>|', content: "Hello", writing: false }), null);
		expect(doneDoc.meta).toBe("1 word");
		expect(doneDoc.download?.name).toBe("Q1 Report.md");
		expect(doneDoc.download?.url).toContain("data:text/markdown;charset=utf-8,");

		const doneSlides = panelHeader(
			makeArtifactItem({
				id: "a3",
				kind: "slides",
				title: "///",
				content: "<section><h1>A</h1></section><section><h1>B</h1></section>",
				writing: false,
			}),
			null,
		);
		expect(doneSlides.meta).toBe("2 slides");
		expect(doneSlides.copyLabel).toBe("Copy HTML");
		expect(doneSlides.inset).toBe(true);
		expect(doneSlides.download?.name).toBe("artifact.html");
		expect(doneSlides.download?.url).toContain("data:text/html;charset=utf-8,");

		const doneHtml = panelHeader(makeArtifactItem({ id: "a4", kind: "html", title: "Dashboard", content: "<div>Hi</div>", writing: false }), null);
		expect(doneHtml.meta).toBe("");
		expect(doneHtml.copyLabel).toBe("Copy HTML");
		expect(doneHtml.inset).toBe(false);
		expect(doneHtml.download?.name).toBe("Dashboard.html");
	});

	it("builds headers for file, details, and cited page panel items", () => {
		const tableFile = panelHeader({ type: "file", key: "f1", file: { url: "/f.csv", name: "sales.csv", mediaType: "text/csv" } }, 42);
		expect(tableFile).toMatchObject({
			title: "sales.csv",
			label: "sales.csv",
			meta: "42 rows",
			download: { url: "/f.csv", name: "sales.csv" },
			inset: false,
		});

		const pdfFile = panelHeader({ type: "file", key: "f2", file: { url: "/f.pdf", name: "doc.pdf", mediaType: "application/pdf" } }, null);
		expect(pdfFile.meta).toBe("");
		expect(pdfFile.inset).toBe(true);

		const unknownFile = panelHeader({ type: "file", key: "f3", file: { url: "/f.bin", name: "blob.bin", mediaType: "application/octet-stream" } }, 10);
		expect(unknownFile.icon).toBe("lucide-image");

		const doc: WorkspaceDocument = {
			id: "d1",
			name: "notes.md",
			mediaType: "text/markdown",
			size: 100,
			status: "ready",
			error: null,
			pages: null,
			progress: null,
			createdAt: "2026-12-01T00:00:00Z",
		};
		const details = panelHeader(
			{
				type: "details",
				key: "det1",
				details: { workspaceId: "w1", document: doc, current: () => doc, onChanged: () => undefined },
			},
			null,
		);
		expect(details).toMatchObject({
			title: "notes.md",
			label: "Details of “notes.md”",
			meta: "Details",
			download: null,
			inset: false,
		});

		const unknownDetails = panelHeader(
			{
				type: "details",
				key: "det2",
				details: {
					workspaceId: "w1",
					document: { ...doc, name: "file.xyz", mediaType: "application/octet-stream" },
					current: () => doc,
					onChanged: () => undefined,
				},
			},
			null,
		);
		expect(unknownDetails.icon).toBe("lucide-file-text");

		const page = panelHeader(
			{
				type: "page",
				key: "p1",
				page: { workspaceId: "w1", sourceId: "s1", sourceName: "Handbook.pdf", page: 7, quotes: ["q1"] },
			},
			null,
		);
		expect(page).toMatchObject({
			title: "Handbook.pdf",
			label: "Page 7 of “Handbook.pdf”",
			icon: "lucide-file-text",
			ink: "text-ink-red-6",
			meta: "Page 7",
			download: null,
			inset: true,
		});

		const wordPage = panelHeader(
			{
				type: "page",
				key: "p2",
				page: { workspaceId: "w1", sourceId: "s2", sourceName: "Agreement.docx", page: 2, quotes: [] },
			},
			null,
		);
		expect(wordPage).toMatchObject({ icon: "lucide-file-text", ink: "text-ink-blue-6", meta: "Page 2", inset: true });

		const excelPage = panelHeader(
			{
				type: "page",
				key: "p3",
				page: { workspaceId: "w1", sourceId: "s3", sourceName: "Rates.xlsx", page: 1, quotes: [] },
			},
			null,
		);
		expect(excelPage).toMatchObject({ icon: "lucide-file-spreadsheet", ink: "text-ink-green-6", meta: "Page 1", inset: true });

		const excelDetails = panelHeader(
			{
				type: "details",
				key: "det3",
				details: {
					workspaceId: "w1",
					document: { ...doc, name: "Rates.xlsx", mediaType: DOCUMENT_TYPES.xlsx },
					current: () => doc,
					onChanged: () => undefined,
				},
			},
			null,
		);
		expect(excelDetails).toMatchObject({ icon: "lucide-file-spreadsheet", ink: "text-ink-green-6", meta: "Details" });

		const wordDoc = panelHeader(
			{
				type: "document",
				key: "document:w1:d1",
				document: {
					workspaceId: "w1",
					documentId: "d1",
					name: "Agreement.docx",
					mediaType: DOCUMENT_TYPES.docx,
					pages: 4,
					downloadUrl: "/api/workspaces/w1/documents/d1/file",
				},
			},
			null,
		);
		expect(wordDoc).toMatchObject({
			title: "Agreement.docx",
			label: "Agreement.docx",
			icon: "lucide-file-text",
			ink: "text-ink-blue-6",
			meta: "4 pages",
			download: { url: "/api/workspaces/w1/documents/d1/file", name: "Agreement.docx" },
			inset: true,
		});

		const onePageExcel = panelHeader(
			{
				type: "document",
				key: "document:w1:d2",
				document: {
					workspaceId: "w1",
					documentId: "d2",
					name: "Rates.xlsx",
					mediaType: DOCUMENT_TYPES.xlsx,
					pages: 1,
					downloadUrl: "/api/workspaces/w1/documents/d2/file",
				},
			},
			null,
		);
		expect(onePageExcel).toMatchObject({
			icon: "lucide-file-spreadsheet",
			ink: "text-ink-green-6",
			meta: "1 page",
			download: { url: "/api/workspaces/w1/documents/d2/file", name: "Rates.xlsx" },
			inset: true,
		});

		const chats = panelHeader(
			{
				type: "chats",
				key: "chats:w1",
				chats: { workspaceId: "w1", workspaceName: "HQ", shared: true, chats: () => [], onOpen: () => undefined },
			},
			null,
		);
		expect(chats).toMatchObject({
			title: "Your chats",
			label: "Chats in “HQ”",
			meta: "",
			icon: "lucide-message-circle",
			download: null,
			inset: false,
		});
	});
});
