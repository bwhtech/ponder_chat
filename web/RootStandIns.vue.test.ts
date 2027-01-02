// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";

const uiStubs = await vi.hoisted(async () => {
	const vue = await import("vue");
	const slotted = (name: string, tag = "div") =>
		vue.defineComponent({
			name,
			setup:
				(_, { slots }) =>
				() =>
					vue.h(tag, { "data-stub": name }, slots.default?.()),
		});
	const Button = vue.defineComponent({
		name: "Button",
		props: { variant: String, size: String, iconLeft: String, iconRight: String, label: String },
		emits: ["click"],
		setup:
			(props, { slots, emit, attrs }) =>
			() =>
				vue.h("button", { ...attrs, type: "button", onClick: (event: MouseEvent) => emit("click", event) }, slots.default?.() ?? props.label ?? ""),
	});
	const SidebarHeader = vue.defineComponent({
		name: "SidebarHeader",
		props: { title: String, subtitle: String, logo: Object, menuItems: Array },
		setup: (props) => () => vue.h("div", { "data-stub": "sidebar-header" }, props.subtitle ?? ""),
	});
	return {
		Button,
		Dropdown: slotted("Dropdown"),
		Sidebar: slotted("Sidebar", "aside"),
		SidebarHeader,
		SidebarItem: slotted("SidebarItem"),
		SidebarLabel: slotted("SidebarLabel"),
		Skeleton: slotted("Skeleton"),
		TextInput: slotted("TextInput"),
		ToastProvider: slotted("ToastProvider"),
		Tooltip: slotted("Tooltip", "span"),
	};
});

vi.mock("frappe-ui", () => uiStubs);

import BreadcrumbsStandIn from "./BreadcrumbsStandIn.vue";
import ChatsPanel from "./ChatsPanel.vue";
import CreditMeter from "./CreditMeter.vue";
import CreditRequestWatch from "./CreditRequestWatch.vue";
import ModelMenuPlaceholder from "./ModelMenuPlaceholder.vue";
import PageOpening from "./PageOpening.vue";
import ReplyFeedback from "./ReplyFeedback.vue";
import ToastsHost from "./ToastsHost.vue";
import { me, type Me } from "./account";
import { modelMenuAsked } from "./models";

describe("BreadcrumbsStandIn", () => {
	it("intercepts plain left-click and ignores modified or non-primary clicks", () => {
		const onClick = vi.fn();
		const wrapper = mount(BreadcrumbsStandIn, {
			props: {
				parent: { label: "Workspace", href: "/?w=ws", onClick },
				current: "Chat title",
			},
		});
		const link = wrapper.get("a");
		expect(link.attributes("href")).toBe("/?w=ws");
		expect(wrapper.text()).toContain("Workspace");
		expect(wrapper.text()).toContain("Chat title");

		// Plain left click prevents default and invokes onClick.
		const plain = new MouseEvent("click", { button: 0, bubbles: true, cancelable: true });
		link.element.dispatchEvent(plain);
		expect(plain.defaultPrevented).toBe(true);
		expect(onClick).toHaveBeenCalledTimes(1);

		// Middle click or modifier clicks do not prevent default or call onClick.
		for (const init of [{ button: 1 }, { button: 0, metaKey: true }, { button: 0, ctrlKey: true }, { button: 0, shiftKey: true }, { button: 0, altKey: true }]) {
			const ev = new MouseEvent("click", { ...init, bubbles: true, cancelable: true });
			link.element.dispatchEvent(ev);
			expect(ev.defaultPrevented).toBe(false);
		}
		expect(onClick).toHaveBeenCalledTimes(1);
	});
});

describe("ChatsPanel", () => {
	const sampleMe: Me = {
		user: { id: "u1", email: "alice@example.com", name: "Alice", role: "user", adminScope: null },
		credits: {
			used: 10,
			limit: 100,
			remaining: 90,
			extra: 0,
			resetsAt: new Date(Date.now() + 3600_000).toISOString(),
			request: null,
		},
		dashboards: { enabled: false, embedOrigin: null },
		mcp: { enabled: false, toolsets: [], toolCount: 0 },
	};

	const stubs = {
		ThreadList: {
			props: ["scroll", "highlight"],
			emits: ["select"],
			template: "<div data-stub='thread-list'><slot name='action' /><button data-emit='select' @click=\"$emit('select', 't1')\" /><slot /></div>",
		},
		WorkspaceRows: {
			props: ["highlight"],
			emits: ["select", "create"],
			template:
				"<div data-stub='workspace-rows'><button data-emit='ws-select' @click=\"$emit('select', 'ws1')\" /><button data-emit='ws-create' @click=\"$emit('create')\" /></div>",
		},
		CreditMeter: { props: ["credits"], template: "<div data-stub='credit-meter' />" },
	};

	afterEach(() => {
		me.value = undefined;
	});

	it("renders sidebar mode and forwards all events", async () => {
		me.value = sampleMe;
		const wrapper = mount(ChatsPanel, {
			props: { sheet: false, name: "Alice", menu: [], highlight: true, highlightWorkspace: false },
			global: { stubs },
		});

		await wrapper.get("[data-emit='select']").trigger("click");
		await wrapper.get("[data-emit='ws-select']").trigger("click");
		await wrapper.get("[data-emit='ws-create']").trigger("click");
		await wrapper
			.findAll("button")
			.find((b) => b.text().includes("New chat"))
			?.trigger("click");
		wrapper.get("[data-stub='credit-meter']").element.parentElement?.click();

		expect(wrapper.emitted("select")).toEqual([["t1"]]);
		expect(wrapper.emitted("selectWorkspace")).toEqual([["ws1"]]);
		expect(wrapper.emitted("newWorkspace")).toHaveLength(1);
		expect(wrapper.emitted("newChat")).toHaveLength(1);
		expect(wrapper.emitted("openUsage")).toHaveLength(1);
	});

	it("renders mobile sheet mode and forwards all events", async () => {
		me.value = sampleMe;
		const wrapper = mount(ChatsPanel, {
			props: { sheet: true, name: "Alice", menu: [], highlight: false, highlightWorkspace: true },
			global: { stubs },
		});

		await wrapper.get("[data-emit='select']").trigger("click");
		await wrapper.get("[data-emit='ws-select']").trigger("click");
		await wrapper.get("[data-emit='ws-create']").trigger("click");
		await wrapper
			.findAll("button")
			.find((b) => b.text().includes("New chat"))
			?.trigger("click");
		wrapper.get("[data-stub='credit-meter']").element.parentElement?.click();

		expect(wrapper.emitted("select")).toEqual([["t1"]]);
		expect(wrapper.emitted("selectWorkspace")).toEqual([["ws1"]]);
		expect(wrapper.emitted("newWorkspace")).toHaveLength(1);
		expect(wrapper.emitted("newChat")).toHaveLength(1);
		expect(wrapper.emitted("openUsage")).toHaveLength(1);
	});
});

describe("CreditMeter", () => {
	const resetsAt = new Date(Date.now() + 3600_000).toISOString();

	it("hides the refill line in compact mode while healthy and reveals it when low or empty", () => {
		const healthy = mount(CreditMeter, {
			props: { credits: { used: 10, limit: 100, remaining: 90, extra: 0, resetsAt, request: null }, compact: true },
		});
		expect(healthy.text()).toContain("90 credits left");
		expect(healthy.text()).not.toContain("Refills");
		expect(healthy.get("[data-slot='credit-meter']").attributes("title")).toContain("Refills");

		const low = mount(CreditMeter, {
			props: { credits: { used: 85, limit: 100, remaining: 15, extra: 0, resetsAt, request: null }, compact: true },
		});
		expect(low.text()).toContain("15 credits left");
		expect(low.text()).toContain("Refills");
		expect(low.get("[data-slot='credit-meter']").attributes("title")).toBeUndefined();

		const oneLeft = mount(CreditMeter, {
			props: { credits: { used: 99, limit: 100, remaining: 1, extra: 0, resetsAt, request: null }, compact: true },
		});
		expect(oneLeft.text()).toContain("1 credit left");

		const empty = mount(CreditMeter, {
			props: { credits: { used: 100, limit: 100, remaining: 0, extra: 0, resetsAt, request: null }, compact: true },
		});
		expect(empty.text()).toContain("Out of credits");
		expect(empty.text()).toContain("Refills");

		const full = mount(CreditMeter, {
			props: { credits: { used: 10, limit: 100, remaining: 90, extra: 0, resetsAt, request: null } },
		});
		expect(full.text()).toContain("Credits left");
		expect(full.text()).toContain("Refills");
	});
});

describe("ToastsHost", () => {
	const lift = () => document.documentElement.style.getPropertyValue("--toast-offset-bottom");

	afterEach(() => {
		vi.unstubAllGlobals();
		document.body.innerHTML = "";
	});

	it("lifts toasts over a message box in their corner, and leaves them down beside any other", () => {
		vi.stubGlobal("innerWidth", 1440);
		vi.stubGlobal("innerHeight", 900);
		const box = document.createElement("form");
		box.dataset.slot = "prompt-input";
		let rect = new DOMRect(508, 790, 680, 90);
		box.getBoundingClientRect = () => rect;
		document.body.append(box);

		const wrapper = mount(ToastsHost);
		// 8px over the box, less the 24px a toast keeps from the window's edge.
		expect(lift()).toBe("94px");

		// Clear of the corner, on a wide window; then high on the page, as a workspace's is.
		for (const elsewhere of [new DOMRect(200, 790, 680, 90), new DOMRect(508, 150, 680, 90)]) {
			rect = elsewhere;
			dispatchEvent(new Event("resize"));
			expect(lift()).toBe("");
		}
		wrapper.unmount();
	});
});

describe("CreditRequestWatch", () => {
	afterEach(() => {
		me.value = undefined;
	});

	it("mounts and unmounts the credit request watcher", () => {
		me.value = null;
		const wrapper = mount(CreditRequestWatch);
		expect(wrapper.html()).toBe("<!--v-if-->");
		wrapper.unmount();
	});
});

describe("ModelMenuPlaceholder", () => {
	afterEach(() => {
		modelMenuAsked.value = false;
	});

	it("displays active model name or fallback label and sets modelMenuAsked on click", async () => {
		modelMenuAsked.value = false;
		const models = [{ id: "auto", name: "Auto" }];
		const wrapper = mount(ModelMenuPlaceholder, {
			props: { models, modelValue: "auto" },
		});
		expect(wrapper.text()).toContain("Auto");
		expect(wrapper.get("button").attributes("aria-label")).toBe("Model: Auto");

		await wrapper.get("button").trigger("click");
		await nextTick();
		expect(modelMenuAsked.value).toBe(true);
		expect(wrapper.get("button").attributes("aria-label")).toBe("Model: Auto, opening");

		const empty = mount(ModelMenuPlaceholder, { props: { models: [] } });
		expect(empty.text()).toContain("Model");
		expect(empty.get("button").attributes("aria-label")).toBe("Model: none, opening");
	});
});

describe("PageOpening", () => {
	it("renders the loading status label", () => {
		const wrapper = mount(PageOpening, { props: { label: "Opening admin…" } });
		expect(wrapper.get("[role='status']").text()).toContain("Opening admin…");
	});
});

describe("ReplyFeedback", () => {
	it("emits up and down votes and reflects active state", async () => {
		const wrapper = mount(ReplyFeedback, { props: { rating: undefined } });
		const up = wrapper.get("[data-slot='feedback-up']");
		const down = wrapper.get("[data-slot='feedback-down']");
		expect(up.attributes("data-state")).toBe("inactive");
		expect(down.attributes("data-state")).toBe("inactive");

		await up.trigger("click");
		await down.trigger("click");
		expect(wrapper.emitted("vote")).toEqual([["up"], ["down"]]);

		await wrapper.setProps({ rating: "up" });
		expect(up.attributes("data-state")).toBe("active");
		expect(down.attributes("data-state")).toBe("inactive");

		await wrapper.setProps({ rating: "down" });
		expect(up.attributes("data-state")).toBe("inactive");
		expect(down.attributes("data-state")).toBe("active");
	});
});
