// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, nextTick } from "vue";
import type { Me } from "../account";
import type { Answer, client } from "../api";
import type { Connector } from "../connectors/api";
import type { Memory, MemoryOverview, MemorySave } from "../memory";
import type { ScheduleView } from "../schedules/api";
import type { ThreadSummary } from "../threads";

type Usage = Answer<typeof client.api.credits.usage.$get>;
type MyTeam = Answer<typeof client.api.teams.mine.$get>["teams"][number];

// frappe-ui ships its TypeScript sources, which the test runner cannot load: stand-ins render their slots.
const stubs = await vi.hoisted(async () => {
	const vue = await import("vue");
	const slotted = (name: string, tag = "div") =>
		vue.defineComponent({
			name,
			setup:
				(_, { slots }) =>
				() =>
					vue.h(tag, { "data-stub": name }, slots.default?.()),
		});
	const labelled = (name: string) =>
		vue.defineComponent({
			name,
			props: { label: { type: String, default: "" }, title: { type: String, default: "" } },
			setup:
				(props, { slots }) =>
				() =>
					vue.h("span", { "data-stub": name }, [props.label || props.title, slots.default?.()]),
		});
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
	const Dropdown = vue.defineComponent({
		name: "Dropdown",
		props: { options: { type: Array as () => Option[], default: () => [] } },
		setup:
			(props, { slots }) =>
			() =>
				vue.h("div", { "data-stub": "Dropdown" }, [
					slots.trigger?.(),
					...props.options.map((option) => vue.h("button", { type: "button", "data-option": option.label, onClick: option.onClick }, option.label)),
				]),
	});
	const TabButtons = vue.defineComponent({
		name: "TabButtons",
		props: { modelValue: { type: String, default: "" }, options: { type: Array as () => { value: string; label: string }[], default: () => [] } },
		emits: ["update:modelValue"],
		setup:
			(props, { emit }) =>
			() =>
				vue.h(
					"div",
					{ "data-stub": "TabButtons" },
					props.options.map((option) => vue.h("button", { type: "button", "data-tab": option.value, onClick: () => emit("update:modelValue", option.value) }, option.label)),
				),
	});
	const SettingsDialog = vue.defineComponent({
		name: "SettingsDialog",
		props: { open: Boolean, tab: { type: String, default: "" } },
		emits: ["update:open", "update:tab"],
		setup:
			(props, { slots, emit }) =>
			() =>
				vue.h("div", { "data-stub": "SettingsDialog", "data-open": String(props.open), "data-tab": props.tab }, [
					vue.h("button", { type: "button", "data-dialog-open": "", onClick: () => emit("update:open", true) }),
					vue.h("button", { type: "button", "data-dialog-close": "", onClick: () => emit("update:open", false) }),
					vue.h("button", { type: "button", "data-dialog-tab": "", onClick: () => emit("update:tab", "memory") }),
					slots.default?.(),
				]),
	});
	const SettingsNavItem = vue.defineComponent({
		name: "SettingsNavItem",
		setup:
			(_, { slots }) =>
			() =>
				vue.h("div", { "data-stub": "SettingsNavItem" }, [slots.prefix?.(), slots.default?.(), slots.suffix?.()]),
	});
	const BarChart = vue.defineComponent({
		name: "BarChart",
		props: {
			subtitle: { type: String, default: "" },
			data: { type: Array, default: () => [] },
			xAxis: { type: Object as () => { echartOptions: { axisLabel: { interval: (index: number) => boolean } } }, required: true },
		},
		setup: (props) => () =>
			vue.h("div", { "data-stub": "BarChart" }, `${props.subtitle}|${props.data.map((_, index) => (props.xAxis.echartOptions.axisLabel.interval(index) ? "1" : "0")).join("")}`),
	});
	return {
		Button,
		Dropdown,
		TabButtons,
		SettingsDialog,
		SettingsNavItem,
		BarChart,
		Alert: labelled("Alert"),
		Badge: labelled("Badge"),
		Avatar: labelled("Avatar"),
		Skeleton: slotted("Skeleton"),
		ScrollArea: slotted("ScrollArea"),
		SettingsRow: labelled("SettingsRow"),
		SettingsSidebar: slotted("SettingsSidebar"),
		SettingsNavGroup: vue.defineComponent({
			name: "SettingsNavGroup",
			setup:
				(_, { slots }) =>
				() =>
					vue.h("div", { "data-stub": "SettingsNavGroup" }, [slots.label?.(), slots.default?.()]),
		}),
		SettingsContent: slotted("SettingsContent"),
		SettingsPanel: slotted("SettingsPanel"),
		named: (name: string) => slotted(name),
	};
});

const mocks = vi.hoisted(() => ({
	fetchMemory: vi.fn<() => Promise<MemoryOverview>>(),
	updateMemory: vi.fn<(id: string, text: string) => Promise<void>>(),
	forgetMemory: vi.fn<(id: string) => Promise<void>>(),
	undoSave: vi.fn<(id: number) => Promise<void>>(),
	prompt: vi.fn<(args: { onConfirm: (context: { values: Record<string, unknown> }) => Promise<void> }) => void>(),
	danger: vi.fn<(args: { message: string; onConfirm: () => Promise<void> }) => void>(),
	refreshCredits: vi.fn<() => Promise<void>>(),
	signOut: vi.fn<() => Promise<void>>(),
	usage: vi.fn<() => Promise<unknown>>(),
	teams: vi.fn<() => Promise<unknown>>(),
	consents: vi.fn<() => Promise<unknown>>(),
	revokeConsent: vi.fn<(id: string) => Promise<unknown>>(),
	loadConnectors: vi.fn<() => Promise<void>>(),
	loadSchedules: vi.fn<() => Promise<void>>(),
}));

const { threadList, meRef, connectorList, connectorsError, scheduleList, schedulesError } = await vi.hoisted(async () => {
	const { ref } = await import("vue");
	return {
		threadList: ref<ThreadSummary[]>([]),
		meRef: ref<Me | null | undefined>(undefined),
		connectorList: ref<Connector[] | undefined>(),
		connectorsError: ref(""),
		scheduleList: ref<ScheduleView[] | undefined>(),
		schedulesError: ref(""),
	};
});

vi.mock("frappe-ui", () => ({
	Alert: stubs.Alert,
	Avatar: stubs.Avatar,
	Badge: stubs.Badge,
	Button: stubs.Button,
	Dropdown: stubs.Dropdown,
	ScrollArea: stubs.ScrollArea,
	SettingsContent: stubs.SettingsContent,
	SettingsDialog: stubs.SettingsDialog,
	SettingsNavGroup: stubs.SettingsNavGroup,
	SettingsNavItem: stubs.SettingsNavItem,
	SettingsPanel: stubs.SettingsPanel,
	SettingsRow: stubs.SettingsRow,
	SettingsSidebar: stubs.SettingsSidebar,
	Skeleton: stubs.Skeleton,
	TabButtons: stubs.TabButtons,
}));
vi.mock("frappe-ui/charts", () => ({ BarChart: stubs.BarChart }));
vi.mock("../memory", () => ({
	fetchMemory: () => mocks.fetchMemory(),
	updateMemory: (id: string, text: string) => mocks.updateMemory(id, text),
	forgetMemory: (id: string) => mocks.forgetMemory(id),
	undoSave: (id: number) => mocks.undoSave(id),
	canUndo: (save: MemorySave) => !save.undoneAt && !save.undoOf && save.operations.some((op) => op.status === "applied"),
	KIND_LABELS: { fact: "About you", project: "Project", preference: "Preference" },
}));
vi.mock("../dialogs", () => ({ dialog: { prompt: mocks.prompt, danger: mocks.danger } }));
vi.mock("../threads", () => ({ useThreads: () => ({ threads: threadList }) }));
vi.mock("../account", () => ({ me: meRef, refreshCredits: () => mocks.refreshCredits(), signOut: () => mocks.signOut() }));
vi.mock("../api", async () => {
	class ApiError extends Error {
		readonly status: number;
		constructor(message: string, status: number) {
			super(message);
			this.status = status;
		}
	}
	return {
		ApiError,
		unwrap: <T>(call: Promise<T>) => call,
		client: {
			api: {
				credits: { usage: { $get: () => mocks.usage() } },
				teams: { mine: { $get: () => mocks.teams() } },
				oauth: {
					consents: {
						$get: () => mocks.consents(),
						":id": { $delete: ({ param }: { param: { id: string } }) => mocks.revokeConsent(param.id) },
					},
				},
			},
		},
	};
});
vi.mock("../connectors/api", () => ({ connectors: connectorList, connectorsError, loadConnectors: () => mocks.loadConnectors() }));
vi.mock("../schedules/api", () => ({
	schedules: scheduleList,
	schedulesError,
	loadSchedules: () => mocks.loadSchedules(),
	isRunning: (schedule: ScheduleView) => schedule.id === "running",
	needsAttention: (schedule: ScheduleView) => schedule.id === "paused",
	RUNNING_POLL_MS: 3000,
}));
vi.mock("../connectors/ConnectorPage.vue", () => ({ default: stubs.named("ConnectorPage") }));
vi.mock("../connectors/ConnectorsPanel.vue", () => ({ default: stubs.named("ConnectorsPanel") }));
vi.mock("../schedules/SchedulePage.vue", () => ({ default: stubs.named("SchedulePage") }));
vi.mock("../schedules/SchedulesPanel.vue", () => ({ default: stubs.named("SchedulesPanel") }));
vi.mock("./AdminPanelHost.vue", () => ({ __esModule: true, default: stubs.named("AdminPanelHost") }));
vi.mock("../admin/components/AdminGuide.vue", () => ({ __esModule: true, default: stubs.named("AdminGuide") }));
vi.mock("../admin/store", () => ({ counts: { pendingRequests: 2, invited: 3 }, guideTeams: { value: [] }, refreshCounts: () => Promise.resolve() }));

import { ApiError } from "../api";
import AccountPanel from "./AccountPanel.vue";
import MemoryPanel from "./MemoryPanel.vue";
import PanelHeader from "./PanelHeader.vue";
import SettingsModal from "./SettingsModal.vue";
import SettingsPlaceholder from "./SettingsPlaceholder.vue";
import { leaveGuard, settings } from "./state";
import TeamsPanel from "./TeamsPanel.vue";
import UsageCharts from "./UsageCharts.vue";
import UsagePanel from "./UsagePanel.vue";

const ME = {
	user: { id: "u1", email: "ada@example.com", name: "Ada" },
	credits: { limit: 100, used: 10, remaining: 90, resetsAt: "2026-12-07T00:00:00Z", extra: 0, request: null },
} as unknown as Me;

function memory(id: string, overrides: Partial<Memory> = {}): Memory {
	return {
		id,
		kind: "fact",
		text: `Memory ${id}`,
		reason: null,
		sourceThread: null,
		sourceMessage: null,
		createdAt: "2026-12-01T00:00:00Z",
		updatedAt: "2026-12-01T00:00:00Z",
		...overrides,
	};
}

function save(id: number, overrides: Partial<MemorySave> = {}): MemorySave {
	return {
		id,
		threadId: null,
		messageId: null,
		summary: `Save ${id}`,
		operations: [],
		model: null,
		ok: true,
		error: null,
		createdAt: "2026-12-01T00:00:00Z",
		undoneAt: null,
		undoOf: null,
		...overrides,
	};
}

function overview(overrides: Partial<MemoryOverview> = {}): MemoryOverview {
	return { enabled: true, adapter: "postgres", memories: [], saves: [], prompt: "The prompt", ...overrides };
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
	for (const mock of Object.values(mocks)) mock.mockReset();
	mocks.refreshCredits.mockResolvedValue(undefined);
	mocks.loadConnectors.mockResolvedValue(undefined);
	mocks.loadSchedules.mockResolvedValue(undefined);
	mocks.consents.mockResolvedValue({ consents: [] });
	mocks.revokeConsent.mockResolvedValue({ ok: true });
	threadList.value = [{ id: "t1", title: "Planning chat" } as unknown as ThreadSummary];
	meRef.value = ME;
	vi.stubGlobal("matchMedia", () => ({ matches: false }));
});

afterEach(() => {
	vi.unstubAllGlobals();
	document.body.innerHTML = "";
});

describe("MemoryPanel", () => {
	it("says why it could not load, and tries again", async () => {
		mocks.fetchMemory
			.mockRejectedValueOnce(new Error("Offline"))
			.mockRejectedValueOnce("plain failure")
			.mockResolvedValueOnce(overview({ enabled: false }));
		const wrapper = mount(MemoryPanel);
		await flushPromises();
		expect(wrapper.text()).toContain("Your memory could not load");
		expect(wrapper.text()).toContain("Offline");
		await wrapper.get("[data-stub=Button]").trigger("click");
		await flushPromises();
		expect(wrapper.text()).toContain("plain failure");
		await wrapper.get("[data-stub=Button]").trigger("click");
		await flushPromises();
		expect(wrapper.text()).toContain("Memory is off");
		expect(wrapper.text()).toContain("Nothing remembered yet");
	});

	it("lists memories, opens their chat, edits and forgets them", async () => {
		mocks.fetchMemory.mockResolvedValue(overview({ memories: [memory("m1", { sourceThread: "t1" }), memory("m2", { sourceThread: "gone" })] }));
		mocks.updateMemory.mockResolvedValue(undefined);
		mocks.forgetMemory.mockResolvedValue(undefined);
		const wrapper = mount(MemoryPanel);
		await flushPromises();
		expect(wrapper.text()).toContain("Memory m1");
		const from = wrapper.findAll("button").find((button) => button.text().includes("Planning chat"));
		await from?.trigger("click");
		expect(wrapper.emitted("openThread")).toEqual([["t1"]]);

		await wrapper.get("[data-option=Edit]").trigger("click");
		await mocks.prompt.mock.calls[0]?.[0].onConfirm({ values: { text: "Changed" } });
		expect(mocks.updateMemory).toHaveBeenCalledWith("m1", "Changed");

		await wrapper.get("[data-option=Forget]").trigger("click");
		expect(mocks.danger.mock.calls[0]?.[0].message).toContain("Memory m1");
		await mocks.danger.mock.calls[0]?.[0].onConfirm();
		expect(mocks.forgetMemory).toHaveBeenCalledWith("m1");
		expect(mocks.fetchMemory).toHaveBeenCalledTimes(3);
	});

	it("shows decisions, undoes one, and says when an undo fails", async () => {
		const applied = { op: "add" as const, memoryId: "m1", text: "Likes tea", reason: "", status: "applied" as const };
		const forgot = { op: "forget" as const, memoryId: "m2", reason: "", status: "applied" as const, note: "Old note" };
		mocks.fetchMemory.mockResolvedValue(
			overview({
				saves: [
					save(1, { threadId: "t1", operations: [applied, forgot], model: "small-model" }),
					save(2, { undoneAt: "2026-12-02T00:00:00Z", operations: [applied] }),
					save(3, { ok: false, error: "The model failed" }),
					save(4, { threadId: "gone", operations: [{ ...applied, status: "skipped" }] }),
				],
			}),
		);
		const wrapper = mount(MemoryPanel);
		await flushPromises();
		await wrapper.get("[data-tab=decisions]").trigger("click");
		expect(wrapper.text()).toContain("Remembered: Likes tea");
		expect(wrapper.text()).toContain("Forgot: Old note");
		expect(wrapper.text()).toContain("Undone");
		expect(wrapper.text()).toContain("The model failed");
		expect(wrapper.text()).toContain("small-model");

		await wrapper
			.findAll("button")
			.find((button) => button.text().includes("Planning chat"))
			?.trigger("click");
		expect(wrapper.emitted("openThread")).toEqual([["t1"]]);

		const undo = deferred<void>();
		mocks.undoSave.mockReturnValueOnce(undo.promise);
		const button = () => wrapper.findAll("[data-stub=Button]").find((each) => each.text() === "Undo");
		await button()?.trigger("click");
		expect(button()?.attributes("data-loading")).toBe("true");
		undo.resolve();
		await flushPromises();
		expect(mocks.undoSave).toHaveBeenCalledWith(1);

		mocks.undoSave.mockRejectedValueOnce(new Error("Too late"));
		await button()?.trigger("click");
		await flushPromises();
		expect(wrapper.text()).toContain("Too late");
		mocks.undoSave.mockRejectedValueOnce("odd");
		await button()?.trigger("click");
		await flushPromises();
		expect(wrapper.get("[data-stub=Alert]").text()).toBe("odd");
	});

	it("shows empty decisions and the prompt", async () => {
		mocks.fetchMemory.mockResolvedValue(overview());
		const wrapper = mount(MemoryPanel);
		await flushPromises();
		await wrapper.get("[data-tab=decisions]").trigger("click");
		expect(wrapper.text()).toContain("No decisions yet");
		await wrapper.get("[data-tab=prompt]").trigger("click");
		expect(wrapper.text()).toContain("Search: postgres");
		expect(wrapper.get("pre").text()).toBe("The prompt");
	});

	it("drops an older answer that arrives after a newer one", async () => {
		const applied = { op: "add" as const, memoryId: "m1", text: "Likes tea", reason: "", status: "applied" as const };
		const slow = deferred<MemoryOverview>();
		const slowFailure = deferred<MemoryOverview>();
		mocks.fetchMemory
			.mockResolvedValueOnce(overview({ saves: [save(1, { operations: [applied] })] }))
			.mockReturnValueOnce(slow.promise)
			.mockReturnValueOnce(slowFailure.promise)
			.mockResolvedValueOnce(overview({ prompt: "Newest" }));
		mocks.undoSave.mockResolvedValue(undefined);
		const wrapper = mount(MemoryPanel);
		await flushPromises();
		await wrapper.get("[data-tab=prompt]").trigger("click");
		await wrapper.get("[data-tab=decisions]").trigger("click");
		const undo = () => wrapper.findAll("[data-stub=Button]").find((each) => each.text() === "Undo");
		await undo()?.trigger("click");
		await undo()?.trigger("click");
		await undo()?.trigger("click");
		await flushPromises();
		await wrapper.get("[data-tab=prompt]").trigger("click");
		expect(wrapper.get("pre").text()).toBe("Newest");
		slow.resolve(overview({ prompt: "Stale" }));
		slowFailure.reject(new Error("Stale failure"));
		await flushPromises();
		expect(wrapper.get("pre").text()).toBe("Newest");
		expect(wrapper.text()).not.toContain("Stale failure");
	});
});

describe("UsagePanel and UsageCharts", () => {
	const usage: Usage = {
		days: Array.from({ length: 10 }, (_, index) => ({ date: `2026-11-${String(index + 20).padStart(2, "0")}`, credits: index })),
		total: 45,
		models: [
			{ model: "Big model", credits: 40 },
			{ model: "Unused", credits: 0 },
		],
		memoryAndSummaries: 5,
	};

	it("shows the charts, and what used the credits", async () => {
		mocks.usage.mockResolvedValue(usage);
		const wrapper = mount(UsagePanel);
		await flushPromises();
		expect(mocks.refreshCredits).toHaveBeenCalled();
		expect(wrapper.get("[data-stub=BarChart]").text()).toContain("Last 10 days");
		expect(wrapper.text()).toContain("Big model");
		expect(wrapper.text()).toContain("Memory and summaries");
		expect(wrapper.text()).not.toContain("Unused");
	});

	it("labels every seventh day on a phone, and draws nothing without usage lines", () => {
		vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("max-width") || query.includes("reduced-motion") }));
		const wrapper = mount(UsageCharts, { props: { usage: { ...usage, models: [], memoryAndSummaries: 0 } } });
		expect(wrapper.get("[data-stub=BarChart]").text().split("|")[1]).toBe("0010000001");
		expect(wrapper.find("section").exists()).toBe(false);
	});

	it("says when there is no usage, and when the server or the connection failed", async () => {
		meRef.value = null;
		mocks.refreshCredits.mockRejectedValue(new Error("ignored"));
		mocks.usage.mockResolvedValueOnce({ ...usage, total: 0 });
		const wrapper = mount(UsagePanel);
		await flushPromises();
		expect(wrapper.text()).toContain("No usage in the last 30 days");

		wrapper.unmount();
		mocks.usage.mockRejectedValueOnce(new ApiError("Server trouble", 500)).mockRejectedValueOnce(new Error("offline"));
		const failing = mount(UsagePanel);
		await flushPromises();
		expect(failing.text()).toContain("Server trouble");
		await failing.get("[data-stub=Button]").trigger("click");
		await flushPromises();
		expect(failing.text()).toContain("Check your connection");
	});
});

describe("TeamsPanel", () => {
	const team = (overrides: Partial<MyTeam>): MyTeam => ({
		id: "team 1",
		name: "Research",
		description: "",
		role: "member",
		members: [
			{ id: "u1", name: "Ada", email: "ada@example.com", role: "admin" },
			{ id: "u2", name: "", email: "bo@example.com", role: "member" },
		],
		...overrides,
	});

	it("lists teams, with Manage opening inline team management for a team the person admins", async () => {
		mocks.teams.mockResolvedValue({ teams: [team({ role: "admin", description: "What we do" }), team({ id: "t2", name: "Ops" })] });
		const wrapper = mount(TeamsPanel);
		await flushPromises();
		expect(wrapper.text()).toContain("What we do");
		const manageButtons = wrapper.findAll("[data-stub=Button]").filter((button) => button.text().includes("Manage"));
		expect(manageButtons).toHaveLength(1);
		expect(wrapper.get("[data-member='bo@example.com']").text()).toContain("bo@example.com");
		const firstManage = manageButtons.at(0);
		if (firstManage === undefined) throw new Error("Expected Manage button");
		await firstManage.trigger("click");
		expect(settings.team).toBe("team 1");
	});

	it("says when the person is in no team, and when the teams could not load", async () => {
		mocks.teams.mockRejectedValueOnce(new Error("Teams are down")).mockRejectedValueOnce("odd").mockResolvedValueOnce({ teams: [] });
		const wrapper = mount(TeamsPanel);
		await flushPromises();
		expect(wrapper.text()).toContain("Teams are down");
		await wrapper.get("[data-stub=Button]").trigger("click");
		await flushPromises();
		expect(wrapper.text()).toContain("odd");
		await wrapper.get("[data-stub=Button]").trigger("click");
		await flushPromises();
		expect(wrapper.text()).toContain("You're in no team yet");
	});
});

describe("AccountPanel", () => {
	it("says who is signed in, signs out, and manages connected OAuth apps", async () => {
		mocks.consents.mockResolvedValue({
			consents: [
				{
					id: "con-1",
					clientId: "claude",
					clientName: "Claude Code",
					clientUri: "https://claude.ai",
					scopes: ["openid", "offline_access", "mcp:read", "mcp:write"],
					createdAt: "2026-12-01T00:00:00.000Z",
					updatedAt: "2026-12-02T00:00:00.000Z",
				},
			],
		});
		const wrapper = mount(AccountPanel);
		await flushPromises();
		expect(wrapper.text()).toContain("Signed in as");
		expect(wrapper.text()).toContain("Claude Code");
		expect(wrapper.text()).toContain("Read");
		expect(wrapper.text()).toContain("Write");

		const buttons = wrapper.findAll("[data-stub=Button]");
		await buttons.find((b) => b.text().includes("Sign out"))?.trigger("click");
		expect(mocks.signOut).toHaveBeenCalled();

		await buttons.find((b) => b.text().includes("Disconnect"))?.trigger("click");
		await flushPromises();
		expect(mocks.revokeConsent).toHaveBeenCalledWith("con-1");
		expect(wrapper.text()).toContain("No external apps connected.");
	});

	it("keeps the connected apps list visible on disconnect failure and refreshes when already removed", async () => {
		const consent = {
			id: "con-1",
			clientId: "claude",
			clientName: "Claude Code",
			clientUri: "https://claude.ai",
			scopes: ["mcp:read"],
			createdAt: "2026-12-01T00:00:00.000Z",
			updatedAt: "2026-12-02T00:00:00.000Z",
		};
		mocks.consents.mockResolvedValueOnce({ consents: [consent] }).mockResolvedValueOnce({ consents: [] });
		mocks.revokeConsent.mockRejectedValueOnce(new Error("Temporary error")).mockRejectedValueOnce(new ApiError("Not found", 404));

		const wrapper = mount(AccountPanel);
		await flushPromises();

		await wrapper
			.findAll("[data-stub=Button]")
			.find((b) => b.text().includes("Disconnect"))
			?.trigger("click");
		await flushPromises();
		expect(wrapper.text()).toContain("Could not disconnect app");
		expect(wrapper.text()).toContain("Claude Code");

		await wrapper
			.findAll("[data-stub=Button]")
			.find((b) => b.text().includes("Disconnect"))
			?.trigger("click");
		await flushPromises();
		expect(wrapper.text()).toContain("No external apps connected.");
	});
});

describe("PanelHeader", () => {
	it("shows its actions slot", () => {
		const wrapper = mount(PanelHeader, { props: { title: "T", description: "D" }, slots: { actions: () => h("button", "Act") } });
		expect(wrapper.text()).toContain("Act");
		expect(wrapper.text()).toContain("D");
	});
});

describe("SettingsModal", () => {
	const ConnectorStubs = { AccountPanel: true, McpServerPanel: true, UsagePanel: true, MemoryPanel: stubs.named("MemoryPanel"), TeamsPanel: true };

	beforeEach(() => {
		vi.useFakeTimers();
		Object.assign(settings, {
			open: false,
			tab: "account",
			connector: null,
			schedule: null,
			person: null,
			team: null,
			skill: null,
			activityPerson: null,
		});
		connectorList.value = undefined;
		scheduleList.value = undefined;
		connectorsError.value = "";
		schedulesError.value = "";
		leaveGuard.value = null;
	});
	afterEach(() => {
		vi.useRealTimers();
		meRef.value = ME;
	});

	it("loads connectors and schedules when it opens, and shows what needs attention", async () => {
		mocks.loadConnectors.mockRejectedValue(new Error("ignored"));
		mocks.loadSchedules.mockRejectedValue(new Error("ignored"));
		connectorList.value = [{ id: "c1", status: "connected" } as unknown as Connector, { id: "c2", status: "needs-sign-in" } as unknown as Connector];
		scheduleList.value = [{ id: "paused" } as unknown as ScheduleView];
		const wrapper = mount(SettingsModal, { global: { stubs: ConnectorStubs } });
		expect(mocks.loadConnectors).not.toHaveBeenCalled();
		await wrapper.get("[data-dialog-open]").trigger("click");
		expect(settings.open).toBe(true);
		await flushPromises();
		expect(mocks.loadConnectors).toHaveBeenCalledTimes(1);
		expect(mocks.loadSchedules).toHaveBeenCalledTimes(1);
		expect(wrapper.find("[aria-label='1 need attention']").exists()).toBe(true);
		expect(wrapper.findAll("[aria-label='1 need attention']")).toHaveLength(2);

		await wrapper.get("[data-dialog-tab]").trigger("click");
		expect(settings.tab).toBe("memory");
		await wrapper.get("[data-dialog-close]").trigger("click");
		expect(settings.open).toBe(false);
		wrapper.unmount();
	});

	it("shows a connector's and a schedule's page, opens a chat, and closes from its button", async () => {
		connectorList.value = [{ id: "c1", status: "connected" } as unknown as Connector];
		Object.assign(settings, { open: true, tab: "connectors", connector: "c1", schedule: "s1" });
		const wrapper = mount(SettingsModal, { global: { stubs: ConnectorStubs } });
		await flushPromises();
		expect(wrapper.find("[data-stub=ConnectorPage]").exists()).toBe(true);
		expect(wrapper.find("[data-stub=SchedulePage]").exists()).toBe(true);
		wrapper.findComponent(MemoryPanel).vm.$emit("openThread", "t9");
		expect(wrapper.emitted("openThread")).toEqual([["t9"]]);
		expect(settings.open).toBe(false);
		settings.open = true;
		await nextTick();
		await wrapper.get("[data-slot=settings-close]").trigger("click");
		expect(settings.open).toBe(false);
		wrapper.unmount();
	});

	it("loads the schedules again while a run goes on the Schedules tab", async () => {
		Object.assign(settings, { open: true, tab: "schedules" });
		const wrapper = mount(SettingsModal, { global: { stubs: ConnectorStubs } });
		await flushPromises();
		mocks.loadSchedules.mockClear();
		mocks.loadSchedules.mockRejectedValue(new Error("ignored"));
		scheduleList.value = [{ id: "running" } as unknown as ScheduleView];
		await nextTick();
		expect(mocks.loadSchedules).not.toHaveBeenCalled();
		vi.advanceTimersByTime(3000);
		expect(mocks.loadSchedules).toHaveBeenCalled();
		wrapper.unmount();
	});

	it("filters settings via the sidebar search bar and unlocks Organization, System, and MCP server for org admins", async () => {
		vi.useRealTimers();
		meRef.value = {
			user: { id: "u1", name: "Ada", email: "ada@example.com", adminScope: "org" },
			credits: { remaining: 50, limit: 100, resetsAt: "2026-04-02T00:00:00.000Z", request: null },
			mcp: { enabled: true, toolsets: ["reports", "people", "teams", "config", "skills"], toolCount: 24 },
		} as unknown as Me;
		Object.assign(settings, { open: true, tab: "account" });
		const wrapper = mount(SettingsModal, { global: { stubs: ConnectorStubs } });
		await flushPromises();

		// Org admins see Personal (including MCP server), Organization (including Tools), and System nav items.
		expect(wrapper.text()).toContain("MCP server");
		expect(wrapper.text()).toContain("Overview");
		expect(wrapper.text()).toContain("Tools");
		expect(wrapper.text()).toContain("Branding");

		// Searching by inner-setting keyword ("claude") surfaces MCP server with a hint.
		const search = wrapper.get<HTMLInputElement>("[data-slot='settings-search']");
		await search.setValue("claude");
		expect(wrapper.text()).toContain("MCP server");
		expect(wrapper.text()).toContain("claude");

		// Searching by inner-setting keyword ("smtp") narrows the sidebar to Email with a hint.
		await search.setValue("smtp");
		expect(wrapper.text()).toContain("Email");
		expect(wrapper.text()).toContain("smtp");
		expect(wrapper.text()).not.toContain("Overview");

		// Pressing ArrowDown selects the matched tab and resolves the lazy admin host before teardown.
		await search.trigger("keydown", { key: "ArrowDown" });
		expect(settings.tab).toBe("email");
		await vi.waitFor(() => expect(wrapper.find("[data-stub=AdminPanelHost]").exists()).toBe(true));

		// Unmatched search shows empty state with Clear search.
		await search.setValue("zzznomatch");
		expect(wrapper.find("[data-slot='settings-search-empty']").exists()).toBe(true);
		await wrapper.get("[data-slot='settings-search-clear']").trigger("click");
		expect(wrapper.text()).toContain("Overview");

		// ArrowUp, Enter, Escape, global '/' shortcut, and org group collapse toggles.
		await search.setValue("brand");
		await search.trigger("keydown", { key: "ArrowUp" });
		expect(settings.tab).toBe("branding");
		await search.trigger("keydown", { key: "Enter" });
		expect(settings.tab).toBe("branding");
		await search.trigger("keydown", { key: "Escape" });
		expect(search.element.value).toBe("");
		await search.trigger("keydown", { key: "Escape" });

		// Global '/' focuses search when outside an input, and ignores keypresses inside an input.
		window.dispatchEvent(new KeyboardEvent("keydown", { key: "/" }));
		search.element.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true }));

		// Collapsing Organization hides its tabs and shows its pending request badge until expanded again.
		const orgToggle = wrapper.findAll("button").find((button) => button.text().includes("Organization"));
		expect(orgToggle).toBeDefined();
		await orgToggle?.trigger("click");
		expect(wrapper.text()).not.toContain("Workspaces");
		await orgToggle?.trigger("click");
		expect(wrapper.text()).toContain("Workspaces");
		expect(wrapper.text()).toContain("3 invited");

		// Mobile nav toggle opens/closes the sidebar and mobile close dismisses the dialog.
		await wrapper.get("[data-slot='settings-mobile-nav-toggle']").trigger("click");
		await wrapper
			.findAll("[data-stub='SettingsNavItem']")
			.find((item) => item.text().includes("Email"))
			?.trigger("click");
		await wrapper.get("[data-slot='settings-mobile-nav-toggle']").trigger("click");
		await wrapper.get("[data-slot='settings-close-mobile']").trigger("click");
		expect(settings.open).toBe(false);
		expect(search.element.value).toBe("");

		wrapper.unmount();
	});

	it("guards unauthorized org/mcp tabs and shows Manage badge for team admins", async () => {
		meRef.value = {
			user: { id: "u2", name: "Bo", email: "bo@example.com", adminScope: "team" },
			credits: { remaining: 50, limit: 100, resetsAt: "2026-04-02T00:00:00.000Z", request: null },
			mcp: { enabled: false, toolsets: [], toolCount: 0 },
		} as unknown as Me;
		Object.assign(settings, { open: true, tab: "overview" });
		const wrapper = mount(SettingsModal, { global: { stubs: ConnectorStubs } });
		await flushPromises();
		expect(settings.tab).toBe("account");
		expect(wrapper.text()).toContain("Manage");
		wrapper.unmount();
	});
});

describe("SettingsPlaceholder", () => {
	beforeEach(() => Object.assign(settings, { open: true, tab: "account", connector: "c", schedule: "s" }));

	const page = () => document.body.textContent ?? "";

	it("draws each tab's stand-in, picks tabs, signs out and closes", async () => {
		const wrapper = mount(SettingsPlaceholder, { attachTo: document.body });
		expect(page()).toContain("ada@example.com");
		Array.from(document.body.querySelectorAll<HTMLButtonElement>("[data-stub=Button]"))
			.find((button) => button.textContent?.includes("Sign out"))
			?.click();
		expect(mocks.signOut).toHaveBeenCalled();

		const tabs = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button[data-state]"));
		const texts: string[] = [];
		for (const tab of tabs) {
			tab.click();
			await nextTick();
			texts.push(page());
		}
		expect(settings.connector).toBeNull();
		expect(settings.schedule).toBeNull();
		expect(texts[1]).toContain("Your credits today");
		expect(texts[2]).toContain("How it decides");
		expect(texts[3]).toContain("Teams");
		expect(texts[4]).toContain("Apps that Ponder can use for you.");
		expect(texts[5]).toContain("Prompts that Ponder runs at set times.");

		meRef.value = null;
		tabs[0]?.click();
		await nextTick();
		expect(page()).not.toContain("Signed in as");
		tabs[1]?.click();
		await nextTick();
		document.body.querySelector<HTMLButtonElement>("[data-slot=settings-close]")?.click();
		expect(settings.open).toBe(false);
		wrapper.unmount();
	});

	it("closes on Escape and shows org-admin and mcp-server placeholders", async () => {
		meRef.value = {
			user: { id: "u1", name: "Ada", email: "ada@example.com", adminScope: "org" },
			credits: { remaining: 50, limit: 100, resetsAt: "2026-04-02T00:00:00.000Z", request: null },
			mcp: { enabled: true, toolsets: ["reports"], toolCount: 4 },
		} as unknown as Me;
		Object.assign(settings, { open: true, tab: "mcp-server" });
		const Host = defineComponent({ setup: () => () => h(SettingsPlaceholder) });
		const wrapper = mount(Host, { attachTo: document.body });
		expect(page()).toContain("MCP server");
		expect(page()).toContain("Organization");
		settings.tab = "overview";
		await nextTick();
		expect(page()).toContain("Overview");
		window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		expect(settings.open).toBe(false);
		await nextTick();
		wrapper.unmount();
	});
});
