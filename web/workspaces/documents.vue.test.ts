// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick, shallowRef } from "vue";
import { DOCUMENT_TYPES } from "../../shared/document-types";
import { closePanel, panelItem, viewDocumentDetails, viewDocumentPages, viewFile, type DocumentDetailsRequest, type ViewedFile } from "../side-panel/panel";
import type { DocumentLog, LogEntry, WorkspaceDocument } from "./documents";

// frappe-ui ships its TypeScript sources, which the test runner cannot load: stand-ins render their slots.
const stubs = await vi.hoisted(async () => {
	const vue = await import("vue");
	const Button = vue.defineComponent({
		name: "Button",
		props: { label: { type: String, default: "" }, loading: Boolean, disabled: Boolean },
		emits: ["click"],
		setup:
			(props, { slots, emit }) =>
			() =>
				vue.h("button", { type: "button", "data-stub": "Button", "data-loading": String(props.loading), disabled: props.disabled, onClick: () => emit("click") }, [
					props.label,
					slots.default?.(),
				]),
	});
	type Option = { label: string; onClick: () => void };
	type Group = { group: string; options: Option[] };
	const Dropdown = vue.defineComponent({
		name: "Dropdown",
		props: { options: { type: Array as () => (Option | Group)[], default: () => [] } },
		setup:
			(props, { slots }) =>
			() =>
				vue.h("div", { "data-stub": "Dropdown" }, [
					slots.default?.(),
					...props.options
						.flatMap((item) => ("options" in item ? item.options : [item]))
						.map((option) => vue.h("button", { type: "button", "data-option": option.label, onClick: option.onClick }, option.label)),
				]),
	});
	const slotted = (name: string) =>
		vue.defineComponent({
			name,
			setup:
				(_, { slots }) =>
				() =>
					vue.h("div", { "data-stub": name }, slots.default?.()),
		});
	const Checkbox = vue.defineComponent({
		name: "Checkbox",
		props: { modelValue: Boolean, label: { type: String, default: "" } },
		emits: ["update:modelValue"],
		setup:
			(props, { emit }) =>
			() =>
				vue.h("button", { type: "button", "data-stub": "Checkbox", onClick: () => emit("update:modelValue", !props.modelValue) }, props.label),
	});
	return { Button, Checkbox, Dropdown, slotted };
});

const mocks = vi.hoisted(() => ({
	fetchDocumentLog: vi.fn<(workspaceId: string, documentId: string) => Promise<DocumentLog>>(),
	retryDocument: vi.fn<(workspaceId: string, documentId: string) => Promise<WorkspaceDocument>>(),
	deleteDocument: vi.fn<(workspaceId: string, documentId: string) => Promise<void>>(),
	uploadDocument: vi.fn<(workspaceId: string, file: File) => Promise<WorkspaceDocument>>(),
	toastError: vi.fn<(message: string) => void>(),
	toastSuccess: vi.fn<(message: string) => void>(),
	danger: vi.fn<(args: { title: string; message: string; onConfirm: () => Promise<void> }) => void>(),
	viewer: vi.fn<(file: ViewedFile) => boolean>(),
}));

vi.mock("frappe-ui", () => ({
	Button: stubs.Button,
	Checkbox: stubs.Checkbox,
	Dropdown: stubs.Dropdown,
	Skeleton: stubs.slotted("Skeleton"),
	Progress: stubs.slotted("Progress"),
	LoadingIndicator: stubs.slotted("LoadingIndicator"),
}));
vi.mock("frappe-ui-ai-elements", () => ({ useFileViewer: () => mocks.viewer }));
vi.mock("../toasts", () => ({ toast: { error: mocks.toastError, success: mocks.toastSuccess } }));
vi.mock("../dialogs", () => ({ dialog: { danger: mocks.danger } }));
vi.mock("./documents", async (importOriginal) => ({
	...(await importOriginal<typeof import("./documents")>()),
	fetchDocumentLog: (workspaceId: string, documentId: string) => mocks.fetchDocumentLog(workspaceId, documentId),
	retryDocument: (workspaceId: string, documentId: string) => mocks.retryDocument(workspaceId, documentId),
	deleteDocument: (workspaceId: string, documentId: string) => mocks.deleteDocument(workspaceId, documentId),
	uploadDocument: (workspaceId: string, file: File) => mocks.uploadDocument(workspaceId, file),
}));

import { ApiError } from "../api";
import DocumentDetails from "./DocumentDetails.vue";
import DocumentRow from "./DocumentRow.vue";
import DocumentSummary from "./DocumentSummary.vue";
import SourcesPanel from "./SourcesPanel.vue";
import { clearWorkspaceUploads, useDocumentUpload } from "./upload";
import WorkspaceDocuments from "./WorkspaceDocuments.vue";

function doc(overrides: Partial<WorkspaceDocument> = {}): WorkspaceDocument {
	return {
		id: "d1",
		name: "report.pdf",
		mediaType: "application/pdf",
		size: 2048,
		status: "ready",
		error: null,
		createdAt: "2026-12-01T00:00:00Z",
		pages: 12,
		progress: null,
		...overrides,
	};
}

const entry = (step: LogEntry["step"], generation = 1, detail: LogEntry["detail"] = {}): LogEntry => ({ generation, step, at: "2026-12-01T10:00:00Z", detail, costUsd: null });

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
	for (const mock of Object.values(mocks)) mock.mockReset();
	mocks.viewer.mockReturnValue(true);
});

afterEach(() => {
	closePanel();
	clearWorkspaceUploads("w1");
	vi.useRealTimers();
	vi.unstubAllGlobals();
	document.body.innerHTML = "";
});

describe("DocumentSummary", () => {
	it("shows facts, progress, the time it became Ready, and why it failed", async () => {
		const reading = mount(DocumentSummary, { props: { document: doc({ status: "reading", pages: 1, progress: { fraction: 0.45, stage: "Read 1/2 pages" } }), log: null } });
		expect(reading.get("[data-slot=document-facts]").text()).toBe("PDF · 1 page · 2 KB");
		expect(reading.find("[data-stub=Progress]").exists()).toBe(true);
		expect(reading.get("[data-slot=document-stage]").text()).toBe("Read 1/2 pages");

		const ready = mount(DocumentSummary, { props: { document: doc({ pages: null, mediaType: "x/unknown" }), log: [entry("uploaded"), entry("ready")] } });
		expect(ready.get("[data-slot=document-facts]").text()).toBe("2 KB");
		expect(ready.get("[data-slot=document-progress]").text()).toContain("Ready ·");

		const failed = mount(DocumentSummary, { props: { document: doc({ status: "failed", error: "Scanned pages" }), log: [] } });
		expect(failed.get("[data-slot=document-cause]").text()).toBe("Scanned pages");
		const [retry, open] = failed.findAll("[data-stub=Button]");
		await retry?.trigger("click");
		await open?.trigger("click");
		expect(failed.emitted("retry")).toHaveLength(1);
		expect(failed.emitted("open")).toHaveLength(1);
		expect(
			mount(DocumentSummary, { props: { document: doc({ status: "failed" }), log: null } })
				.find("[data-slot=document-cause]")
				.exists(),
		).toBe(false);
	});
});

describe("DocumentRow", () => {
	it("opens, shows its menu's Details and Delete, and Try again when it failed", async () => {
		const wrapper = mount(DocumentRow, { props: { document: doc({ status: "failed" }), editable: true, retrying: false } });
		expect(wrapper.get("[data-slot=document-status]").text()).toBe("2 KB · Could not read it");
		await wrapper.get("[data-slot=document-name]").trigger("click");
		await wrapper.get("[data-option=Details]").trigger("click");
		await wrapper.get("[data-option=Delete]").trigger("click");
		await wrapper
			.findAll("[data-stub=Button]")
			.find((button) => button.text() === "Try again")
			?.trigger("click");
		expect(wrapper.emitted("open")).toHaveLength(1);
		expect(wrapper.emitted("details")?.[0]?.[0]).toBeInstanceOf(HTMLElement);
		expect(wrapper.emitted("delete")).toHaveLength(1);
		expect(wrapper.emitted("retry")).toHaveLength(1);
	});

	it("shows only the name to someone who can ask, and a turning icon while indexing", () => {
		const asking = mount(DocumentRow, { props: { document: doc(), editable: false, retrying: false } });
		expect(asking.find("[data-slot=document-status]").exists()).toBe(false);
		const reading = mount(DocumentRow, { props: { document: doc({ status: "reading" }), editable: false, retrying: false } });
		expect(reading.get("[data-slot=document-status]").text()).toBe("Indexing…");
		expect(
			mount(DocumentRow, { props: { document: doc({ status: "reading" }), editable: true, retrying: false } })
				.get("[data-slot=document-status]")
				.text(),
		).toBe("2 KB · Indexing…");
		expect(
			mount(DocumentRow, { props: { document: doc(), editable: true, retrying: false } })
				.get("[data-slot=document-status]")
				.text(),
		).toBe("2 KB");
	});
});

describe("DocumentDetails", () => {
	type Mounted = { request: DocumentDetailsRequest; onChanged: ReturnType<typeof vi.fn<(document: WorkspaceDocument) => void>>; current: { value: WorkspaceDocument | undefined } };

	function open(document = doc()): Mounted {
		const current = shallowRef<WorkspaceDocument | undefined>(document);
		const onChanged = vi.fn<(document: WorkspaceDocument) => void>();
		const request: DocumentDetailsRequest = { workspaceId: "w1", document, current: () => current.value, onChanged };
		viewDocumentDetails(request, null);
		return { request, onChanged, current };
	}

	beforeEach(() => vi.useFakeTimers());

	it("reads the log, shows its steps, and polls while the document is Indexing", async () => {
		const { request, onChanged } = open(doc({ status: "reading" }));
		mocks.fetchDocumentLog
			.mockResolvedValueOnce({ document: doc({ status: "reading" }), steps: [entry("uploaded", 1, { mediaType: "application/pdf", pages: 12 })] })
			.mockResolvedValueOnce({ document: doc({ status: "failed", error: "Broken" }), steps: [entry("uploaded"), entry("failed", 1, { error: "Broken" })] });
		const wrapper = mount(DocumentDetails, { props: { request, logOpen: true } });
		expect(wrapper.find("[aria-busy=true]").exists()).toBe(true);
		await vi.advanceTimersByTimeAsync(0);
		expect(wrapper.findAll("[data-slot=document-step]")).toHaveLength(1);
		expect(onChanged).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(2000);
		expect(onChanged).toHaveBeenCalledWith(expect.objectContaining({ status: "failed" }));
		expect(wrapper.get("[data-slot=document-step-error]").text()).toBe("Broken");
		// Settled: no more reads.
		await vi.advanceTimersByTimeAsync(5000);
		expect(mocks.fetchDocumentLog).toHaveBeenCalledTimes(2);
		wrapper.unmount();
	});

	it("shows a first load's error with Try again, keeps the steps when a later poll fails, and stops on a 404", async () => {
		const { request } = open(doc({ status: "reading" }));
		mocks.fetchDocumentLog
			.mockRejectedValueOnce(new Error("Log down"))
			.mockResolvedValueOnce({ document: doc({ status: "reading" }), steps: [entry("uploaded")] })
			.mockRejectedValueOnce(new Error("Blip"))
			.mockRejectedValueOnce(new ApiError("Gone", 404));
		const wrapper = mount(DocumentDetails, { props: { request, logOpen: false } });
		await vi.advanceTimersByTimeAsync(0);
		expect(wrapper.text()).toContain("Log down");
		await wrapper
			.findAll("[data-stub=Button]")
			.find((button) => button.text() === "Try again")
			?.trigger("click");
		await vi.advanceTimersByTimeAsync(0);
		expect(wrapper.text()).not.toContain("Log down");
		// The poll goes on while it is Indexing; a failed poll keeps the steps.
		await vi.advanceTimersByTimeAsync(2000);
		expect(wrapper.text()).not.toContain("Blip");
		await vi.advanceTimersByTimeAsync(2000);
		expect(mocks.fetchDocumentLog).toHaveBeenCalledTimes(4);
		await vi.advanceTimersByTimeAsync(10000);
		expect(mocks.fetchDocumentLog).toHaveBeenCalledTimes(4);
		await wrapper.setProps({ logOpen: true });
		expect(wrapper.findAll("[data-slot=document-step]")).toHaveLength(1);
	});

	it("drops an answer that comes after the panel moved on, and follows a change the row saw first", async () => {
		const { request, current } = open(doc({ status: "failed" }));
		const slow = deferred<DocumentLog>();
		mocks.fetchDocumentLog.mockReturnValueOnce(slow.promise).mockResolvedValue({ document: doc(), steps: [entry("ready")] });
		const wrapper = mount(DocumentDetails, { props: { request, logOpen: true } });
		await vi.advanceTimersByTimeAsync(0);

		// The row's own Try again: a new read takes the place of the one on its way.
		current.value = doc({ status: "reading" });
		await nextTick();
		await vi.advanceTimersByTimeAsync(0);
		slow.resolve({ document: doc({ status: "failed" }), steps: [] });
		await flushPromises();
		expect(wrapper.get("[data-slot=document-status]").attributes("data-status")).toBe("ready");

		// The same status, or none, changes nothing.
		current.value = doc();
		await nextTick();
		current.value = undefined;
		await nextTick();

		// Another item in the panel: nothing is read any more, and a late failure is dropped.
		const late = deferred<DocumentLog>();
		mocks.fetchDocumentLog.mockReturnValueOnce(late.promise);
		current.value = doc({ status: "reading" });
		await nextTick();
		await vi.advanceTimersByTimeAsync(0);
		viewFile({ url: "/other.txt", name: "other.txt", mediaType: "text/plain" });
		await nextTick();
		late.reject(new Error("late"));
		await flushPromises();
		expect(wrapper.text()).not.toContain("late");
		current.value = doc({ status: "failed" });
		await nextTick();
		const calls = mocks.fetchDocumentLog.mock.calls.length;
		await vi.advanceTimersByTimeAsync(5000);
		expect(mocks.fetchDocumentLog).toHaveBeenCalledTimes(calls);
	});

	it("tries a failed document again, says when that fails, and opens the file", async () => {
		const { request, onChanged } = open(doc({ status: "failed", error: "Broken" }));
		mocks.fetchDocumentLog.mockResolvedValue({ document: doc({ status: "failed", error: "Broken" }), steps: [] });
		mocks.retryDocument.mockResolvedValueOnce(doc({ status: "reading" })).mockRejectedValueOnce(new Error("Retry refused"));
		const wrapper = mount(DocumentDetails, { props: { request, logOpen: false } });
		await vi.advanceTimersByTimeAsync(0);
		const retry = () => wrapper.findAll("[data-stub=Button]").find((button) => button.text() === "Try again");
		await retry()?.trigger("click");
		await flushPromises();
		expect(onChanged).toHaveBeenCalledWith(expect.objectContaining({ status: "reading" }));

		// Tried again from the row after the panel closed: the row still hears of it.
		mocks.fetchDocumentLog.mockResolvedValue({ document: doc({ status: "failed", error: "Again" }), steps: [] });
		await vi.advanceTimersByTimeAsync(0);
		await retry()?.trigger("click");
		await flushPromises();
		expect(mocks.toastError).toHaveBeenCalledWith("Retry refused");

		const opened = vi.fn<(url?: string | URL, target?: string, features?: string) => Window | null>().mockReturnValue(null);
		vi.stubGlobal("open", opened);
		await wrapper
			.findAll("[data-stub=Button]")
			.find((button) => button.text() === "Open file")
			?.trigger("click");
		expect(panelItem.value?.type).toBe("file");
		wrapper.unmount();

		const unknown = open(doc({ mediaType: "application/zip", name: "a.zip" }));
		const other = mount(DocumentDetails, { props: { request: unknown.request, logOpen: false } });
		await other
			.findAll("[data-stub=Button]")
			.find((button) => button.text() === "Open file")
			?.trigger("click");
		expect(opened).toHaveBeenCalledWith(expect.stringContaining("/api/"), "_blank", "noopener");

		// A Ready Word document opens its rendered pages in the side panel.
		const docx = open(doc({ id: "d-docx", mediaType: DOCUMENT_TYPES.docx, name: "Agreement.docx", status: "ready", pages: 4 }));
		const docxDetails = mount(DocumentDetails, { props: { request: docx.request, logOpen: false } });
		await docxDetails
			.findAll("[data-stub=Button]")
			.find((button) => button.text() === "Open file")
			?.trigger("click");
		expect(panelItem.value).toMatchObject({ type: "document", key: "document:w1:d-docx" });
		docxDetails.unmount();

		// Closed meanwhile: a retry still tells the row, but reads nothing.
		closePanel();
		await nextTick();
		mocks.retryDocument.mockResolvedValueOnce(doc({ status: "reading", mediaType: "application/zip" }));
		const before = mocks.fetchDocumentLog.mock.calls.length;
		other.findComponent(DocumentSummary).vm.$emit("retry");
		await flushPromises();
		await vi.advanceTimersByTimeAsync(0);
		expect(mocks.fetchDocumentLog).toHaveBeenCalledTimes(before);
		expect(unknown.onChanged).toHaveBeenCalled();
	});

	it("does not read again from Try again once the panel closed", async () => {
		const { request } = open(doc());
		mocks.fetchDocumentLog.mockRejectedValue(new Error("Down"));
		const wrapper = mount(DocumentDetails, { props: { request, logOpen: false } });
		await vi.advanceTimersByTimeAsync(0);
		closePanel();
		await nextTick();
		await wrapper
			.findAll("[data-stub=Button]")
			.find((button) => button.text() === "Try again")
			?.trigger("click");
		await vi.advanceTimersByTimeAsync(0);
		expect(mocks.fetchDocumentLog).toHaveBeenCalledTimes(1);
	});
});

describe("WorkspaceDocuments", () => {
	function list(documents: WorkspaceDocument[], editable = true, dropping = false) {
		const wrapper = mount(WorkspaceDocuments, {
			props: {
				workspaceId: "w1",
				documents,
				editable,
				dropping,
				onChanged: (next: WorkspaceDocument[]) => wrapper.setProps({ documents: next }),
			},
		});
		return wrapper;
	}

	it("uploads from the card or the picker, which opens the panel, and counts what failed", async () => {
		const wrapper = list([]);
		const click = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => undefined);
		await wrapper.get("[data-slot=document-upload-area] button").trigger("click");
		expect(click).toHaveBeenCalled();

		mocks.uploadDocument.mockResolvedValueOnce(doc({ id: "new" })).mockRejectedValueOnce(new Error("Too big"));
		const picker = wrapper.get<HTMLInputElement>("[data-slot=document-picker]");
		Object.defineProperty(picker.element, "files", { configurable: true, value: [new File(["a"], "a.pdf"), new File(["b"], "b.pdf")] });
		await picker.trigger("change");
		await flushPromises();
		expect(wrapper.emitted("browse")).toHaveLength(1);
		expect(wrapper.get("[data-slot=sources-browse-all]").text()).toContain("View sources");
		expect(wrapper.get("[data-slot=sources-failed-count]").text()).toBe("1 failed");

		await wrapper.get("[data-slot=sources-upload]").trigger("click");
		expect(click).toHaveBeenCalledTimes(2);
		await wrapper.setProps({ dropping: true });
		expect(wrapper.find("[data-slot=document-drop]").exists()).toBe(true);
		const handle = wrapper.vm as unknown as { upload: (files: File[]) => Promise<void> };
		await handle.upload([]);
		click.mockRestore();
	});

	it("shows no upload to someone who can only ask", () => {
		const wrapper = list([doc()], false);
		expect(wrapper.find("[data-slot=document-picker]").exists()).toBe(false);
		expect(wrapper.find("[data-slot=sources-upload]").exists()).toBe(false);
	});

	it("names the first three files, which open them, and has a button that opens the panel", async () => {
		const wrapper = list([
			doc(),
			doc({ id: "d2", name: "slow.pdf", status: "reading" }),
			doc({ id: "d3", name: "broken.pdf", status: "failed" }),
			doc({ id: "d4", name: "travel.pdf" }),
		]);
		expect(wrapper.find("[data-slot=workspace-setup-step]").exists()).toBe(false);
		const names = wrapper.findAll("[data-slot=document-list] [data-slot=document-name]");
		expect(names).toHaveLength(3);
		expect(wrapper.get("[data-slot=sources-more]").text()).toBe("+1 more");
		await names[0]?.trigger("click");
		expect(mocks.viewer).toHaveBeenCalled();
		expect(wrapper.emitted("browse")).toBeUndefined();
		// Retry, Details and Delete are in the panel only.
		expect(wrapper.find("[data-stub=Dropdown]").exists()).toBe(false);
		expect(wrapper.get("[data-slot=sources-failed-count]").text()).toBe("1 failed");
		expect(wrapper.get("[data-slot=sources-reading-count]").text()).toBe("1 indexing");
		const browse = wrapper.get("[data-slot=sources-browse-all]");
		expect(browse.text()).toContain("View sources");
		await browse.trigger("click");
		expect(wrapper.emitted("browse")).toHaveLength(1);
	});

	it("keeps a way to the reasons when every first upload failed", async () => {
		const wrapper = list([]);
		mocks.uploadDocument.mockRejectedValueOnce(new Error("Too big"));
		await (wrapper.vm as unknown as { upload: (files: File[]) => Promise<void> }).upload([new File(["a"], "a.pdf")]);
		expect(wrapper.get("[data-slot=sources-browse-all]").text()).toContain("View failed uploads");
	});
});

describe("SourcesPanel", () => {
	function list(documents: WorkspaceDocument[]) {
		const docs = shallowRef(documents);
		const request = {
			workspaceId: "w1",
			workspaceName: "Audit",
			editable: true,
			documents: () => docs.value,
			onChanged: (next: WorkspaceDocument[]) => (docs.value = next),
			onUpload: async () => undefined,
		};
		return mount(SourcesPanel, { props: { request } });
	}

	it("opens a file in the viewer, or in a new tab, and opens Details that follow the list", async () => {
		const wrapper = list([doc(), doc({ id: "d2", name: "data.zip", mediaType: "application/zip" })]);
		await wrapper.findAll("[data-slot=document-name]")[0]?.trigger("click");
		expect(mocks.viewer).toHaveBeenCalled();
		mocks.viewer.mockReturnValue(false);
		const opened = vi.fn<(url?: string | URL, target?: string, features?: string) => Window | null>().mockReturnValue(null);
		vi.stubGlobal("open", opened);
		await wrapper.findAll("[data-slot=document-name]")[1]?.trigger("click");
		expect(opened).toHaveBeenCalledWith(expect.any(String), "_blank", "noopener");

		await wrapper.findAll("[data-option=Details]")[0]?.trigger("click");
		const item = panelItem.value;
		expect(item?.type).toBe("details");
		if (item?.type !== "details") return;
		expect(item.details.current()?.id).toBe("d1");
		item.details.onChanged(doc({ status: "failed" }));
		await nextTick();
		expect(wrapper.findAll("[data-slot=workspace-document]")[0]?.attributes("data-status")).toBe("failed");
	});

	it("opens Ready Word and Excel documents in the side panel and downloads them while indexing, failed, or without pages", async () => {
		const readyDocx = doc({ id: "d-docx", name: "Agreement.docx", mediaType: DOCUMENT_TYPES.docx, status: "ready", pages: 4 });
		const readyXlsx = doc({ id: "d-xlsx", name: "Rates.xlsx", mediaType: DOCUMENT_TYPES.xlsx, status: "ready", pages: 2 });
		const readingDocx = doc({ id: "d-reading", name: "Draft.docx", mediaType: DOCUMENT_TYPES.docx, status: "reading", pages: 2 });
		const failedXlsx = doc({ id: "d-failed", name: "Broken.xlsx", mediaType: DOCUMENT_TYPES.xlsx, status: "failed", pages: 2 });
		const noPagesDocx = doc({ id: "d-nopages", name: "Empty.docx", mediaType: DOCUMENT_TYPES.docx, status: "ready", pages: null });
		const wrapper = list([readyDocx, readyXlsx, readingDocx, failedXlsx, noPagesDocx]);

		mocks.viewer.mockReturnValue(false);
		const opened = vi.fn<(url?: string | URL, target?: string, features?: string) => Window | null>().mockReturnValue(null);
		vi.stubGlobal("open", opened);

		const clickByName = async (name: string) => {
			await wrapper
				.findAll("[data-slot=document-name]")
				.find((btn) => btn.text() === name)
				?.trigger("click");
		};

		await clickByName("Agreement.docx");
		expect(panelItem.value).toMatchObject({ type: "document", key: "document:w1:d-docx", document: { pages: 4 } });
		await clickByName("Rates.xlsx");
		expect(panelItem.value).toMatchObject({ type: "document", key: "document:w1:d-xlsx", document: { pages: 2 } });
		expect(opened).not.toHaveBeenCalled();

		await clickByName("Draft.docx");
		await clickByName("Broken.xlsx");
		await clickByName("Empty.docx");
		expect(opened).toHaveBeenCalledTimes(3);

		// Deleting an open Office document closes its viewer.
		mocks.deleteDocument.mockResolvedValue(undefined);
		viewDocumentPages({
			workspaceId: "w1",
			documentId: "d-docx",
			name: "Agreement.docx",
			mediaType: DOCUMENT_TYPES.docx,
			pages: 4,
			downloadUrl: "/api/workspaces/w1/documents/d-docx/file",
		});
		const row = wrapper.findAll("[data-slot=workspace-document]").find((item) => item.text().includes("Agreement.docx"));
		await row?.get("[data-option=Delete]").trigger("click");
		await mocks.danger.mock.lastCall?.[0].onConfirm();
		expect(panelItem.value).toBeNull();
	});

	it("tries a failed document again, and says when that fails", async () => {
		const wrapper = list([doc({ status: "failed" })]);
		const retried = deferred<WorkspaceDocument>();
		mocks.retryDocument.mockReturnValueOnce(retried.promise).mockRejectedValueOnce(new Error("No"));
		const retry = () => wrapper.findAll("[data-stub=Button]").find((button) => button.text() === "Try again");
		await retry()?.trigger("click");
		expect(retry()?.attributes("data-loading")).toBe("true");
		retried.resolve(doc({ status: "failed", error: "still" }));
		await flushPromises();
		await retry()?.trigger("click");
		await flushPromises();
		expect(mocks.toastError).toHaveBeenCalledWith("No");
	});

	it("deletes a document once confirmed, and closes it in the panel", async () => {
		const wrapper = list([doc(), doc({ id: "d2", name: "two.pdf" })]);
		mocks.deleteDocument.mockResolvedValue(undefined);
		await wrapper.findAll("[data-option=Delete]")[0]?.trigger("click");
		expect(mocks.danger.mock.calls[0]?.[0].message).toBe("“report.pdf” will be deleted.");
		await mocks.danger.mock.calls[0]?.[0].onConfirm();
		await nextTick();
		expect(mocks.deleteDocument).toHaveBeenCalledWith("w1", "d1");
		expect(mocks.toastSuccess).toHaveBeenCalledWith("Deleted “report.pdf”");
		expect(wrapper.findAll("[data-slot=workspace-document]")).toHaveLength(1);
	});

	it("deletes the selected documents at once, and keeps the ones that fail selected", async () => {
		const wrapper = list([doc({ name: "one.pdf" }), doc({ id: "d2", name: "two.pdf" }), doc({ id: "d3", name: "three.pdf" })]);
		await wrapper.get("[data-slot=sources-select]").trigger("click");
		for (const row of wrapper.findAll("[data-slot=document-name]").slice(0, 2)) await row.trigger("click");
		expect(mocks.viewer).not.toHaveBeenCalled();

		mocks.deleteDocument.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("No"));
		await wrapper.get("[data-slot=sources-delete-selected]").trigger("click");
		const [asked] = mocks.danger.mock.lastCall ?? [];
		expect(asked).toMatchObject({ title: "Delete 2 documents?", message: "“one.pdf” and “two.pdf” will be deleted." });
		await asked?.onConfirm();
		await nextTick();

		expect(mocks.toastError).toHaveBeenCalledWith("1 of 2 documents could not be deleted. No");
		expect(wrapper.findAll("[data-slot=workspace-document]")).toHaveLength(2);
		expect(wrapper.findAll("[data-selected]").map((row) => row.text())).toEqual([expect.stringContaining("two.pdf")]);
	});

	it("selects all only among the documents a search shows", async () => {
		const wrapper = list([doc({ name: "one.pdf" }), doc({ id: "d2", name: "two.pdf" })]);
		await wrapper.get("[data-slot=sources-select]").trigger("click");
		await wrapper.get("[data-slot=sources-search]").setValue("two");
		await wrapper.get("[data-slot=sources-selection] [data-stub=Checkbox]").trigger("click");
		await wrapper.get("[data-slot=sources-search]").setValue("");
		expect(wrapper.findAll("[data-selected]").map((row) => row.text())).toEqual([expect.stringContaining("two.pdf")]);
	});

	it("shows live upload queue (Uploading, Pending, Failed), search, status filters, and document actions", async () => {
		const docs = shallowRef<WorkspaceDocument[]>([doc({ id: "d1", name: "alpha.pdf", status: "ready" }), doc({ id: "d2", name: "broken.pdf", status: "failed" })]);
		const uploader = useDocumentUpload(
			() => "w1",
			() => docs.value,
			(next) => (docs.value = next),
		);
		const first = deferred<WorkspaceDocument>();
		const second = deferred<WorkspaceDocument>();
		mocks.uploadDocument.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

		const uploadPromise = uploader.upload([new File(["1"], "one.pdf"), new File(["2"], "two.pdf")]);

		const wrapper = mount(SourcesPanel, {
			props: {
				request: {
					workspaceId: "w1",
					workspaceName: "Audit",
					editable: true,
					documents: () => docs.value,
					onChanged: (next: WorkspaceDocument[]) => {
						docs.value = next;
					},
					onUpload: uploader.upload,
				},
			},
		});
		await nextTick();

		expect(wrapper.get("[data-slot=upload-queue-summary]").text()).toContain("Uploading 1 · 1 pending");
		expect(wrapper.findAll("[data-slot=upload-queue-item]").map((el) => el.attributes("data-upload-status"))).toEqual(["uploading", "pending"]);

		// Filter to Uploading only
		await wrapper.get("[data-slot=sources-filter-uploading]").trigger("click");
		expect(wrapper.findAll("[data-slot=workspace-document]")).toHaveLength(0);
		expect(wrapper.findAll("[data-slot=upload-queue-item]")).toHaveLength(2);

		// Filter to Needs attention
		await wrapper.get("[data-slot=sources-filter-attention]").trigger("click");
		expect(wrapper.findAll("[data-slot=workspace-document]").map((el) => el.text())).toEqual([expect.stringContaining("broken.pdf")]);

		// Back to All and search
		await wrapper.get("[data-slot=sources-filter-all]").trigger("click");
		await wrapper.get("[data-slot=sources-search]").setValue("alpha");
		expect(wrapper.findAll("[data-slot=workspace-document]")).toHaveLength(1);
		await wrapper.get("[data-slot=sources-search]").setValue("no-such-file");
		expect(wrapper.get("[data-slot=sources-panel-empty]").text()).toContain("No sources match");
		await wrapper.get("[data-slot=sources-search]").setValue("");

		first.resolve(doc({ id: "d3", name: "one.pdf", status: "reading" }));
		second.reject(new Error("Bad PDF"));
		await uploadPromise;
		await nextTick();

		expect(wrapper.findAll("[data-slot=upload-queue-item]")).toHaveLength(1);
		expect(wrapper.get("[data-slot=upload-queue-status]").text()).toBe("Bad PDF");
		// Dismiss failed uploads
		expect(wrapper.get("[data-slot=upload-failed-summary]").text()).toContain("1 file could not be uploaded.");
		await wrapper.get("[data-slot=upload-failed-summary] [data-stub=Button]").trigger("click");
		expect(wrapper.findAll("[data-slot=upload-queue-item]")).toHaveLength(0);
	});

	it("tries only the failed uploads again, and shows every source once none need attention", async () => {
		const docs = shallowRef<WorkspaceDocument[]>([]);
		const uploader = useDocumentUpload(
			() => "w1",
			() => docs.value,
			(next) => (docs.value = next),
		);
		const wrapper = mount(SourcesPanel, {
			props: {
				request: { workspaceId: "w1", workspaceName: "Audit", editable: true, documents: () => docs.value, onChanged: () => undefined, onUpload: uploader.upload },
			},
		});
		const failing = new File(["2"], "two.pdf");
		mocks.uploadDocument.mockResolvedValueOnce(doc({ id: "d1", name: "one.pdf" })).mockRejectedValueOnce(new Error("Down"));
		await uploader.upload([new File(["1"], "one.pdf"), failing]);
		await wrapper.get("[data-slot=sources-filter-attention]").trigger("click");

		mocks.uploadDocument.mockClear();
		mocks.uploadDocument.mockResolvedValueOnce(doc({ id: "d2", name: "two.pdf" }));
		await wrapper.get("[data-slot=upload-failed-retry]").trigger("click");
		await flushPromises();

		expect(mocks.uploadDocument.mock.calls).toEqual([["w1", failing]]);
		expect(wrapper.find("[data-slot=upload-failed-summary]").exists()).toBe(false);
		expect(wrapper.findAll("[data-slot=workspace-document]")).toHaveLength(2);
	});
});
