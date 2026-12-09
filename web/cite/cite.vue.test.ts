// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick, ref } from "vue";
import { CITATION_MAX_COMMENT, type Citation } from "./citations";
import type { PendingCite } from "./selection";

// frappe-ui ships its TypeScript sources, which the test runner cannot load: stand-ins render their slots.
const stubs = await vi.hoisted(async () => {
	const vue = await import("vue");
	const Button = vue.defineComponent({
		name: "Button",
		inheritAttrs: false,
		props: { disabled: Boolean },
		emits: ["click"],
		setup: (props, { slots, emit }) => () =>
			vue.h("button", { type: "button", "data-stub": "Button", disabled: props.disabled, onClick: () => emit("click") }, slots.default?.()),
	});
	// The trigger, the content with a `close` that the test can watch, and a button that closes it from outside.
	const Popover = vue.defineComponent({
		name: "Popover",
		props: { open: { type: Boolean, default: undefined } },
		emits: ["update:open"],
		setup: (props, { slots, emit }) => {
			const close = () => emit("update:open", false);
			return () =>
				vue.h("div", { "data-stub": "Popover", "data-open": String(props.open) }, [
					slots.trigger?.(),
					vue.h("button", { type: "button", "data-outside": "", onClick: close }),
					vue.h("button", { type: "button", "data-reopen": "", onClick: () => emit("update:open", true) }),
					slots.default?.({ close }),
				]);
		},
	});
	return { Button, Popover };
});

const selection = vi.hoisted(() => ({ dismiss: vi.fn<() => void>() }));
const pendingRef = ref<PendingCite | null>(null);

vi.mock("frappe-ui", () => ({ Button: stubs.Button, Popover: stubs.Popover }));
vi.mock("./selection", () => ({
	useCiteSelection: () => ({ pending: pendingRef, dismiss: selection.dismiss }),
}));

import CitationChip from "./CitationChip.vue";
import CiteButton from "./CiteButton.vue";
import CiteSelection from "./CiteSelection.vue";
import CommentEditor from "./CommentEditor.vue";

const citation: Citation = { messageId: "m1", text: "The quoted words", start: 0, end: 16, prefix: "", suffix: "" };

afterEach(() => {
	document.body.innerHTML = "";
});

describe("CommentEditor", () => {
	it("saves on Enter, sends on Cmd/Ctrl+Enter, cancels on Escape, and ignores composing keys", async () => {
		const wrapper = mount(CommentEditor, { props: { comment: "Hi" }, attachTo: document.body });
		const field = wrapper.get("textarea");
		expect(document.activeElement).toBe(field.element);
		await field.setValue("A note");
		expect(wrapper.emitted("update:draft")?.at(-1)).toEqual(["A note"]);

		await field.trigger("keydown", { key: "Enter", isComposing: true });
		await field.trigger("keydown", { key: "Enter", keyCode: 229 });
		await field.trigger("keydown", { key: "Enter", shiftKey: true });
		await field.trigger("keydown", { key: "a" });
		expect(wrapper.emitted("save")).toBeUndefined();

		await field.trigger("keydown", { key: "Enter" });
		expect(wrapper.emitted("save")).toEqual([["A note"]]);
		await field.trigger("keydown", { key: "Enter", metaKey: true });
		await field.trigger("keydown", { key: "Enter", ctrlKey: true });
		expect(wrapper.emitted("send")).toEqual([["A note"], ["A note"]]);
		await field.trigger("keydown", { key: "Escape" });
		expect(wrapper.emitted("cancel")).toHaveLength(1);

		const [cancel, save] = wrapper.findAll("[data-stub=Button]");
		await cancel?.trigger("click");
		await save?.trigger("click");
		expect(wrapper.emitted("cancel")).toHaveLength(2);
		expect(wrapper.emitted("save")).toHaveLength(2);
		wrapper.unmount();
	});

	it("will not save a comment that is too long, and says so", async () => {
		const wrapper = mount(CommentEditor);
		await wrapper.get("textarea").setValue("x".repeat(CITATION_MAX_COMMENT + 1));
		expect(wrapper.get("[role=status]").text()).toContain("Comments can have up to");
		expect(wrapper.get("textarea").attributes("aria-invalid")).toBe("true");
		await wrapper.get("textarea").trigger("keydown", { key: "Enter" });
		expect(wrapper.emitted("save")).toBeUndefined();
		expect(wrapper.findAll("[data-stub=Button]")[1]?.attributes("disabled")).toBeDefined();
	});
});

describe("CitationChip in the composer", () => {
	function chip(props: { editing?: boolean; comment?: string } = {}) {
		return mount(CitationChip, {
			props: { citation: { ...citation, comment: props.comment }, composer: true, editing: props.editing, anchor: null },
		});
	}

	it("reveals, edits and removes from its buttons", async () => {
		const wrapper = chip();
		const buttons = wrapper.get("[data-slot=citation-chip]").findAll("button");
		expect(buttons[1]?.attributes("aria-label")).toBe("Add a comment");
		await buttons[0]?.trigger("click");
		await buttons[1]?.trigger("click");
		await buttons[2]?.trigger("click");
		expect(wrapper.emitted("reveal")).toHaveLength(1);
		expect(wrapper.emitted("edit")).toHaveLength(1);
		expect(wrapper.emitted("remove")).toHaveLength(1);
		// Closing while not editing does nothing.
		await wrapper.get("[data-outside]").trigger("click");
		expect(wrapper.emitted("cancel")).toBeUndefined();
		expect(chip({ comment: "Note" }).findAll("button")[1]?.attributes("aria-label")).toBe("Edit the comment");
	});

	it("hands on the editor's save, send and cancel", async () => {
		const wrapper = chip({ editing: true, comment: "Old" });
		const editor = wrapper.getComponent(CommentEditor);
		editor.vm.$emit("save", "New");
		editor.vm.$emit("send", "Sent");
		editor.vm.$emit("cancel");
		expect(wrapper.emitted("save")).toEqual([["New"]]);
		expect(wrapper.emitted("send")).toEqual([["Sent"]]);
		expect(wrapper.emitted("cancel")).toHaveLength(1);
	});

	it("saves a changed draft on a click away, and counts an unchanged one as Cancel", async () => {
		const wrapper = chip({ editing: true, comment: "Old" });
		// Opening does nothing.
		await wrapper.get("[data-reopen]").trigger("click");
		await wrapper.get("[data-outside]").trigger("click");
		expect(wrapper.emitted("cancel")).toHaveLength(1);

		await wrapper.get("textarea").setValue(" Old ");
		await wrapper.get("[data-outside]").trigger("click");
		expect(wrapper.emitted("cancel")).toHaveLength(2);

		await wrapper.get("textarea").setValue("Changed");
		await wrapper.get("[data-outside]").trigger("click");
		expect(wrapper.emitted("save")).toEqual([["Changed"]]);

		// Too long: the editor stays open.
		await wrapper.get("textarea").setValue("x".repeat(CITATION_MAX_COMMENT + 1));
		await wrapper.get("[data-outside]").trigger("click");
		expect(wrapper.emitted("save")).toHaveLength(1);
		expect(wrapper.emitted("cancel")).toHaveLength(2);
	});

	it("saves an empty draft when a comment had none", async () => {
		const wrapper = chip({ editing: true });
		await wrapper.get("textarea").setValue("First");
		await wrapper.get("[data-outside]").trigger("click");
		expect(wrapper.emitted("save")).toEqual([["First"]]);
	});
});

describe("CitationChip on a sent message", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
			callback(0);
			return 0;
		});
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it("shows the quote and comment, and goes to the source once focus comes back", async () => {
		const wrapper = mount(CitationChip, { props: { citation: { ...citation, comment: "Mine" } }, attachTo: document.body });
		const card = wrapper.get("[data-slot=citation-card]");
		expect(card.text()).toContain("The quoted words");
		expect(card.text()).toContain("Mine");
		await card.get("[data-stub=Button]").trigger("click");
		expect(wrapper.emitted("reveal")).toBeUndefined();
		document.dispatchEvent(new FocusEvent("focusin"));
		expect(wrapper.emitted("reveal")).toHaveLength(1);
		// The fallback timer does not reveal twice.
		vi.advanceTimersByTime(500);
		expect(wrapper.emitted("reveal")).toHaveLength(1);
		wrapper.unmount();
	});

	it("goes to the source after 400 ms when focus does not move", async () => {
		const wrapper = mount(CitationChip, { props: { citation } });
		expect(wrapper.find("[data-slot=citation-card] p").exists()).toBe(false);
		await wrapper.get("[data-slot=citation-card] [data-stub=Button]").trigger("click");
		vi.advanceTimersByTime(400);
		expect(wrapper.emitted("reveal")).toHaveLength(1);
	});
});

describe("CiteSelection and CiteButton", () => {
	function pending(tooLong: boolean): PendingCite {
		return { citation, range: document.createRange(), x: 10, y: 20, tooLong };
	}

	it("cites the selection, and not one that is too long", async () => {
		const removeAllRanges = vi.fn<() => void>();
		vi.spyOn(document, "getSelection").mockReturnValue({ removeAllRanges } as unknown as Selection);
		pendingRef.value = null;
		const wrapper = mount(CiteSelection, { props: { area: null } });
		expect(document.body.querySelector("[data-cite-button]")).toBeNull();

		pendingRef.value = pending(true);
		await nextTick();
		const tooLong = document.body.querySelector<HTMLButtonElement>("[data-cite-button]");
		expect(tooLong?.textContent).toContain("Shorten selection");
		expect(tooLong?.style.left).toBe("10px");
		wrapper.findComponent(CiteButton).vm.$emit("cite");
		expect(wrapper.emitted("cite")).toBeUndefined();

		pendingRef.value = pending(false);
		await flushPromises();
		const button = document.body.querySelector<HTMLButtonElement>("[data-cite-button]");
		expect(button?.getAttribute("aria-label")).toBe("Quote the selection in your message");
		button?.click();
		expect(removeAllRanges).toHaveBeenCalled();
		expect(selection.dismiss).toHaveBeenCalled();
		expect(wrapper.emitted("cite")?.[0]?.[0]).toMatchObject({ x: 10, y: 20 });

		// Nothing to cite once the selection is gone.
		pendingRef.value = null;
		await nextTick();
		expect(wrapper.findComponent(CiteButton).exists()).toBe(false);
		wrapper.unmount();
		vi.restoreAllMocks();
	});
});
