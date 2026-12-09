// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import CreditBar from "./CreditBar.vue";
import StatusBadge from "./StatusBadge.vue";

vi.mock("frappe-ui", async () => {
	const { defineComponent, h } = await import("vue");
	return {
		Progress: defineComponent({
			props: { value: Number },
			setup: (props) => () => h("progress", { value: props.value, max: 100 }),
		}),
		Badge: defineComponent({
			props: { label: String, theme: String },
			setup: (props) => () => h("mark", { "data-theme": props.theme }, props.label),
		}),
	};
});
vi.mock("../lib/format", () => ({ credits: (amount: number) => String(amount) }));

function bar(used: number, limit: number) {
	const wrapper = mount(CreditBar, { props: { used, limit } });
	const progress = wrapper.get("progress");
	return { used: wrapper.get("span").classes(), text: wrapper.text(), value: Number(progress.attributes("value")), bar: progress.classes().join(" ") };
}

describe("CreditBar", () => {
	it("shows credits used against the limit, in gray while there is room", () => {
		const shown = bar(20, 100);
		expect(shown.text).toBe("20 / 100");
		expect(shown.value).toBe(20);
		expect(shown.used).toContain("text-ink-gray-8");
		expect(shown.bar).toContain("bg-surface-gray-6");
	});

	it("turns amber from 80% used", () => {
		const shown = bar(80, 100);
		expect(shown.used).toContain("text-ink-amber-6");
		expect(shown.bar).toContain("bg-surface-amber-5");
	});

	it("turns red when the limit is reached, and stops at 100%", () => {
		const shown = bar(150, 100);
		expect(shown.used).toContain("text-ink-red-6");
		expect(shown.value).toBe(100);
		expect(shown.bar).toContain("bg-surface-red-5");
	});

	it("is full with a limit of 0, and empty with nothing used of nothing allowed", () => {
		expect(bar(5, 0).value).toBe(100);
		expect(bar(0, 0).value).toBe(100);
		expect(bar(-1, 0).value).toBe(0);
	});
});

describe("StatusBadge", () => {
	it.each([
		["active", "Active", "green"],
		["invited", "Invited", "blue"],
		["banned", "Banned", "red"],
	] as const)("shows %s as %s in %s", (status, label, theme) => {
		const badge = mount(StatusBadge, { props: { status } }).get("mark");
		expect(badge.text()).toBe(label);
		expect(badge.attributes("data-theme")).toBe(theme);
	});
});
