// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, type Component } from "vue";

const { triggerActionMock, streamingRef, listeners, storeState, openuiMock, makeStub } = vi.hoisted(() => {
	const trigger = vi.fn();
	const listenersSet = new Set<() => void>();
	const stateMap = new Map<string, unknown>();
	const openui = {
		store: {
			subscribe: (fn: () => void) => {
				listenersSet.add(fn);
				return () => listenersSet.delete(fn);
			},
			get: (key: string) => stateMap.get(key),
			set: (key: string, value: unknown) => {
				stateMap.set(key, value);
				for (const fn of listenersSet) fn();
			},
		},
		evaluationContext: {},
	};
	return {
		triggerActionMock: trigger,
		streamingRef: { value: false },
		listeners: listenersSet,
		storeState: stateMap,
		openuiMock: openui,
		makeStub: async (name: string) => {
			const vue = await import("vue");
			return vue.defineComponent({
				name,
				inheritAttrs: false,
				setup(_, { attrs, slots }) {
					return () =>
						vue.h(
							"div",
							{
								"data-stub": name,
								"data-props": JSON.stringify(attrs),
								onClick: typeof attrs.onClick === "function" ? attrs.onClick : undefined,
							},
							slots.default ? slots.default() : [],
						);
				},
			});
		},
	};
});

vi.mock("@openuidev/vue-lang", () => ({
	useTriggerAction: () => triggerActionMock,
	useIsStreaming: () => streamingRef,
	useOpenUI: () => openuiMock,
}));

vi.mock("frappe-ui", async () => {
	const vue = await import("vue");
	return {
		Alert: await makeStub("Alert"),
		Badge: await makeStub("Badge"),
		Button: await makeStub("Button"),
		TabButtons: vue.defineComponent({
			name: "TabButtons",
			inheritAttrs: false,
			setup(_, { attrs }) {
				return () =>
					vue.h("button", {
						"data-stub": "TabButtons",
						"data-value": String(attrs.modelValue ?? ""),
						"data-options": JSON.stringify(attrs.options ?? []),
						onClick: () => {
							const update = attrs["onUpdate:modelValue"] as ((value: unknown) => void) | undefined;
							if (typeof update === "function") update("B");
						},
					});
			},
		}),
	};
});

vi.mock("frappe-ui/charts", async () => ({
	BarChart: await makeStub("BarChart"),
	DonutChart: await makeStub("DonutChart"),
	LineChart: await makeStub("LineChart"),
	NumberCard: await makeStub("NumberCard"),
}));

vi.mock("frappe-ui/list", async () => ({
	List: await makeStub("List"),
	ListCell: await makeStub("ListCell"),
	ListHeader: await makeStub("ListHeader"),
	ListHeaderCell: await makeStub("ListHeaderCell"),
	ListRow: await makeStub("ListRow"),
}));

import { genuiVueLibrary } from "./components";

type ComponentEntry = { component: unknown };
const componentsMap = genuiVueLibrary.components as Record<string, ComponentEntry>;
const renderNode = (node: unknown) => (Array.isArray(node) ? node.map((n, i) => h("span", { key: i }, String(n))) : h("span", String(node ?? "")));

function mountGenui(name: string, props: Record<string, unknown>) {
	const Comp = componentsMap[name]!.component as Component;
	return mount(Comp, { props: { props, renderNode } });
}

beforeEach(() => {
	triggerActionMock.mockReset();
	streamingRef.value = false;
	listeners.clear();
	storeState.clear();
	vi.stubGlobal("matchMedia", () => ({ matches: false }));
});

describe("web/genui/components", () => {
	it("renders layout, text, badge, alert, buttons, and col renderers with defaults and values", () => {
		const stack = mountGenui("Stack", { children: ["one", "two"] });
		expect(stack.text()).toContain("one");

		const row = mountGenui("Row", { children: ["card"] });
		expect(row.attributes("data-slot")).toBe("dashboard");

		expect(mountGenui("Heading", { text: "Title" }).text()).toBe("Title");
		expect(mountGenui("Heading", {}).text()).toBe("");

		expect(mountGenui("Text", { text: "Body" }).text()).toBe("Body");
		expect(mountGenui("Text", {}).text()).toBe("");

		const badge1 = mountGenui("Badge", { label: 42, theme: "green", variant: "solid" });
		expect(badge1.attributes("data-props")).toContain('"label":"42"');
		const badge2 = mountGenui("Badge", {});
		expect(badge2.attributes("data-props")).toContain('"label":""');

		const alert1 = mountGenui("Alert", { title: "Warn", description: "Careful", theme: "red" });
		expect(alert1.attributes("data-props")).toContain('"title":"Warn"');
		const alert2 = mountGenui("Alert", {});
		expect(alert2.attributes("data-props")).toContain('"title":""');

		const buttons = mountGenui("Buttons", { buttons: ["btn"] });
		expect(buttons.text()).toContain("btn");

		// Col renders nothing
		const col = mountGenui("Col", { label: "Name", key: "name" });
		expect(col.html()).toBe("");
	});

	it("renders Button and triggers action on click while respecting streaming state", async () => {
		streamingRef.value = true;
		const btn = mountGenui("Button", { label: "Ask", action: { type: "to_assistant" }, variant: "solid", theme: "blue" });
		expect(btn.attributes("data-props")).toContain('"disabled":true');

		await btn.trigger("click");
		expect(triggerActionMock).toHaveBeenCalledWith("Ask", undefined, { type: "to_assistant" });

		const emptyBtn = mountGenui("Button", {});
		await emptyBtn.trigger("click");
		expect(triggerActionMock).toHaveBeenLastCalledWith("", undefined, undefined);
	});

	it("renders TabButtons with local fallback state, store subscription, and empty options", async () => {
		const emptyTabs = mountGenui("TabButtons", { options: [] });
		expect(emptyTabs.html()).toBe("");
		emptyTabs.unmount();

		const tabs = mountGenui("TabButtons", { options: ["A", "B", null] });
		expect(tabs.attributes("data-value")).toBe("A");

		await tabs.trigger("click");
		expect(tabs.attributes("data-value")).toBe("B");

		// Triggering a store notification updates computed version
		openuiMock.store.set("x", 1);
		expect(tabs.attributes("data-value")).toBe("B");
		tabs.unmount();
		expect(listeners.size).toBe(0);
	});

	it("renders NumberCard, BarChart, LineChart, and DonutChart with normal and reduced motion", () => {
		const nc1 = mountGenui("NumberCard", { title: "Users", value: 1200, prefix: "$", suffix: "/mo", delta: 5 });
		expect(nc1.attributes("data-props")).toContain('"delta":5');
		const nc2 = mountGenui("NumberCard", {});
		expect(nc2.attributes("data-props")).toContain('"value":null');

		const bar = mountGenui("BarChart", {
			data: [{ x: "Jan", y: 10 }],
			x: "x",
			y: "y",
			title: "Sales",
			stacked: true,
			horizontal: false,
		});
		expect(bar.find('[data-stub="BarChart"]').attributes("data-props")).toContain('"animationDuration":250');

		vi.stubGlobal("matchMedia", () => ({ matches: true }));
		const line = mountGenui("LineChart", { data: "not-an-array" });
		expect(line.find('[data-stub="LineChart"]').attributes("data-props")).toContain('"animation":false');

		const donut1 = mountGenui("DonutChart", { data: [{ cat: "A", val: 5 }], category: "cat", value: "val", title: "Mix" });
		expect(donut1.find('[data-stub="DonutChart"]').attributes("data-props")).toContain('"category":"cat"');
		const donut2 = mountGenui("DonutChart", {});
		expect(donut2.find('[data-stub="DonutChart"]').attributes("data-props")).toContain('"data":[]');
	});

	it("renders List, ListRow, and Table across all cell formats", () => {
		const list = mountGenui("List", { rows: ["r1"] });
		expect(list.text()).toContain("r1");

		const rowWithDesc = mountGenui("ListRow", { title: "Item", description: "Detail", aside: "Right" });
		expect(rowWithDesc.text()).toContain("Item");
		expect(rowWithDesc.text()).toContain("Detail");
		expect(rowWithDesc.text()).toContain("Right");

		const rowNoDesc = mountGenui("ListRow", {});
		expect(rowNoDesc.text()).not.toContain("Detail");

		const table = mountGenui("Table", {
			title: "Metrics",
			currency: "USD",
			columns: [
				{ props: { label: "Name", key: "name", format: "text" } },
				{ props: { label: "Count", key: "count", format: "number" } },
				{ props: { label: "Spend", key: "spend", format: "currency" } },
				{ props: { label: "Rate", key: "rate", format: "percent" } },
				{ props: { label: "Date", key: "date", format: "date" } },
				{ props: { label: "Status", key: "status", format: "badge" } },
				{ props: {} },
			],
			data: [
				{ name: "Alpha", count: 1234, spend: 99.5, rate: 45, date: "2026-03-15", status: "Active" },
				{ name: "", count: "not-a-num", spend: null, rate: "", date: "invalid-date", status: "" },
			],
		});

		expect(table.text()).toContain("Metrics");
		expect(table.text()).toContain("Alpha");
		expect(table.text()).toContain("1,234");
		expect(table.text()).toContain("$99.50");
		expect(table.text()).toContain("45%");
		expect(table.text()).toContain("2026");
		expect(table.text()).toContain("—");
		expect(table.text()).toContain("not-a-num");
		expect(table.text()).toContain("invalid-date");
		expect(table.find('[data-stub="Badge"]').attributes("data-props")).toContain('"label":"Active"');

		// Table with empty columns/data and no title
		const emptyTable = mountGenui("Table", {});
		expect(emptyTable.find("h4").exists()).toBe(false);
	});
});
