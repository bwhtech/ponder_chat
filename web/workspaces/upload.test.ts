// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceDocument } from "./documents";

const uploadDocumentMock = vi.fn<(...args: unknown[]) => unknown>();

vi.mock("./documents", () => ({
	uploadDocument: (...args: unknown[]) => uploadDocumentMock(...args),
}));

const toastInfo = vi.fn<(message: string) => void>();
vi.mock("../toasts", () => ({ toast: { info: (message: string) => toastInfo(message) } }));

import { clearWorkspaceUploads, dismissUploadItem, pickedFiles, useDocumentUpload, workspaceUploadQueue } from "./upload";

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

function deferred<T>() {
	let resolve: (value: T) => void = () => undefined;
	let reject: (error: unknown) => void = () => undefined;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

beforeEach(() => {
	uploadDocumentMock.mockReset();
	toastInfo.mockReset();
});

afterEach(() => {
	clearWorkspaceUploads("ws-1");
});

describe("web/workspaces/upload", () => {
	it("queues all files as pending, uploads sequentially, fires onUpload, and exposes failed items", async () => {
		let docs: WorkspaceDocument[] = [];
		const changed = vi.fn((next: WorkspaceDocument[]) => {
			docs = next;
		});
		const onUpload = vi.fn();
		const queue = workspaceUploadQueue(() => "ws-1");
		const uploader = useDocumentUpload(
			() => "ws-1",
			() => docs,
			changed,
			{ onUpload },
		);

		// Empty file list is a no-op
		await uploader.upload([]);
		expect(uploadDocumentMock).not.toHaveBeenCalled();
		expect(onUpload).not.toHaveBeenCalled();

		const f1 = new File(["1"], "a.pdf");
		const f2 = new File(["2"], "bad.pdf");
		const f3 = new File(["3"], "c.pdf");
		const d1 = makeDoc("d1");
		const d3 = makeDoc("d3");

		const first = deferred<WorkspaceDocument>();
		const second = deferred<WorkspaceDocument>();
		const third = deferred<WorkspaceDocument>();
		uploadDocumentMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockReturnValueOnce(third.promise);

		const run = uploader.upload([f1, f2, f3]);

		expect(onUpload).toHaveBeenCalledTimes(1);
		expect(queue.activeCount.value).toBe(3);
		expect(queue.items.value.map((item) => [item.name, item.status])).toEqual([
			["a.pdf", "uploading"],
			["bad.pdf", "pending"],
			["c.pdf", "pending"],
		]);

		first.resolve(d1);
		await Promise.resolve();
		await Promise.resolve();
		expect(queue.items.value.map((item) => [item.name, item.status])).toEqual([
			["bad.pdf", "uploading"],
			["c.pdf", "pending"],
		]);

		second.reject(new Error("Too large"));
		await Promise.resolve();
		await Promise.resolve();
		expect(queue.items.value.map((item) => [item.name, item.status])).toEqual([
			["bad.pdf", "failed"],
			["c.pdf", "uploading"],
		]);

		third.resolve(d3);
		await run;

		expect(uploadDocumentMock).toHaveBeenCalledTimes(3);
		expect(uploader.uploading.value).toBe(0);
		expect(queue.activeCount.value).toBe(0);
		expect(docs).toEqual([d1, d3]);
		expect(queue.items.value).toHaveLength(1);
		expect(queue.items.value[0]).toMatchObject({ name: "bad.pdf", status: "failed", error: "Too large" });

		queue.dismiss(queue.items.value[0]!.id);
		expect(queue.items.value).toEqual([]);
		dismissUploadItem("unknown", "nope");
	});

	it("says once that files are already in the workspace, and does not count them as failed", async () => {
		const uploader = useDocumentUpload(
			() => "ws-1",
			() => [],
			vi.fn(),
		);
		uploadDocumentMock.mockResolvedValue("duplicate");
		await uploader.upload([new File(["1"], "a.pdf"), new File(["2"], "b.pdf")]);
		expect(toastInfo.mock.calls).toEqual([["2 files are already in this workspace."]]);
		expect(workspaceUploadQueue(() => "ws-1").items.value).toEqual([]);

		await uploader.upload([new File(["1"], "a.pdf")]);
		expect(toastInfo).toHaveBeenLastCalledWith("“a.pdf” is already in this workspace.");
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
