// @vitest-environment happy-dom
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceDashboard } from "./dashboards";

const stubs = await vi.hoisted(async () => {
	const vue = await import("vue");
	const Button = vue.defineComponent({
		name: "Button",
		props: { label: { type: String, default: "" }, disabled: Boolean },
		emits: ["click"],
		setup:
			(props, { slots, emit, attrs }) =>
			() =>
				vue.h("button", { ...attrs, type: "button", disabled: props.disabled, onClick: () => emit("click") }, [props.label, slots.default?.()]),
	});
	type Option = { label: string; onClick: () => void };
	const Dropdown = vue.defineComponent({
		name: "Dropdown",
		props: { options: { type: Array as () => (Option | { group: string; options: Option[] })[], default: () => [] } },
		setup:
			(props, { slots }) =>
			() =>
				vue.h("div", { "data-stub": "Dropdown" }, [
					slots.trigger?.(),
					...props.options
						.flatMap((each) => ("group" in each ? each.options : [each]))
						.map((option) => vue.h("button", { type: "button", "data-option": option.label, onClick: option.onClick }, option.label)),
				]),
	});
	/** The chat: which chat it is, and what each message tells the server about the Dashboard. */
	const ChatView = vue.defineComponent({
		name: "ChatView",
		props: { threadId: { type: String, required: true }, dashboardContext: { type: Object, default: null }, initialMessages: { type: Array, default: () => [] } },
		setup: (props) => () =>
			vue.h("section", {
				"data-stub": "ChatView",
				"data-thread": props.threadId,
				"data-context": JSON.stringify(props.dashboardContext),
				"data-messages": props.initialMessages.length,
			}),
	});
	return { Button, Dropdown, ChatView };
});

const mocks = await vi.hoisted(async () => {
	const { ref } = await import("vue");
	return {
		chats: ref<{ id: string; title: string }[]>([]),
		threadForDrawer: vi.fn<(id: string) => Promise<{ messages: unknown[]; running: boolean; failed?: boolean } | undefined>>(),
		openThread: vi.fn<(id: string) => Promise<void>>(),
	};
});

vi.mock("frappe-ui", () => ({ Button: stubs.Button, Dropdown: stubs.Dropdown }));
vi.mock("../ChatView.vue", () => ({ default: stubs.ChatView }));
vi.mock("../ThreadSkeleton.vue", async () => {
	const { defineComponent, h } = await import("vue");
	return { default: defineComponent({ setup: () => () => h("div", { "data-stub": "ThreadSkeleton" }) }) };
});
vi.mock("../account", () => ({ refreshCredits: () => Promise.resolve() }));
vi.mock("../toasts", () => ({ toast: { error: vi.fn<(message: string) => void>() } }));
vi.mock("../threads", () => ({
	useThreads: () => ({ refresh: () => Promise.resolve(), open: (id: string) => mocks.openThread(id) }),
	useWorkspaceThreads: () => ({ chats: mocks.chats }),
	threadForDrawer: (id: string) => mocks.threadForDrawer(id),
}));
// The side panel as the drawer shows it: what it shows, and Back to chat.
vi.mock("../side-panel/SidePanel.vue", async () => {
	const { defineComponent, h } = await import("vue");
	const panel = await import("../side-panel/panel");
	return {
		__esModule: true,
		default: defineComponent({
			props: { embedded: Boolean },
			setup: (props) => () =>
				h("div", { "data-stub": "SidePanel", "data-embedded": String(props.embedded) }, [
					panel.panelItem.value?.key,
					h("button", { type: "button", "data-slot": "drawer-preview-back", onClick: panel.closePanel }, "Back to chat"),
				]),
		}),
	};
});

import { panelInDrawer, panelItem, viewFile } from "../side-panel/panel";
import DashboardChatDrawer from "./DashboardChatDrawer.vue";

const dashboard = { id: "d1", slug: "sales", title: "Sales", connectorName: "ERP", frappeOrigin: "https://erp.example.test", path: "/app" } as WorkspaceDashboard;

let wrapper: VueWrapper | undefined;
function open(currentPath: string | null = "/app/sales-invoice") {
	wrapper = mount(DashboardChatDrawer, { props: { workspace: { id: "w1", name: "Eng" }, dashboard, currentPath }, attachTo: document.body });
	return wrapper;
}
const chat = (drawer: VueWrapper) => drawer.get("[data-stub=ChatView]");
const context = (drawer: VueWrapper): unknown => JSON.parse(chat(drawer).attributes("data-context") ?? "null");

beforeEach(() => {
	mocks.chats.value = [{ id: "c1", title: "Overdue invoices" }];
});

afterEach(() => {
	wrapper?.unmount();
	wrapper = undefined;
	vi.clearAllMocks();
});

describe("the chat beside a Dashboard", () => {
	it("starts on a new chat that tells each message which Dashboard and page the person sees", async () => {
		const drawer = open();
		expect(drawer.get("[data-slot=dashboard-chat-drawer]").attributes("aria-label")).toBe("Chat about Sales");
		expect(drawer.get("[data-slot=dashboard-chat-context]").text()).toBe("Viewing: Sales");
		expect(drawer.get("[data-slot=dashboard-chat-switcher]").text()).toContain("New chat");
		expect(context(drawer)).toEqual({ dashboardId: "d1", currentPath: "/app/sales-invoice" });
		// A chat not saved yet has no page of its own, and is already new.
		expect(drawer.find("[data-slot=dashboard-chat-open-full]").exists()).toBe(false);
		expect(drawer.get("[data-slot=dashboard-chat-new]").attributes("disabled")).toBeDefined();

		await drawer.setProps({ currentPath: "/app/item/ITEM-1" });
		expect(context(drawer)).toEqual({ dashboardId: "d1", currentPath: "/app/item/ITEM-1" });
		await drawer.setProps({ currentPath: null });
		expect(context(drawer)).toEqual({ dashboardId: "d1" });
	});

	it("opens one of the workspace's chats, takes it to its own page, and starts anew", async () => {
		mocks.threadForDrawer.mockResolvedValue({ messages: [{ id: "m1" }, { id: "m2" }], running: false });
		mocks.openThread.mockResolvedValue(undefined);
		const drawer = open();
		const first = chat(drawer).attributes("data-thread");

		await drawer.get("[data-option='Overdue invoices']").trigger("click");
		await flushPromises();
		expect(chat(drawer).attributes("data-thread")).toBe("c1");
		expect(chat(drawer).attributes("data-messages")).toBe("2");
		expect(drawer.get("[data-slot=dashboard-chat-switcher]").text()).toContain("Overdue invoices");

		const full = drawer.get("[data-slot=dashboard-chat-open-full]");
		expect(full.attributes("href")).toBe("/?t=c1");
		await full.trigger("click", { button: 0 });
		expect(mocks.openThread).toHaveBeenCalledWith("c1");

		await drawer.get("[data-slot=dashboard-chat-new]").trigger("click");
		expect(chat(drawer).attributes("data-thread")).not.toBe("c1");
		expect(chat(drawer).attributes("data-thread")).not.toBe(first);
		expect(drawer.get("[data-slot=dashboard-chat-switcher]").text()).toContain("New chat");
	});

	it("shows what the chat opens over the chat, keeps the chat running under it, and goes back to it", async () => {
		const drawer = open();
		expect(panelInDrawer.value).toBe(true);

		viewFile({ url: "/files/report.pdf", name: "report.pdf", mediaType: "application/pdf" });
		await flushPromises();
		const preview = drawer.get("[data-slot=dashboard-chat-preview]");
		expect(preview.get("[data-stub=SidePanel]").attributes("data-embedded")).toBe("true");
		expect(preview.text()).toContain("file:/files/report.pdf");
		// The chat stays mounted under the preview, out of reach.
		expect(chat(drawer).element.parentElement?.hasAttribute("inert")).toBe(true);

		await drawer.get("[data-slot=drawer-preview-back]").trigger("click");
		expect(panelItem.value).toBeNull();
		expect(drawer.find("[data-slot=dashboard-chat-preview]").exists()).toBe(false);
		expect(chat(drawer).element.parentElement?.hasAttribute("inert")).toBe(false);
	});

	it("closes what it showed, and gives the side panel back to the page, when it closes", async () => {
		const drawer = open();
		viewFile({ url: "/files/report.pdf", name: "report.pdf", mediaType: "application/pdf" });
		await drawer.get("[data-slot=dashboard-chat-close]").trigger("click");
		expect(drawer.emitted("close")).toHaveLength(1);
		drawer.unmount();
		wrapper = undefined;
		expect(panelItem.value).toBeNull();
		expect(panelInDrawer.value).toBe(false);
	});
});
