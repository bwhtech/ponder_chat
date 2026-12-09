// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";

const uiStubs = await vi.hoisted(async () => {
	const vue = await import("vue");
	const Button = vue.defineComponent({
		name: "Button",
		props: { label: String, variant: String, theme: String, disabled: Boolean },
		emits: ["click"],
		setup: (props, { slots, emit, attrs }) => () =>
			vue.h(
				"button",
				{
					...attrs,
					type: "button",
					disabled: props.disabled,
					"data-label": props.label,
					onClick: (event: MouseEvent) => emit("click", event),
				},
				[slots.icon?.(), slots.default?.() ?? props.label ?? ""],
			),
	});
	return { Button };
});

vi.mock("frappe-ui", () => uiStubs);

import DialogFrame from "./DialogFrame.vue";
import DialogPlaceholder from "./DialogPlaceholder.vue";
import { pendingDialog, type PendingDialog } from "./dialogs";

describe("DialogFrame", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
		document.body.innerHTML = "";
		delete document.documentElement.dataset.dialogHandoff;
	});

	it("teleports to body, closes on Escape or backdrop click, and restores focus", () => {
		const trigger = document.createElement("button");
		document.body.appendChild(trigger);
		trigger.focus();

		const wrapper = mount(DialogFrame, {
			props: { label: "Confirm action", size: "max-w-md" },
			slots: { default: "<p>Inner body</p>" },
			attachTo: document.body,
		});

		const dialog = document.body.querySelector<HTMLElement>("[role='dialog']");
		expect(dialog?.getAttribute("aria-label")).toBe("Confirm action");
		expect(document.activeElement).toBe(dialog);

		// Non-Escape key does nothing.
		window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true }));
		expect(wrapper.emitted("close")).toBeUndefined();

		// Already prevented Escape does nothing.
		const prevented = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
		prevented.preventDefault();
		window.dispatchEvent(prevented);
		expect(wrapper.emitted("close")).toBeUndefined();

		// Backdrop click emits close.
		document.body.querySelector<HTMLElement>(".dialog-scroll-container")?.click();
		expect(wrapper.emitted("close")).toHaveLength(1);

		// Escape emits close.
		window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
		expect(wrapper.emitted("close")).toHaveLength(2);

		// Unmounting after closing restores focus and does not mark handoff.
		wrapper.unmount();
		expect(document.activeElement).toBe(trigger);
		expect("dialogHandoff" in document.documentElement.dataset).toBe(false);
	});

	it("sets and clears dialogHandoff when unmounted without closing", () => {
		const wrapper = mount(DialogFrame, {
			props: { label: "Loading dialog", size: "max-w-sm" },
			attachTo: document.body,
		});
		wrapper.unmount();
		expect(document.documentElement.dataset.dialogHandoff).toBe("");
		vi.advanceTimersByTime(300);
		expect("dialogHandoff" in document.documentElement.dataset).toBe(false);
	});
});

describe("DialogPlaceholder", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		pendingDialog.value = null;
	});

	afterEach(() => {
		vi.useRealTimers();
		pendingDialog.value = null;
		document.body.innerHTML = "";
	});

	it("waits 100ms before showing and clears timer on unmount", async () => {
		const request: PendingDialog = {
			kind: "danger",
			args: { title: "Delete item?", message: "Cannot be undone." },
		};
		const wrapper = mount(DialogPlaceholder, { props: { request }, attachTo: document.body });
		vi.advanceTimersByTime(50);
		await nextTick();
		expect(document.body.querySelector("[role='dialog']")).toBeNull();

		wrapper.unmount();
		vi.advanceTimersByTime(100);
		await nextTick();
		expect(document.body.querySelector("[role='dialog']")).toBeNull();
	});

	it("renders danger dialog and cancels pending dialog on close or cancel", async () => {
		const onCancel = vi.fn();
		const request: PendingDialog = {
			kind: "danger",
			args: { title: "Delete thread?", message: "Gone forever.", onCancel },
		};
		pendingDialog.value = request;
		const wrapper = mount(DialogPlaceholder, { props: { request }, attachTo: document.body });
		vi.advanceTimersByTime(100);
		await nextTick();

		const dialog = document.body.querySelector<HTMLElement>("[role='dialog']");
		expect(dialog?.textContent).toContain("Delete thread?");
		expect(dialog?.textContent).toContain("Gone forever.");
		expect(dialog?.textContent).toContain("Delete");
		expect(dialog?.textContent).toContain("Cancel");

		dialog?.querySelector<HTMLButtonElement>("button[data-label='Close']")?.click();
		expect(pendingDialog.value).toBeNull();
		expect(onCancel).toHaveBeenCalledTimes(1);

		// Cancel button also cancels pending dialog.
		pendingDialog.value = request;
		dialog?.querySelector<HTMLButtonElement>("button[data-label='Cancel']")?.click();
		expect(pendingDialog.value).toBeNull();
		expect(onCancel).toHaveBeenCalledTimes(2);

		wrapper.unmount();
	});

	it("renders confirm dialog with custom actions, icon, theme, and non-dismissible state", async () => {
		const onCancel = vi.fn();
		const request: PendingDialog = {
			kind: "confirm",
			args: {
				title: "Heads up",
				message: "Please wait",
				theme: "amber",
				icon: "lucide-sparkles",
				size: "lg",
				dismissible: false,
				actions: [
					{ label: "First", onClick: vi.fn() },
					{ label: "Second", onClick: vi.fn() },
				],
				onCancel,
			},
		};
		pendingDialog.value = request;
		const wrapper = mount(DialogPlaceholder, { props: { request }, attachTo: document.body });
		vi.advanceTimersByTime(100);
		await nextTick();

		const dialog = document.body.querySelector<HTMLElement>("[role='dialog']");
		expect(dialog?.className).toContain("max-w-lg");
		expect(dialog?.querySelector(".lucide-sparkles")).not.toBeNull();
		expect(dialog?.textContent).toContain("First");
		expect(dialog?.textContent).toContain("Second");

		// Escape does not cancel when dismissible is false.
		window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
		expect(pendingDialog.value).toBe(request);
		expect(onCancel).not.toHaveBeenCalled();

		wrapper.unmount();
	});

	it("renders prompt dialog fields (text, textarea, checkbox) and fallback defaults", async () => {
		const request: PendingDialog = {
			kind: "prompt",
			args: {
				title: undefined,
				message: "Fill details",
				size: "unknown" as unknown as "md",
				fields: [
					{ name: "name", label: "Name", required: true, defaultValue: "Alice" },
					{ name: "notes", label: "Notes", type: "textarea", defaultValue: "Line 1" },
					{ name: "emptyArea", type: "textarea" },
					{ name: "flag", label: "Enabled", type: "checkbox", defaultValue: true },
					{ name: "plain" },
				],
				onConfirm: () => {},
			},
		};
		const wrapper = mount(DialogPlaceholder, { props: { request }, attachTo: document.body });
		vi.advanceTimersByTime(100);
		await nextTick();

		const dialog = document.body.querySelector<HTMLElement>("[role='dialog']");
		expect(dialog?.getAttribute("aria-label")).toBe("Dialog");
		expect(dialog?.className).toContain("max-w-md");
		expect(dialog?.textContent).toContain("Fill details");
		expect(dialog?.textContent).toContain("Name*");
		expect(dialog?.textContent).toContain("Alice");
		expect(dialog?.textContent).toContain("Line 1");
		expect(dialog?.textContent).toContain("Submit");

		wrapper.unmount();
	});

	it("renders confirm dialog without custom theme using default icon look", async () => {
		const request: PendingDialog = {
			kind: "confirm",
			args: { title: "Plain confirm", icon: "lucide-check", confirmLabel: "Yes", cancelLabel: "No" },
		};
		const wrapper = mount(DialogPlaceholder, { props: { request }, attachTo: document.body });
		vi.advanceTimersByTime(100);
		await nextTick();

		const dialog = document.body.querySelector<HTMLElement>("[role='dialog']");
		expect(dialog?.textContent).toContain("Plain confirm");
		expect(dialog?.textContent).toContain("Yes");
		expect(dialog?.textContent).toContain("No");
		expect(dialog?.querySelector(".bg-surface-gray-2")).not.toBeNull();

		wrapper.unmount();
	});
});
