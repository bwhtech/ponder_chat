// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { nextTick, ref } from "vue";
import type { WorkspaceDocument } from "../workspaces/documents";
import {
	canView,
	closeDocumentDetails,
	closeDocumentPages,
	closeFile,
	closePanel,
	fileKind,
	panelBack,
	panelItem,
	returnToSources,
	viewArtifact,
	viewCitedPage,
	viewDocumentDetails,
	viewDocumentPages,
	viewFile,
	viewInPanel,
	viewReplySources,
	viewWorkspaceChats,
	viewWorkspaceSources,
} from "./panel";

function makeDoc(id: string): WorkspaceDocument {
	return {
		id,
		name: "spec.pdf",
		mediaType: "application/pdf",
		size: 123,
		status: "ready",
		error: null,
		pages: 4,
		progress: null,
		createdAt: "2026-12-01T00:00:00Z",
	};
}

afterEach(async () => {
	closePanel();
	await nextTick();
	document.body.innerHTML = "";
});

describe("web/side-panel/panel", () => {
	it("classifies fileKind and canView across media types and extensions", () => {
		expect(fileKind("application/pdf")).toBe("pdf");
		expect(fileKind("application/octet-stream", "manual.PDF")).toBe("pdf");
		expect(fileKind("image/png")).toBe("image");
		expect(fileKind("image/jpeg")).toBe("image");
		expect(fileKind("image/webp")).toBe("image");
		expect(fileKind("image/avif")).toBe("image");
		expect(fileKind("text/csv")).toBe("table");
		expect(fileKind("text/tab-separated-values")).toBe("table");
		expect(fileKind("application/octet-stream", "table.tsv")).toBe("table");
		expect(fileKind("text/plain")).toBe("text");
		expect(fileKind("text/markdown")).toBe("text");
		expect(fileKind("application/json")).toBe("text");
		expect(fileKind("application/octet-stream", "readme.md")).toBe("text");
		expect(fileKind("application/zip", "archive.zip")).toBeNull();

		expect(canView("application/pdf")).toBe(true);
		expect(canView("application/zip", "archive.zip")).toBe(false);
		expect(canView("application/vnd.openxmlformats-officedocument.wordprocessingml.document", "agreement.docx")).toBe(false);
		expect(canView("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "rates.xlsx")).toBe(false);
	});

	it("opens and closes file, cited page, artifact, and document details items", () => {
		expect(panelItem.value).toBeNull();

		// viewInPanel rejects unsupported files
		expect(viewInPanel({ url: "/a.zip", name: "a.zip", mediaType: "application/zip" })).toBe(false);
		expect(panelItem.value).toBeNull();

		// viewInPanel opens viewable files
		expect(viewInPanel({ url: "/a.pdf", name: "a.pdf", mediaType: "application/pdf" })).toBe(true);
		expect(panelItem.value).toMatchObject({ type: "file", key: "file:/a.pdf" });

		// closeFile ignores non-matching URL and closes matching URL
		closeFile("/other.pdf");
		expect(panelItem.value).not.toBeNull();
		closeFile("/a.pdf");
		expect(panelItem.value).toBeNull();

		// closePanel is a no-op when already closed
		expect(() => closePanel()).not.toThrow();

		viewCitedPage({ workspaceId: "w1", sourceId: "s1", sourceName: "Guide.pdf", page: 3, quotes: ["q1", "q2"] });
		expect(panelItem.value).toMatchObject({ type: "page", key: "page:s1:3:q1\u0000q2" });

		const artifact = ref({ id: "art1", kind: "document" as const, title: "Plan", content: "# Hi", writing: false });
		viewArtifact("art-key", artifact);
		expect(panelItem.value).toMatchObject({ type: "artifact", key: "art-key" });

		const doc = makeDoc("d1");
		const trigger = document.createElement("button");
		document.body.appendChild(trigger);
		viewDocumentDetails({ workspaceId: "w1", document: doc, current: () => doc, onChanged: () => undefined }, trigger);
		expect(panelItem.value).toMatchObject({ type: "details", key: "details:w1:d1" });

		closeDocumentDetails("other");
		expect(panelItem.value).not.toBeNull();
		closeDocumentDetails("d1");
		expect(panelItem.value).toBeNull();

		// Opening a file or Details from Sources keeps a one-level return target.
		viewWorkspaceSources({
			workspaceId: "w1",
			workspaceName: "Audit",
			editable: true,
			documents: () => [doc],
			onChanged: () => undefined,
			onUpload: async () => undefined,
		});
		expect(panelItem.value).toMatchObject({ type: "sources", key: "sources:w1" });
		expect(panelBack.value).toBeNull();

		viewFile({ url: "/from-sources.pdf", name: "spec.pdf", mediaType: "application/pdf" });
		expect(panelBack.value).toMatchObject({ type: "sources", key: "sources:w1" });
		closeFile("/from-sources.pdf");
		expect(panelItem.value).toMatchObject({ type: "sources", key: "sources:w1" });
		expect(panelBack.value).toBeNull();

		viewDocumentDetails({ workspaceId: "w1", document: doc, current: () => doc, onChanged: () => undefined }, null);
		expect(panelBack.value).toMatchObject({ type: "sources", key: "sources:w1" });
		returnToSources();
		expect(panelItem.value).toMatchObject({ type: "sources", key: "sources:w1" });
		expect(panelBack.value).toBeNull();

		// Opening rendered document pages from Sources keeps the return target and returns on delete.
		const rendered = {
			workspaceId: "w1",
			documentId: "d-docx",
			name: "Agreement.docx",
			mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
			pages: 4,
			downloadUrl: "/api/workspaces/w1/documents/d-docx/file",
		};
		viewDocumentPages(rendered);
		expect(panelItem.value).toMatchObject({ type: "document", key: "document:w1:d-docx" });
		expect(panelBack.value).toMatchObject({ type: "sources", key: "sources:w1" });
		closeDocumentPages("other");
		expect(panelItem.value).toMatchObject({ type: "document", key: "document:w1:d-docx" });
		closeDocumentPages("d-docx");
		expect(panelItem.value).toMatchObject({ type: "sources", key: "sources:w1" });
		expect(panelBack.value).toBeNull();

		// Opening rendered pages from Details opened from Sources keeps Sources as the return target.
		viewDocumentDetails({ workspaceId: "w1", document: doc, current: () => doc, onChanged: () => undefined }, null);
		viewDocumentPages(rendered);
		expect(panelBack.value).toMatchObject({ type: "sources", key: "sources:w1" });
		returnToSources();
		expect(panelItem.value).toMatchObject({ type: "sources", key: "sources:w1" });

		// Standalone rendered document closes the panel when deleted.
		closePanel();
		viewDocumentPages(rendered);
		expect(panelBack.value).toBeNull();
		closeDocumentPages("d-docx");
		expect(panelItem.value).toBeNull();

		returnToSources();
		viewWorkspaceChats({ workspaceId: "w1", workspaceName: "HQ", shared: false, chats: () => [], onOpen: () => undefined });
		expect(panelItem.value).toMatchObject({ type: "chats", key: "chats:w1" });
		expect(panelBack.value).toBeNull();
		closePanel();
		expect(panelItem.value).toBeNull();
	});

	it("returns from a cited page to the reply's sources, and from nothing else", () => {
		const page = { workspaceId: "w1", sourceId: "s1", sourceName: "Guide.pdf", page: 3, quotes: [] };
		viewReplySources({ messageId: "m1", sources: { cited: [], found: [], documents: [] }, total: 0, workspaceId: "w1" });
		viewCitedPage(page);
		viewCitedPage({ ...page, page: 4 });
		expect(panelBack.value).toMatchObject({ key: "reply-sources:m1" });
		returnToSources();
		expect(panelItem.value).toMatchObject({ key: "reply-sources:m1" });

		viewFile({ url: "/a.pdf", name: "a.pdf", mediaType: "application/pdf" });
		expect(panelBack.value).toBeNull();
	});

	it("restores focus to opener when focus was lost or inside side-panel, but not when moved elsewhere", async () => {
		const openerBtn = document.createElement("button");
		const otherBtn = document.createElement("button");
		const panelDiv = document.createElement("div");
		panelDiv.setAttribute("data-slot", "side-panel");
		const insidePanelBtn = document.createElement("button");
		panelDiv.appendChild(insidePanelBtn);
		document.body.append(openerBtn, otherBtn, panelDiv);

		const focusSpy = vi.spyOn(openerBtn, "focus");
		openerBtn.focus();
		focusSpy.mockClear();

		viewFile({ url: "/1.txt", name: "1.txt", mediaType: "text/plain" });
		insidePanelBtn.focus();
		closePanel();
		await nextTick();
		expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });

		// Details from a row in Sources: the row left with the list, so focus goes to what opened the list.
		const doc = makeDoc("d1");
		focusSpy.mockClear();
		const sources = { workspaceId: "w1", workspaceName: "Audit", editable: true, documents: () => [doc], onChanged: () => undefined, onUpload: async () => undefined };
		viewWorkspaceSources(sources, openerBtn);
		viewDocumentDetails({ workspaceId: "w1", document: doc, current: () => doc, onChanged: () => undefined }, insidePanelBtn);
		insidePanelBtn.focus();
		closePanel();
		await nextTick();
		expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });

		// When focus moved to another element outside side-panel, do not steal focus back
		focusSpy.mockClear();
		openerBtn.focus();
		focusSpy.mockClear();
		viewFile({ url: "/2.txt", name: "2.txt", mediaType: "text/plain" });
		otherBtn.focus();
		closePanel();
		await nextTick();
		expect(focusSpy).not.toHaveBeenCalled();
	});
});
