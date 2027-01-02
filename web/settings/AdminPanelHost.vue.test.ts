// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick, type InjectionKey } from "vue";
import type { Me } from "../account";

const { meRef, viewerRef, dialogsWanted, toastsWanted, confirmDiscard, refreshCounts, loadDialogs, loadToasts } = await vi.hoisted(async () => {
	const vue = await import("vue");
	return {
		meRef: vue.ref<Me | null | undefined>(null),
		viewerRef: vue.ref<Me | null | undefined>(undefined),
		dialogsWanted: vue.ref(false),
		toastsWanted: vue.ref(false),
		confirmDiscard: vi.fn<() => Promise<boolean>>(() => Promise.resolve(true)),
		refreshCounts: vi.fn<() => Promise<void>>(() => Promise.resolve()),
		loadDialogs: vi.fn<() => Promise<void>>(() => Promise.resolve()),
		loadToasts: vi.fn<() => Promise<void>>(() => Promise.resolve()),
	};
});

const stubs = await vi.hoisted(async () => {
	const vue = await import("vue");
	const leaf = (name: string) =>
		vue.defineComponent({
			name,
			props: { id: { type: String, default: "" } },
			setup: (props) => () => vue.h("div", { "data-panel": name, "data-id": props.id }),
		});
	return {
		leaf,
		ScrollArea: vue.defineComponent({
			name: "ScrollArea",
			setup:
				(_, { slots, attrs }) =>
				() =>
					vue.h("div", attrs, slots.default?.()),
		}),
	};
});

const keys = vi.hoisted(() => ({
	SETTINGS_DIRTY_KEY: Symbol("settings-dirty") as InjectionKey<(name: string, dirty: boolean) => void>,
	SETTINGS_TAB_KEY: Symbol("settings-tab") as InjectionKey<(tab: string) => void>,
}));

const interactive = await vi.hoisted(async () => {
	const vue = await import("vue");
	const router = await import("vue-router");
	return vue.defineComponent({
		name: "InteractiveEmailPanel",
		setup() {
			const markDirty = vue.inject(keys.SETTINGS_DIRTY_KEY);
			const switchTab = vue.inject(keys.SETTINGS_TAB_KEY);
			const embeddedRouter = router.useRouter();
			const route = router.useRoute();
			return () =>
				vue.h(
					"div",
					{
						"data-panel": "EmailPanel",
						"data-route": `${route.path}|${route.fullPath}|${String(route.name ?? "")}|${route.hash}|${String(route.matched.length)}|${String(Object.keys(route.query).length)}|${String(Object.keys(route.params).length)}|${route.redirectedFrom?.fullPath ?? ""}|${String(Object.keys(route.meta).length)}`,
					},
					[
						vue.h("button", { type: "button", "data-act": "dirty", onClick: () => markDirty?.("email", true) }, "dirty"),
						vue.h("button", { type: "button", "data-act": "clean", onClick: () => markDirty?.("email", false) }, "clean"),
						vue.h("button", { type: "button", "data-act": "tab-general", onClick: () => switchTab?.("general") }, "general"),
						vue.h("button", { type: "button", "data-act": "tab-same", onClick: () => switchTab?.("email") }, "same"),
						vue.h("button", { type: "button", "data-act": "push-activity", onClick: () => void embeddedRouter.push({ path: "/activity", query: { person: "u7" } }) }, "activity"),
						vue.h("button", { type: "button", "data-act": "push-person", onClick: () => void embeddedRouter.push("/people/u2") }, "person"),
					],
				);
		},
	});
});

vi.mock("frappe-ui", () => ({ ScrollArea: stubs.ScrollArea }));
vi.mock("../account", () => ({ me: meRef }));
vi.mock("../admin/store", () => ({ viewer: viewerRef, refreshCounts: () => refreshCounts() }));
vi.mock("../dialogs", () => ({ dialogsWanted, loadDialogs: () => loadDialogs() }));
vi.mock("../toasts", () => ({ toastsWanted, loadToasts: () => loadToasts() }));
vi.mock("../admin/lib/settings-guard", () => ({
	SETTINGS_DIRTY_KEY: keys.SETTINGS_DIRTY_KEY,
	SETTINGS_TAB_KEY: keys.SETTINGS_TAB_KEY,
	confirmDiscardSettings: () => confirmDiscard(),
}));
vi.mock("../admin/pages/Overview.vue", () => ({ __esModule: true, default: stubs.leaf("Overview") }));
vi.mock("../admin/pages/Requests.vue", () => ({ __esModule: true, default: stubs.leaf("Requests") }));
vi.mock("../admin/pages/People.vue", () => ({ __esModule: true, default: stubs.leaf("People") }));
vi.mock("../admin/pages/Person.vue", () => ({ __esModule: true, default: stubs.leaf("Person") }));
vi.mock("../admin/pages/Teams.vue", () => ({ __esModule: true, default: stubs.leaf("Teams") }));
vi.mock("../admin/pages/Team.vue", () => ({ __esModule: true, default: stubs.leaf("Team") }));
vi.mock("../admin/pages/Skills.vue", () => ({ __esModule: true, default: stubs.leaf("Skills") }));
vi.mock("../admin/pages/SkillEdit.vue", () => ({ __esModule: true, default: stubs.leaf("SkillEdit") }));
vi.mock("../admin/pages/Tools.vue", () => ({ __esModule: true, default: stubs.leaf("Tools") }));
vi.mock("../admin/pages/Workspaces.vue", () => ({ __esModule: true, default: stubs.leaf("Workspaces") }));
vi.mock("../admin/pages/Activity.vue", () => ({ __esModule: true, default: stubs.leaf("Activity") }));
vi.mock("../admin/components/GeneralPanel.vue", () => ({ __esModule: true, default: stubs.leaf("GeneralPanel") }));
vi.mock("../admin/components/BrandingPanel.vue", () => ({ __esModule: true, default: stubs.leaf("BrandingPanel") }));
vi.mock("../admin/components/SignInPanel.vue", () => ({ __esModule: true, default: stubs.leaf("SignInPanel") }));
vi.mock("../admin/components/EmailPanel.vue", () => ({ __esModule: true, default: interactive }));

import AdminPanelHost from "./AdminPanelHost.vue";
import { leaveGuard, leaving, settings } from "./state";

function makeMe(adminScope: "org" | "team" | null): Me {
	return {
		user: { id: "u1", email: "ada@example.com", name: "Ada", role: adminScope === "org" ? "admin" : "user", adminScope },
		credits: { used: 0, limit: 100, remaining: 100, extra: 0, resetsAt: "2027-01-03T00:00:00.000Z", request: null },
		dashboards: { enabled: false, embedOrigin: null },
		mcp: { enabled: false, toolsets: [], toolCount: 0 },
	};
}

beforeEach(() => {
	meRef.value = makeMe("org");
	viewerRef.value = undefined;
	dialogsWanted.value = false;
	toastsWanted.value = false;
	confirmDiscard.mockReset().mockResolvedValue(true);
	refreshCounts.mockReset().mockResolvedValue(undefined);
	loadDialogs.mockReset().mockResolvedValue(undefined);
	loadToasts.mockReset().mockResolvedValue(undefined);
	leaveGuard.value = null;
	Object.assign(settings, {
		open: true,
		tab: "overview",
		connector: null,
		schedule: null,
		person: null,
		team: null,
		skill: null,
		activityPerson: null,
	});
});

afterEach(() => {
	leaveGuard.value = null;
});

describe("AdminPanelHost", () => {
	it("preloads dialog/toast hosts, syncs viewer, and renders every ops and system panel", async () => {
		const wrapper = mount(AdminPanelHost, { props: { tab: "overview" } });
		await vi.waitFor(() => expect(wrapper.find("[data-panel='Overview']").exists()).toBe(true));
		expect(dialogsWanted.value).toBe(true);
		expect(toastsWanted.value).toBe(true);
		expect(viewerRef.value).toEqual(meRef.value);
		expect(refreshCounts).toHaveBeenCalled();

		const tabs = [
			["requests", "Requests", {}],
			["people", "People", {}],
			["people", "Person", { person: "u9" }],
			["org-teams", "Teams", { person: null, team: null }],
			["org-teams", "Team", { team: "t3" }],
			["skills", "Skills", { team: null, skill: null }],
			["skills", "SkillEdit", { skill: "42" }],
			["tools", "Tools", { skill: null }],
			["workspaces", "Workspaces", {}],
			["activity", "Activity", { activityPerson: "u4" }],
			["general", "GeneralPanel", { activityPerson: null }],
			["branding", "BrandingPanel", {}],
			["sign-in", "SignInPanel", {}],
		] as const;

		for (const [tab, panel, state] of tabs) {
			Object.assign(settings, state);
			await wrapper.setProps({ tab });
			await vi.waitFor(() => expect(wrapper.find(`[data-panel='${panel}']`).exists()).toBe(true));
		}

		wrapper.unmount();
	});

	it("bridges embedded router pushes, SETTINGS_TAB_KEY switches, and unsaved-changes discard guards", async () => {
		settings.tab = "email";
		const wrapper = mount(AdminPanelHost, { props: { tab: "email" } });
		await vi.waitFor(() => expect(wrapper.find("[data-panel='EmailPanel']").exists()).toBe(true));

		// Same-tab switch is a no-op; clean switch navigates immediately.
		await wrapper.get("[data-act='tab-same']").trigger("click");
		expect(settings.tab).toBe("email");
		await wrapper.get("[data-act='clean']").trigger("click");
		await wrapper.get("[data-act='tab-general']").trigger("click");
		expect(settings.tab).toBe("general");

		// Embedded router push updates settings state including query params.
		await wrapper.get("[data-act='push-activity']").trigger("click");
		await flushPromises();
		expect(settings.tab).toBe("activity");
		expect(settings.activityPerson).toBe("u7");

		// Dirty state blocks both leaveGuard and embeddedRouter pushes when cancelled, and clears on discard.
		settings.tab = "email";
		await wrapper.get("[data-act='dirty']").trigger("click");
		await nextTick();
		expect(leaveGuard.value).not.toBeNull();

		confirmDiscard.mockResolvedValueOnce(false);
		const onLeave = vi.fn();
		leaving(onLeave);
		await flushPromises();
		expect(onLeave).not.toHaveBeenCalled();

		confirmDiscard.mockResolvedValueOnce(false);
		await wrapper.get("[data-act='push-person']").trigger("click");
		await flushPromises();
		expect(settings.tab).toBe("email");

		confirmDiscard.mockResolvedValueOnce(true);
		await wrapper.get("[data-act='push-person']").trigger("click");
		await flushPromises();
		expect(settings.tab).toBe("people");
		expect(settings.person).toBe("u2");
		expect(leaveGuard.value).toBeNull();

		// Direct leaveGuard discard path and unmount cleanup.
		await wrapper.get("[data-act='dirty']").trigger("click");
		await nextTick();
		confirmDiscard.mockResolvedValueOnce(true);
		leaving(onLeave);
		await flushPromises();
		expect(onLeave).toHaveBeenCalledTimes(1);

		await wrapper.get("[data-act='dirty']").trigger("click");
		await nextTick();
		wrapper.unmount();
		expect(leaveGuard.value).toBeNull();
	});

	it("mirrors lost adminScope from viewer back to me and exits team detail view", async () => {
		meRef.value = makeMe("team");
		settings.tab = "teams";
		settings.team = "t1";
		const wrapper = mount(AdminPanelHost, { props: { tab: "teams" } });
		await vi.waitFor(() => expect(wrapper.find("[data-panel='Team']").exists()).toBe(true));

		// Unchanged scope does not exit team detail.
		viewerRef.value = makeMe("team");
		await nextTick();
		expect(settings.team).toBe("t1");

		// Dropped scope updates me and returns to personal Teams tab.
		const demoted = makeMe(null);
		viewerRef.value = demoted;
		await nextTick();
		expect(meRef.value).toEqual(demoted);
		expect(settings.team).toBeNull();
		expect(settings.tab).toBe("teams");
		wrapper.unmount();
	});
});
