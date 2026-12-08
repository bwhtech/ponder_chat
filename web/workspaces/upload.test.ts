// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceDocument } from "./documents";

const uploadDocumentMock = vi.fn<(...args: unknown[]) => unknown>();

vi.mock("./documents", () => ({
	uploadDocument: (...args: unknown[]) => uploadDocumentMock(...args),
}));

import { pickedFiles, useDocumentUpload } from "./upload";

function makeDoc(id: string): WorkspaceDocument {
	return {
		id,
		name: `${id}.pdf`,
		mediaType: "application/pdf",
		size: 100,
		status: "reading",
		error: null,
		pages: null,
		progress: null,
		createdAt: "2026-12-01T00:00:00Z",
	};
}

beforeEach(() => {
	uploadDocumentMock.mockReset();
});

describe("web/workspaces/upload", () => {
	it("uploads files sequentially, appends successful docs, collects errors, and tracks uploading count", async () => {
		let docs: WorkspaceDocument[] = [];
		const changed = vi.fn((next: WorkspaceDocument[]) => {
			docs = next;
		});
		const uploader = useDocumentUpload(() => "ws-1", () => docs, changed);

		// Empty file list is a no-op
		await uploader.upload([]);
		expect(uploadDocumentMock).not.toHaveBeenCalled();

		const f1 = new File(["1"], "a.pdf");
		const f2 = new File(["2"], "bad.pdf");
		const f3 = new File(["3"], "c.pdf");
		const d1 = makeDoc("d1");
		const d3 = makeDoc("d3");

		uploadDocumentMock
			.mockResolvedValueOnce(d1)
			.mockRejectedValueOnce(new Error("Too large"))
			.mockResolvedValueOnce(d3);

		await uploader.upload([f1, f2, f3]);

		expect(uploadDocumentMock).toHaveBeenCalledTimes(3);
		expect(uploader.uploading.value).toBe(0);
		expect(docs).toEqual([d1, d3]);
		expect(uploader.errors.value).toEqual(["Too large"]);
	});

	it("pickedFiles extracts files from input change event and resets input value", () => {
		const f1 = new File(["hello"], "hello.txt");
		const input = { files: [f1], value: "C:\\fakepath\\hello.txt" };
		const event = { target: input } as unknown as Event;

		expect(pickedFiles(event)).toEqual([f1]);
		expect(input.value).toBe("");

		const emptyInput = { files: null, value: "x" };
		expect(pickedFiles({ target: emptyInput } as unknown as Event)).toEqual([]);
		expect(emptyInput.value).toBe("");
	});
});
