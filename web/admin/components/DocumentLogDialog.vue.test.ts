// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OrgDocument } from "../api";
import { nextTick, reactive } from "vue";
import DocumentLogDialog from "./DocumentLogDialog.vue";

type LogGet = { param: { id: string; doc: string } };

const mocks = vi.hoisted(() => ({
	get: vi.fn((_input: LogGet) => Promise.resolve<unknown>({ steps: [] })),
}));

vi.mock("frappe-ui", async () => {
	const { defineComponent, h } = await import("vue");
	const Dialog = defineComponent({
		props: { open: Boolean, title: String },
		emits: ["update:open"],
		setup(props, { emit, slots }) {
			// The dismiss button stands for Escape or a click outside.
			const dismiss = () => h("button", { type: "button", "data-dismiss": "", onClick: () => emit("update:open", false) });
			return () => (props.open ? h("section", { "data-title": props.title }, [slots.default?.(), dismiss()]) : null);
		},
	});
	const Button = defineComponent({
		props: { label: String },
		setup(props) {
			return () => h("button", { type: "button", "data-button": props.label }, props.label);
		},
	});
	const Skeleton = defineComponent({ setup: () => () => h("i", { "data-skeleton": "" }) });
	return { Button, Dialog, Skeleton };
});
vi.mock("../api", () => ({
	unwrap: (call: Promise<unknown>) => call,
	admin: { workspaces: { ":id": { documents: { ":doc": { log: { $get: mocks.get } } } } } },
}));
vi.mock("../lib/format", () => ({ money: (usd: number) => `$${usd.toFixed(2)}` }));

function document(fields: Partial<OrgDocument> = {}): OrgDocument {
	return {
		id: "d1",
		name: "Policy.pdf",
		mediaType: "application/pdf",
		size: 2048,
		status: "ready",
		error: null,
		createdAt: "2026-12-01T10:00:00.000Z",
		pages: 3,
		progress: null,
		costUsd: 0.25,
		...fields,
	};
}

const STEPS = [
	{ generation: 1, step: "uploaded", at: "2026-12-01T10:00:00.000Z", detail: { size: 2048, mediaType: "application/pdf", pages: 3 }, costUsd: null },
	{ generation: 1, step: "failed", at: "2026-12-01T10:01:00.000Z", detail: { error: "The PDF is locked." }, costUsd: 0.1 },
];

function mountDialog(doc: OrgDocument | null, open = true) {
	// Controlled, as by a parent's v-model: Close emits, and the test opens it with setProps.
	return mount(DocumentLogDialog, { props: { open, workspaceId: "w1", document: doc, "onUpdate:open": () => undefined } });
}

afterEach(() => {
	vi.resetAllMocks();
});

describe("DocumentLogDialog", () => {
	it("shows skeletons, then the steps, with the cost to index", async () => {
		let answer: (value: unknown) => void = () => undefined;
		mocks.get.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
		const wrapper = mountDialog(document());
		expect(wrapper.get("section").attributes("data-title")).toBe("Policy.pdf");
		expect(wrapper.text()).toContain("$0.25 to index");
		expect(wrapper.get('[aria-label="Loading the steps"]').findAll("li")).toHaveLength(4);
		expect(mocks.get).toHaveBeenCalledWith({ param: { id: "w1", doc: "d1" } });

		answer({ steps: STEPS });
		await flushPromises();
		const steps = wrapper.get('[data-slot="document-log-steps"]').findAll("li");
		expect(steps.map((step) => step.attributes("data-step"))).toEqual(["uploaded", "failed"]);
		expect(steps[1]!.text()).toContain("The PDF is locked.");
	});

	it("says when the log can't load, and tries again", async () => {
		mocks.get.mockRejectedValueOnce(new Error("The log could not load."));
		const wrapper = mountDialog(document({ costUsd: null, status: "failed" }));
		await flushPromises();
		expect(wrapper.get('[role="alert"]').text()).toContain("The log could not load.");
		expect(wrapper.text()).not.toContain("to index");
		expect(wrapper.get('[data-slot="document-progress"]').classes()).toContain("text-ink-red-6");

		mocks.get.mockResolvedValueOnce({ steps: STEPS });
		await wrapper.get('[data-button="Try again"]').trigger("click");
		await flushPromises();
		expect(wrapper.find('[role="alert"]').exists()).toBe(false);
		expect(wrapper.findAll('[data-slot="document-log-steps"] li')).toHaveLength(2);
	});

	it("reads the steps again in place while the document indexes, and keeps them on a failed reread", async () => {
		// The same document, changed in place as the page reads the report again.
		const doc = reactive(document({ status: "reading", progress: { fraction: 0.2, stage: null } }));
		mocks.get.mockResolvedValueOnce({ steps: STEPS.slice(0, 1) });
		const wrapper = mountDialog(doc);
		await flushPromises();

		mocks.get.mockResolvedValueOnce({ steps: STEPS });
		doc.progress = { fraction: 0.6, stage: null };
		await nextTick();
		expect(wrapper.find('[aria-label="Loading the steps"]').exists()).toBe(false);
		await flushPromises();
		expect(wrapper.findAll('[data-slot="document-log-steps"] li')).toHaveLength(2);

		mocks.get.mockRejectedValueOnce(new Error("Offline"));
		doc.status = "ready";
		await flushPromises();
		expect(mocks.get).toHaveBeenCalledTimes(3);
		expect(wrapper.find('[role="alert"]').exists()).toBe(false);
		expect(wrapper.findAll('[data-slot="document-log-steps"] li')).toHaveLength(2);
	});

	it("drops a slow answer for a document no longer open", async () => {
		let first: (value: unknown) => void = () => undefined;
		mocks.get.mockReturnValueOnce(new Promise((resolve) => (first = resolve)));
		mocks.get.mockResolvedValue({ steps: STEPS });
		const wrapper = mountDialog(document());
		await wrapper.setProps({ document: document({ id: "d2", name: "Other.pdf" }) });
		await flushPromises();
		first({ steps: [] });
		await flushPromises();
		expect(wrapper.findAll('[data-slot="document-log-steps"] li')).toHaveLength(2);
	});

	it("loads nothing while closed or without a document, and closes on Close", async () => {
		const wrapper = mountDialog(document(), false);
		expect(mocks.get).not.toHaveBeenCalled();
		const empty = mountDialog(null);
		expect(empty.get("section").attributes("data-title")).toBe("Document");
		expect(empty.find('[data-slot="document-log"]').exists()).toBe(false);
		expect(mocks.get).not.toHaveBeenCalled();

		await wrapper.setProps({ open: true });
		await flushPromises();
		await wrapper.get('[data-button="Close"]').trigger("click");
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
	});

	it("closes when the dialog is dismissed", async () => {
		const wrapper = mountDialog(document());
		await wrapper.get("[data-dismiss]").trigger("click");
		expect(wrapper.emitted("update:open")).toEqual([[false]]);
	});
});
