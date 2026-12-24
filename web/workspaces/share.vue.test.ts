// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import type { VNodeChild } from "vue";
import type { Me } from "../account";
import type { SharingApi, SharingEvents } from "./sharing";
import type { Member, MemberAccess, OrgAccess, Person, TeamMatch, WorkspaceDetail, WorkspaceTeam } from "./store";

type Option = { label: string; onClick: () => void; slots?: { suffix?: () => VNodeChild } };
type Group = { options: Option[] };

// frappe-ui ships its TypeScript sources, which the test runner cannot load: stand-ins render their slots.
const stubs = await vi.hoisted(async () => {
	const vue = await import("vue");
	const Button = vue.defineComponent({
		name: "Button",
		props: { label: { type: String, default: "" } },
		emits: ["click"],
		setup:
			(props, { slots, emit }) =>
			() =>
				vue.h("button", { type: "button", "data-stub": "Button", onClick: () => emit("click") }, [props.label, slots.default?.()]),
	});
	// A menu's options, flat or in groups, each as a button.
	const Dropdown = vue.defineComponent({
		name: "Dropdown",
		props: { options: { type: Array as () => (Option | Group)[], default: () => [] } },
		setup:
			(props, { slots }) =>
			() =>
				vue.h("div", { "data-stub": "Dropdown" }, [
					slots.default?.(),
					...props.options
						.flatMap((entry) => ("options" in entry ? entry.options : [entry]))
						.map((option) => vue.h("button", { type: "button", "data-option": option.label, onClick: option.onClick }, [option.label, option.slots?.suffix?.()])),
				]),
	});
	const Dialog = vue.defineComponent({
		name: "Dialog",
		props: { open: Boolean, title: { type: String, default: "" } },
		setup:
			(props, { slots }) =>
			() =>
				props.open ? vue.h("div", { "data-stub": "Dialog", role: "dialog" }, [vue.h("h3", props.title), slots.default?.()]) : null,
	});
	const Avatar = vue.defineComponent({
		name: "Avatar",
		props: { label: { type: String, default: "" }, theme: { type: String, default: "" } },
		setup: (props) => () => vue.h("span", { "data-stub": "Avatar", "data-theme": props.theme }, props.label),
	});
	const Popover = vue.defineComponent({
		name: "Popover",
		props: { open: Boolean },
		emits: ["update:open"],
		setup:
			(_, { slots }) =>
			() =>
				vue.h("div", { "data-stub": "Popover" }, [slots.trigger?.(), slots.default?.()]),
	});
	const BottomSheet = vue.defineComponent({
		name: "BottomSheet",
		props: { open: Boolean, title: { type: String, default: "" } },
		emits: ["update:open"],
		setup:
			(props, { slots }) =>
			() =>
				props.open ? vue.h("div", { "data-stub": "BottomSheet" }, [vue.h("h3", props.title), slots.default?.()]) : null,
	});
	type ComboOption = { label: string; value: string };
	const Combobox = vue.defineComponent({
		name: "Combobox",
		props: {
			modelValue: { type: String, default: null },
			query: { type: String, default: "" },
			options: { type: Array as () => { group: string; options: ComboOption[] }[], default: () => [] },
			loading: Boolean,
			emptyText: { type: String, default: "" },
		},
		emits: ["update:modelValue", "update:query", "update:open"],
		setup:
			(props, { emit }) =>
			() =>
				vue.h("div", { "data-stub": "Combobox", "data-loading": String(props.loading), "data-empty": props.emptyText, "data-query": props.query }, [
					vue.h("input", { "data-query-input": "", value: props.query, onInput: (event: Event) => emit("update:query", (event.target as HTMLInputElement).value) }),
					vue.h("button", { type: "button", "data-combo-open": "", onClick: () => emit("update:open", true) }),
					vue.h("button", { type: "button", "data-combo-close": "", onClick: () => emit("update:open", false) }),
					vue.h("button", { type: "button", "data-combo-stray": "", onClick: () => emit("update:modelValue", "nobody") }),
					...props.options.flatMap((group) =>
						group.options.map((option) => vue.h("button", { type: "button", "data-pick": option.value, onClick: () => emit("update:modelValue", option.value) }, option.label)),
					),
				]),
	});
	return { Button, Dropdown, Dialog, Avatar, Popover, BottomSheet, Combobox };
});

const mocks = vi.hoisted(() => ({
	searchPeople: vi.fn<(q: string) => Promise<readonly Person[]>>(),
	searchTeams: vi.fn<(q: string) => Promise<readonly TeamMatch[]>>(),
	setMember: vi.fn<(id: string, userId: string, access: MemberAccess) => Promise<WorkspaceDetail>>(),
	removeMember: vi.fn<(id: string, userId: string) => Promise<WorkspaceDetail>>(),
	setOrgAccess: vi.fn<(id: string, orgAccess: OrgAccess) => Promise<WorkspaceDetail>>(),
	setTeam: vi.fn<(id: string, teamId: string, access: MemberAccess) => Promise<WorkspaceDetail>>(),
	removeTeam: vi.fn<(id: string, teamId: string) => Promise<WorkspaceDetail>>(),
	fetchWorkspace: vi.fn<(id: string) => Promise<WorkspaceDetail>>(),
	confirm: vi.fn<(args: { message: string; onConfirm: () => void }) => void>(),
	danger: vi.fn<(args: { message: string; onConfirm: () => void }) => void>(),
	toastInfo: vi.fn<(message: string) => void>(),
	toastError: vi.fn<(message: string) => void>(),
	add: vi.fn<(person: Person, access: MemberAccess) => void>(),
	addTeam: vi.fn<(team: TeamMatch, access: MemberAccess) => void>(),
	setRole: vi.fn<(userId: string, access: MemberAccess) => void>(),
	remove: vi.fn<(userId: string) => void>(),
	setTeamRole: vi.fn<(teamId: string, access: MemberAccess) => void>(),
	removeTeamRow: vi.fn<(teamId: string) => void>(),
	setGeneral: vi.fn<(orgAccess: OrgAccess) => void>(),
}));

/** Share's queue (sharing.ts) has its own tests: here it is the rows it shows, and what the dialog asks of it. */
const sharing = await vi.hoisted(async () => {
	const { ref, shallowRef } = await import("vue");
	return {
		saved: shallowRef<WorkspaceDetail>({} as WorkspaceDetail),
		members: ref<Member[]>([]),
		teams: ref<WorkspaceTeam[]>([]),
		orgAccess: ref<OrgAccess>("none"),
		api: null as SharingApi | null,
		events: null as SharingEvents | null,
		me: { value: undefined as Me | null | undefined },
	};
});

vi.mock("frappe-ui", () => ({
	Button: stubs.Button,
	Dropdown: stubs.Dropdown,
	Dialog: stubs.Dialog,
	Avatar: stubs.Avatar,
	Popover: stubs.Popover,
	BottomSheet: stubs.BottomSheet,
	Combobox: stubs.Combobox,
}));
vi.mock("../dialogs", () => ({ dialog: { confirm: mocks.confirm, danger: mocks.danger } }));
vi.mock("../toasts", () => ({ toast: { info: mocks.toastInfo, error: mocks.toastError } }));
vi.mock("./sharing", () => ({
	useSharing: (initial: WorkspaceDetail, api: SharingApi, events: SharingEvents) => {
		sharing.saved.value = initial;
		sharing.api = api;
		sharing.events = events;
		return {
			saved: sharing.saved,
			members: sharing.members,
			teams: sharing.teams,
			orgAccess: sharing.orgAccess,
			add: mocks.add,
			addTeam: mocks.addTeam,
			setRole: mocks.setRole,
			remove: mocks.remove,
			setTeamRole: mocks.setTeamRole,
			removeTeam: mocks.removeTeamRow,
			setGeneral: mocks.setGeneral,
		};
	},
}));
vi.mock("./store", async (importOriginal) => ({
	...(await importOriginal<typeof import("./store")>()),
	searchPeople: (q: string) => mocks.searchPeople(q),
	searchTeams: (q: string) => mocks.searchTeams(q),
	setMember: (id: string, userId: string, access: MemberAccess) => mocks.setMember(id, userId, access),
	removeMember: (id: string, userId: string) => mocks.removeMember(id, userId),
	setOrgAccess: (id: string, orgAccess: OrgAccess) => mocks.setOrgAccess(id, orgAccess),
	setTeam: (id: string, teamId: string, access: MemberAccess) => mocks.setTeam(id, teamId, access),
	removeTeam: (id: string, teamId: string) => mocks.removeTeam(id, teamId),
	fetchWorkspace: (id: string) => mocks.fetchWorkspace(id),
}));

import { me } from "../account";
import { workspaceDialog } from "./dialogs";
import PeoplePicker from "./PeoplePicker.vue";
import ShareDialog from "./ShareDialog.vue";
import WorkspacePeopleMenu from "./WorkspacePeopleMenu.vue";

const ADA = { id: "u1", name: "Ada", email: "ada@example.com" };
const BO = { id: "u2", name: "Bo", email: "bo@example.com" };
const CY = { id: "u3", name: "", email: "cy@example.com" };

function signIn(role: "admin" | "user" = "user") {
	me.value = { user: { ...ADA, role }, credits: {} } as unknown as Me;
}

function detail(overrides: Partial<WorkspaceDetail> = {}): WorkspaceDetail {
	return {
		id: "w1",
		slug: "research",
		name: "Research",
		owner: BO,
		access: "edit",
		orgAccess: "none",
		memberCount: 2,
		members: [{ ...ADA, access: "edit" }],
		teams: [],
		canChangeOrgAccess: true,
		...overrides,
	} as unknown as WorkspaceDetail;
}

const team = (overrides: Partial<WorkspaceTeam> = {}): WorkspaceTeam => ({ id: "t1", name: "Ops", access: "ask", memberCount: 3, archived: false, ...overrides }) as WorkspaceTeam;

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	document.body.innerHTML = "";
});

beforeEach(() => {
	for (const mock of Object.values(mocks)) mock.mockReset();
	signIn();
});

describe("ShareDialog", () => {
	type Request = { kind: "share"; workspace: WorkspaceDetail; onSaved: (workspace: WorkspaceDetail) => void; onGone: () => void };

	function share(workspace = detail()) {
		const request: Request = { kind: "share", workspace, onSaved: vi.fn<(workspace: WorkspaceDetail) => void>(), onGone: vi.fn<() => void>() };
		workspaceDialog.open = true;
		sharing.members.value = workspace.members ?? [];
		sharing.teams.value = workspace.teams ?? [];
		sharing.orgAccess.value = workspace.orgAccess;
		const wrapper = mount(ShareDialog, { props: { request } });
		/** The first row's menu option. */
		const option = (row: string, label: string) => wrapper.get(`[data-slot=${row}]`).findAll(`[data-option='${label}']`)[0];
		return { wrapper, request, option };
	}

	it("hands its changes to the queue, and the queue's calls to the server", async () => {
		const { wrapper, request, option } = share(
			detail({
				members: [
					{ ...ADA, access: "edit" },
					{ ...BO, id: "u9", access: "ask" },
				],
			}),
		);
		expect(wrapper.get("h3").text()).toBe("Share “Research”");
		expect(wrapper.findAll("[data-slot=workspace-member]")[0]?.text()).toContain("You");

		const answer = detail();
		for (const call of [mocks.setMember, mocks.removeMember, mocks.setOrgAccess, mocks.setTeam, mocks.removeTeam, mocks.fetchWorkspace]) call.mockResolvedValue(answer);
		const api = sharing.api;
		if (!api) throw new Error("no queue");
		await api.setMember("u2", "ask");
		await api.removeMember("u2");
		await api.setOrgAccess("ask");
		await api.setTeam("t1", "edit");
		await api.removeTeam("t1");
		await api.refresh();
		expect(mocks.setMember).toHaveBeenCalledWith("w1", "u2", "ask");
		expect(mocks.removeMember).toHaveBeenCalledWith("w1", "u2");
		expect(mocks.setOrgAccess).toHaveBeenCalledWith("w1", "ask");
		expect(mocks.setTeam).toHaveBeenCalledWith("w1", "t1", "edit");
		expect(mocks.removeTeam).toHaveBeenCalledWith("w1", "t1");
		expect(mocks.fetchWorkspace).toHaveBeenCalledWith("w1");

		sharing.events?.saved(answer);
		expect(request.onSaved).toHaveBeenCalledWith(answer);
		sharing.events?.failed("Refused");
		await nextTick();
		expect(wrapper.get("[data-slot=share-error]").text()).toBe("Refused");

		// Another member's role, and removing them.
		const other = wrapper.findAll("[data-slot=workspace-member]")[1];
		await other?.get("[data-option='Can edit']").trigger("click");
		await other?.get("[data-option='Can ask']").trigger("click");
		await other?.get("[data-option=Remove]").trigger("click");
		expect(mocks.setRole).toHaveBeenCalledWith("u9", "edit");
		expect(mocks.setRole).toHaveBeenCalledTimes(1);
		expect(mocks.remove).toHaveBeenCalledWith("u9");
		// Your own Can edit takes nothing from you.
		await option("workspace-member", "Can edit")?.trigger("click");
		expect(mocks.setRole).toHaveBeenCalledTimes(1);
	});

	it("asks before you give yourself Can ask or remove yourself, unless you are an admin of an open workspace", async () => {
		const { option } = share();
		await option("workspace-member", "Can ask")?.trigger("click");
		expect(mocks.confirm).toHaveBeenCalledTimes(1);
		mocks.confirm.mock.calls[0]?.[0].onConfirm();
		expect(mocks.setRole).toHaveBeenCalledWith("u1", "ask");

		await option("workspace-member", "Remove")?.trigger("click");
		expect(mocks.danger.mock.calls[0]?.[0].message).toContain("You will no longer see");
		mocks.danger.mock.calls[0]?.[0].onConfirm();
		expect(mocks.remove).toHaveBeenCalledWith("u1");

		sharing.orgAccess.value = "ask";
		await nextTick();
		await option("workspace-member", "Remove")?.trigger("click");
		expect(mocks.danger.mock.calls[1]?.[0].message).toContain("as everyone can");

		signIn("admin");
		await option("workspace-member", "Can ask")?.trigger("click");
		await option("workspace-member", "Remove")?.trigger("click");
		expect(mocks.confirm).toHaveBeenCalledTimes(1);
		expect(mocks.danger).toHaveBeenCalledTimes(2);
		expect(mocks.setRole).toHaveBeenCalledTimes(2);
	});

	it("closes when access is lost or the workspace is gone, and says so", async () => {
		const { wrapper, request } = share();
		sharing.events?.lost(detail(), "self");
		expect(workspaceDialog.open).toBe(false);
		expect(mocks.toastInfo).not.toHaveBeenCalled();
		sharing.events?.lost(detail(), "changed");
		expect(mocks.toastInfo).toHaveBeenCalledWith("You can no longer share “Research”.");
		sharing.events?.gone();
		expect(request.onGone).toHaveBeenCalled();
		// Closed: a refusal is a toast.
		sharing.events?.failed("Late refusal");
		expect(mocks.toastError).toHaveBeenCalledWith("Late refusal");
		wrapper.unmount();
	});

	it("adds people and teams, as editors when everyone can ask already", async () => {
		const { wrapper } = share();
		const picker = wrapper.getComponent(PeoplePicker);
		picker.vm.$emit("pick", CY);
		picker.vm.$emit("pickTeam", { id: "t2", name: "Design", memberCount: 2 });
		expect(mocks.add).toHaveBeenCalledWith(CY, "ask");
		expect(mocks.addTeam).toHaveBeenCalledWith(expect.objectContaining({ id: "t2" }), "ask");
		sharing.orgAccess.value = "ask";
		await nextTick();
		picker.vm.$emit("pick", CY);
		picker.vm.$emit("pickTeam", { id: "t2", name: "Design", memberCount: 2 });
		expect(mocks.add).toHaveBeenLastCalledWith(CY, "edit");
		expect(mocks.addTeam).toHaveBeenLastCalledWith(expect.objectContaining({ id: "t2" }), "edit");
	});

	it("changes and removes teams, and only removes an archived one", async () => {
		const { wrapper } = share(detail({ teams: [team(), team({ id: "t9", name: "Old", archived: true })] }));
		const rows = wrapper.findAll("[data-slot=workspace-team]");
		expect(rows[1]?.text()).toContain("Old (archived)");
		await rows[0]?.get("[data-option='Can ask']").trigger("click");
		await rows[0]?.get("[data-option='Can edit']").trigger("click");
		await rows[0]?.get("[data-option=Remove]").trigger("click");
		await rows[1]?.get("[data-stub=Button]").trigger("click");
		expect(mocks.setTeamRole).toHaveBeenCalledTimes(1);
		expect(mocks.setTeamRole).toHaveBeenCalledWith("t1", "edit");
		expect(mocks.removeTeamRow.mock.calls).toEqual([["t1"], ["t9"]]);
	});

	it("asks before General access changes, and shows it as text to people who cannot change it", async () => {
		const { wrapper } = share();
		const general = () => wrapper.get("[data-slot=general-access]");
		await general().get("[data-option='Only people added']").trigger("click");
		expect(wrapper.find("[data-slot=general-access-confirm]").exists()).toBe(false);
		await general().get("[data-option='Everyone in the organisation']").trigger("click");
		expect(wrapper.get("[data-slot=general-access-confirm]").text()).toContain("Everyone in the organisation sees it");
		await wrapper.get("[data-slot=general-access-confirm]").findAll("[data-stub=Button]")[0]?.trigger("click");
		expect(wrapper.find("[data-slot=general-access-confirm]").exists()).toBe(false);
		await general().get("[data-option='Everyone in the organisation']").trigger("click");
		await wrapper.get("[data-slot=general-access-confirm]").findAll("[data-stub=Button]")[1]?.trigger("click");
		expect(mocks.setGeneral).toHaveBeenCalledWith("ask");

		sharing.saved.value = detail({ canChangeOrgAccess: false });
		sharing.orgAccess.value = "ask";
		await nextTick();
		expect(general().find("[data-stub=Dropdown]").exists()).toBe(false);
		expect(general().text()).toContain("Only an admin can change this.");
	});

	it("copies the link, says when it could not, and closes with Done", async () => {
		vi.useFakeTimers();
		const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("denied"));
		// Copied, refused, then copied again.
		vi.stubGlobal("navigator", { clipboard: { writeText } });
		const { wrapper } = share(detail({ owner: ADA, members: [{ ...CY, access: "ask" }] }));
		expect(wrapper.text()).toContain("cy@example.com");
		const button = (label: string) => wrapper.findAll("[data-stub=Button]").find((each) => each.text() === label);
		await button("Copy link")?.trigger("click");
		await flushPromises();
		expect(writeText).toHaveBeenCalledWith(expect.stringContaining("research"));
		expect(button("Link copied")).toBeDefined();
		await button("Link copied")?.trigger("click");
		await flushPromises();
		expect(wrapper.get("[data-slot=share-error]").text()).toBe("The link could not be copied.");
		await button("Link copied")?.trigger("click");
		await flushPromises();
		vi.advanceTimersByTime(2000);
		await nextTick();
		expect(button("Copy link")).toBeDefined();
		await button("Done")?.trigger("click");
		expect(workspaceDialog.open).toBe(false);
		wrapper.unmount();
	});

	it("names the person when nobody is signed in", () => {
		me.value = null;
		const { wrapper } = share(detail({ members: [{ ...CY, access: "ask" }] }));
		expect(wrapper.findAll("[data-slot=workspace-member]")[0]?.text()).toContain("cy@example.com");
	});
});

describe("PeoplePicker", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.stubGlobal("matchMedia", () => ({ matches: true }));
	});

	it("searches when it opens and as the query changes, and picks a team or a person", async () => {
		mocks.searchPeople.mockResolvedValue([ADA, BO, CY]);
		mocks.searchTeams.mockResolvedValue([
			{ id: "t1", name: "Ops", memberCount: 1 },
			{ id: "t2", name: "Design", memberCount: 4 },
		] as TeamMatch[]);
		const wrapper = mount(PeoplePicker, { props: { exclude: ["u2"], excludeTeams: ["t2"] } });
		await wrapper.get("[data-combo-close]").trigger("click");
		expect(mocks.searchPeople).not.toHaveBeenCalled();
		await wrapper.get("[data-combo-open]").trigger("click");
		await flushPromises();
		expect(wrapper.findAll("[data-pick]").map((each) => each.attributes("data-pick"))).toEqual(["team:t1", "u1", "u3"]);

		await wrapper.get("[data-query-input]").setValue(" cy ");
		await vi.advanceTimersByTimeAsync(150);
		expect(mocks.searchPeople).toHaveBeenLastCalledWith("cy");

		await wrapper.get("[data-pick='team:t1']").trigger("click");
		expect(wrapper.emitted("pickTeam")?.[0]?.[0]).toMatchObject({ id: "t1" });
		await wrapper.get("[data-pick=u3]").trigger("click");
		expect(wrapper.emitted("pick")?.[0]?.[0]).toEqual(CY);
		// A value it does not know picks nothing.
		await wrapper.get("[data-combo-stray]").trigger("click");
		expect(wrapper.emitted("pick")).toHaveLength(1);
	});

	it("says when nobody matches, shows a failed search, and drops an older answer", async () => {
		let finish: (people: readonly Person[]) => void = () => undefined;
		mocks.searchTeams.mockResolvedValue([]);
		mocks.searchPeople
			.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
			.mockResolvedValueOnce([])
			.mockRejectedValueOnce(new Error("Search is down"));
		const wrapper = mount(PeoplePicker, { props: { exclude: [], excludeTeams: [] } });
		const combo = () => wrapper.get("[data-stub=Combobox]");
		await wrapper.get("[data-combo-open]").trigger("click");
		expect(combo().attributes("data-loading")).toBe("true");
		await wrapper.get("[data-query-input]").setValue("zz");
		await vi.advanceTimersByTimeAsync(150);
		finish([ADA]);
		await flushPromises();
		expect(wrapper.find("[data-pick]").exists()).toBe(false);
		expect(combo().attributes("data-empty")).toBe("Nobody matches");

		await wrapper.get("[data-query-input]").setValue("");
		await vi.advanceTimersByTimeAsync(150);
		await flushPromises();
		expect(combo().attributes("data-empty")).toBe("Search is down");
	});
});

describe("WorkspacePeopleMenu", () => {
	it("shows overlapping colored avatars, overflow count, and lists owner, members, and teams", async () => {
		const wrapper = mount(WorkspacePeopleMenu, {
			props: {
				detail: detail({
					access: "owner",
					canShare: true,
					owner: ADA,
					members: [
						{ ...BO, access: "ask" },
						{ ...CY, access: "edit" },
					],
					teams: [team(), team({ id: "t9", name: "Old", archived: true })],
				}),
			},
		});
		expect(wrapper.find("[data-slot=workspace-people-add]").exists()).toBe(true);
		expect(wrapper.get("[data-slot=workspace-people-trigger]").text()).toContain("+2");
		expect(wrapper.findAll("[data-stub=Avatar]").some((avatar) => avatar.attributes("data-theme") === "blue")).toBe(true);
		expect(wrapper.text()).toContain("Owner");
		expect(wrapper.text()).toContain("Old (archived)");
		expect(wrapper.text()).toContain("No access");

		await wrapper.get("[data-slot=workspace-share-action]").trigger("click");
		expect(wrapper.emitted("share")).toHaveLength(1);
	});

	it("counts hidden members for non-sharers and opens a BottomSheet on phones", async () => {
		const asking = mount(WorkspacePeopleMenu, { props: { detail: detail({ members: undefined, access: "ask", canShare: false, memberCount: 3 }) } });
		expect(asking.find("[data-slot=workspace-people-add]").exists()).toBe(false);
		expect(asking.text()).toContain("2 more people");

		const open = mount(WorkspacePeopleMenu, { props: { detail: detail({ members: undefined, access: "ask", canShare: false, orgAccess: "ask", memberCount: 1 }) } });
		expect(open.text()).toContain("1 more person");

		const none = mount(WorkspacePeopleMenu, { props: { detail: detail({ members: undefined, access: "none", canShare: false, memberCount: 0 }) } });
		expect(none.text()).not.toContain("more");

		me.value = null;
		const phone = mount(WorkspacePeopleMenu, { props: { detail: detail({ members: undefined, access: "owner", canShare: true }), phone: true } });
		await phone.get("[data-slot=workspace-people-trigger]").trigger("click");
		await nextTick();
		expect(phone.get("[data-stub=BottomSheet]").text()).toContain("You");
		await phone.get("[data-slot=workspace-share-action]").trigger("click");
		// Share waits for the sheet to leave, so the sheet can't take focus from it.
		expect(phone.find("[data-stub=BottomSheet]").exists()).toBe(false);
		expect(phone.emitted("share")).toBeUndefined();
		await vi.waitFor(() => expect(phone.emitted("share")).toHaveLength(1));
	});
});
