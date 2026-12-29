// @vitest-environment happy-dom
import { flushPromises, mount, RouterLinkStub, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillDetail } from "../api";
import { isMobile } from "../lib/viewport";
import SkillEdit from "./SkillEdit.vue";

/** Light stand-ins for frappe-ui and the child components: they draw their text and slots, and pass clicks and v-model updates on. */
const kit = vi.hoisted(() => {
	type Vue = typeof import("vue");
	type Slots = import("vue").Slots;
	type VNodeChild = import("vue").VNodeChild;
	type Item = Record<string, unknown>;
	/** The props each stub was last drawn with, by its name, for a test to read or to call its listeners. */
	const seen = new Map<string, Item>();
	const isRecord = (value: unknown): value is Item => typeof value === "object" && value !== null;
	const invoke = (fn: unknown, ...args: unknown[]): unknown => (typeof fn === "function" ? (fn as (...a: unknown[]) => unknown)(...args) : undefined);
	const list = (value: unknown): Item[] => {
		const items: unknown[] = Array.isArray(value) ? value : [];
		return items.filter(isRecord);
	};
	const text = (value: unknown) => (typeof value === "string" || typeof value === "number" ? String(value) : undefined);
	const TEXT = ["title", "label", "description", "body", "subtitle", "text", "value"];
	const build = (vue: Vue) => {
		const { camelize, defineComponent, h } = vue;
		// Attributes keep the template's spelling, such as primary-action: both spellings are read.
		const both = (attrs: Item): Item => ({ ...attrs, ...Object.fromEntries(Object.entries(attrs).map(([key, value]) => [camelize(key), value])) });
		const all = (slots: Slots, props?: Item) => Object.values(slots).flatMap((slot) => (typeof slot === "function" ? slot(props) : []));
		const texts = (attrs: Item) =>
			TEXT.flatMap((key) => {
				const value = text(attrs[key]);
				return value === undefined ? [] : [h("span", { "data-attr": key }, value)];
			});
		const data = (attrs: Item) => Object.fromEntries(Object.entries(attrs).filter(([key]) => key.startsWith("data-")));
		const component = (name: string, render: (attrs: Item, slots: Slots) => VNodeChild) =>
			defineComponent({
				name,
				inheritAttrs: false,
				setup:
					(_, { attrs, slots }) =>
					() => {
						const given = both(attrs);
						seen.set(name, given);
						return render(given, slots);
					},
			});
		const generic = (name: string) =>
			component(name, (attrs, slots) =>
				h(
					"div",
					{
						...data(attrs),
						class: attrs.class,
						"data-stub": name,
						"data-route": text(attrs.route),
						"aria-label": text(attrs["aria-label"]),
						onClick: (event: Event) => invoke(attrs.onClick, event),
					},
					[...texts(attrs), ...list(attrs.items).map((item) => h("span", { "data-item": "" }, text(item.label))), ...all(slots)],
				),
			);
		const Button = component("Button", (attrs, slots) =>
			h(
				"button",
				{
					"data-stub": "Button",
					type: attrs.type === "submit" ? "submit" : "button",
					disabled: attrs.disabled === true || attrs.disabled === "",
					"aria-label": text(attrs["aria-label"]),
					"data-route": text(attrs.route),
					onClick: (event: Event) => invoke(attrs.onClick, event),
				},
				[text(attrs.label) ?? "", ...all(slots)],
			),
		);
		const Dropdown = component("Dropdown", (attrs, slots) =>
			h("div", { "data-stub": "Dropdown" }, [
				...all(slots),
				...list(attrs.options).map((option) => h("button", { "data-option": text(option.label), onClick: () => invoke(option.onClick) }, text(option.label))),
			]),
		);
		const TabButtons = component("TabButtons", (attrs, slots) =>
			h(
				"div",
				{ "data-stub": "TabButtons", "data-value": text(attrs.modelValue) },
				list(attrs.options).map((option) =>
					h("button", { "data-tab": text(option.value), onClick: () => invoke(attrs["onUpdate:modelValue"], option.value) }, [
						text(option.label) ?? "",
						...(slots.suffix?.({ button: option }) ?? []),
					]),
				),
			),
		);
		const input = (name: string, tag: "input" | "textarea" = "input") =>
			component(name, (attrs, slots) =>
				h("div", { "data-stub": name }, [
					h(tag, {
						value: text(attrs.modelValue) ?? "",
						"aria-label": text(attrs["aria-label"]) ?? text(attrs.label),
						onInput: (event: Event) => invoke(attrs["onUpdate:modelValue"], (event.target as HTMLInputElement).value),
					}),
					...texts(attrs),
					...all(slots),
				]),
			);
		const Switch = component("Switch", (attrs) =>
			h("button", {
				"data-stub": "Switch",
				role: "switch",
				"aria-checked": String(attrs.modelValue === true),
				"aria-label": text(attrs["aria-label"]) ?? text(attrs.label),
				onClick: () => invoke(attrs["onUpdate:modelValue"], attrs.modelValue !== true),
			}),
		);
		const Alert = component("Alert", (attrs, slots) => {
			const action = isRecord(attrs.primaryAction) ? attrs.primaryAction : null;
			return h("div", { "data-stub": "Alert" }, [
				...texts(attrs),
				...all(slots),
				action ? h("button", { "data-action": "primary", onClick: () => invoke(action.onClick) }, text(action.label)) : null,
			]);
		});
		const ListRows = component("ListRows", (attrs, slots) =>
			h(
				"div",
				{ "data-stub": "ListRows" },
				list(attrs.items).flatMap((item) => slots.default?.({ item }) ?? []),
			),
		);
		return {
			generic,
			input,
			frappe: {
				Alert,
				Avatar: generic("Avatar"),
				Badge: generic("Badge"),
				Breadcrumbs: generic("Breadcrumbs"),
				Button,
				Dropdown,
				FormControl: input("FormControl"),
				PageHeader: generic("PageHeader"),
				PageHeaderBackButton: generic("PageHeaderBackButton"),
				PageHeaderMobile: generic("PageHeaderMobile"),
				Select: input("Select"),
				Skeleton: generic("Skeleton"),
				Switch,
				TabButtons,
				TextInput: input("TextInput"),
				Tooltip: generic("Tooltip"),
			},
			lists: {
				List: generic("List"),
				ListCell: generic("ListCell"),
				ListHeader: generic("ListHeader"),
				ListHeaderCell: generic("ListHeaderCell"),
				ListHeaderCellSort: generic("ListHeaderCellSort"),
				ListRow: generic("ListRow"),
				ListRows,
			},
			charts: { BarChart: generic("BarChart"), DonutChart: generic("DonutChart"), NumberCard: generic("NumberCard") },
		};
	};
	class ApiError extends Error {
		readonly status: number;
		readonly errors: string[];
		constructor(message: string, status: number, errors: string[] = []) {
			super(message);
			this.status = status;
			this.errors = errors;
		}
	}
	const unwrap = async (call: unknown): Promise<unknown> => await call;
	const toast = { success: vi.fn<(message: string) => void>(), error: vi.fn<(message: string) => void>(), info: vi.fn<(message: string) => void>() };
	const dialog = { danger: vi.fn<(options: Item) => void>(), confirm: vi.fn<(options: Item) => void>() };
	return { build, invoke, isRecord, seen, ApiError, unwrap, toast, dialog };
});

const api = vi.hoisted(() => ({
	get: vi.fn<(args: unknown) => Promise<unknown>>(),
	put: vi.fn<(args: unknown) => Promise<unknown>>(),
	remove: vi.fn<(args: unknown) => Promise<unknown>>(),
}));
const router = vi.hoisted(() => ({ push: vi.fn<(to: unknown) => Promise<void>>(), leave: { guard: undefined as unknown } }));

vi.mock("frappe-ui", async () => ({ ...kit.build(await import("vue")).frappe, toast: kit.toast, dialog: kit.dialog }));
vi.mock("frappe-ui-ai-elements", async () => ({ Response: kit.build(await import("vue")).generic("Response") }));
vi.mock("vue-router", () => ({
	useRouter: () => router,
	onBeforeRouteLeave: (guard: unknown) => {
		router.leave.guard = guard;
	},
}));
vi.mock("../api", () => ({
	ApiError: kit.ApiError,
	unwrap: kit.unwrap,
	admin: { skills: { ":id": { $get: api.get, $put: api.put, $delete: api.remove } } },
}));
vi.mock("../lib/viewport", async () => ({ isMobile: (await import("vue")).ref(false) }));
vi.mock("../components/NewSkillDialog.vue", async () => ({ default: kit.build(await import("vue")).generic("NewSkillDialog") }));
vi.mock("../../MarkdownEditor.vue", async () => ({ default: kit.build(await import("vue")).input("MarkdownEditor", "textarea") }));
vi.mock("../../EmptyState.vue", async () => ({ default: kit.build(await import("vue")).generic("EmptyState") }));

function skillOf(overrides: Partial<SkillDetail> = {}): SkillDetail {
	return {
		id: 7,
		name: "meeting-notes",
		description: "Notes from a meeting",
		automatic: true,
		enabled: true,
		updatedAt: "2026-12-01T10:00:00.000Z",
		updatedBy: "Grace",
		body: "Write the notes as a list.",
		source: "---\nname: meeting-notes\n---\nWrite the notes as a list.",
		...overrides,
	};
}

/** A promise the test settles by hand, to answer loads out of order. */
function deferred() {
	let resolve: (value: unknown) => void = () => undefined;
	let reject: (reason: unknown) => void = () => undefined;
	const promise = new Promise<unknown>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

const button = (w: VueWrapper, label: string) => {
	const found = w.findAll("button").find((b) => b.text() === label || b.attributes("aria-label") === label || b.attributes("data-option") === label);
	if (!found) throw new Error(`No button ${label}`);
	return found;
};
/** A prop the page last gave the stub `name`. */
const attr = (name: string, key: string): unknown => kit.seen.get(name)?.[key];
/** Emits `event` from the stub `name`, as the real component would. */
const emit = (name: string, event: string, ...args: unknown[]): unknown => kit.invoke(attr(name, `on${event[0]?.toUpperCase() ?? ""}${event.slice(1)}`), ...args);
let wrapper: VueWrapper | undefined;
function open(id = "7") {
	wrapper = mount(SkillEdit, { props: { id }, global: { components: { RouterLink: RouterLinkStub } } });
	return wrapper;
}
const field = (w: VueWrapper, label: string) => w.find(`input[aria-label="${label}"]`);
const body = (w: VueWrapper) => w.find('[data-stub="MarkdownEditor"] textarea');
const saveButton = (w: VueWrapper) => button(w, "Save");
const leave = (): unknown => kit.invoke(router.leave.guard);

beforeEach(() => {
	isMobile.value = false;
	vi.clearAllMocks();
	kit.seen.clear();
	router.leave.guard = undefined;
});
afterEach(() => {
	wrapper?.unmount();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("SkillEdit page", () => {
	it("shows the loading frame, then the skill in its fields", async () => {
		const answer = deferred();
		api.get.mockReturnValueOnce(answer.promise);
		const w = open();
		expect(w.find('[aria-busy="true"]').exists()).toBe(true);
		expect(saveButton(w).attributes("disabled")).toBeDefined();
		expect(api.get).toHaveBeenCalledWith({ param: { id: "7" } });

		answer.resolve(skillOf());
		await flushPromises();
		expect(w.find('[aria-busy="true"]').exists()).toBe(false);
		expect(w.text()).toContain("Meeting notes");
		expect(w.text()).toContain("Instructions · 6 words");
		expect(field(w, "Name").element).toHaveProperty("value", "meeting-notes");
		expect(field(w, "Description").element).toHaveProperty("value", "Notes from a meeting");
		expect(w.text()).toContain("People type $meeting-notes to use it.");
		expect(w.text()).toContain("20 of 300 characters.");
		expect(w.text()).toContain("- meeting-notes: Notes from a meeting");
		expect(w.text()).toContain("Grace,");
		expect(w.text()).not.toContain("Not saved");
		expect(saveButton(w).attributes("disabled")).toBeDefined();
		expect(w.find('[data-stub="Alert"]').exists()).toBe(false);
	});

	it("keeps a typed name as a skill name, and saves the changes", async () => {
		api.get.mockResolvedValueOnce(skillOf({ updatedBy: null }));
		const w = open();
		await flushPromises();
		expect(w.text()).not.toContain("Grace,");

		await field(w, "Name").setValue("Meeting Notes 2");
		await flushPromises();
		expect(field(w, "Name").element).toHaveProperty("value", "meeting-notes-2");
		expect(w.text()).toContain("Not saved");
		expect(saveButton(w).attributes("disabled")).toBeUndefined();

		api.put.mockResolvedValueOnce(skillOf({ name: "meeting-notes-2", updatedAt: "2026-12-02T10:00:00.000Z" }));
		await saveButton(w).trigger("click");
		await flushPromises();
		expect(api.put).toHaveBeenCalledWith({
			param: { id: "7" },
			json: {
				name: "meeting-notes-2",
				description: "Notes from a meeting",
				automatic: true,
				body: "Write the notes as a list.",
				enabled: true,
				expectedUpdatedAt: "2026-12-01T10:00:00.000Z",
			},
		});
		expect(kit.toast.success).toHaveBeenCalledWith("Saved. New replies use it now.");
		expect(w.text()).not.toContain("Not saved");
		expect(w.text()).toContain("Meeting notes 2");

		await w.find('[data-stub="Switch"][aria-label="On for everyone"]').trigger("click");
		api.put.mockResolvedValueOnce(skillOf({ name: "meeting-notes-2", enabled: false }));
		await saveButton(w).trigger("click");
		await flushPromises();
		expect(kit.toast.success).toHaveBeenCalledWith("Saved");
	});

	it("lists what to fix, and does not save until it is fixed", async () => {
		api.get.mockResolvedValueOnce(skillOf());
		const w = open();
		await flushPromises();
		await field(w, "Description").setValue("");
		await field(w, "Name").setValue("");
		expect(w.text()).toContain("Fix before you save");
		expect(w.text()).toContain("Add a name.");
		expect(w.text()).toContain("People type $name to use it.");
		expect(w.text()).toContain("- name: …");
		await saveButton(w).trigger("click");
		expect(kit.toast.error).toHaveBeenCalledWith("Add a name.");
		expect(api.put).not.toHaveBeenCalled();
	});

	it("shows the server's reasons for a refusal until the next change, and toasts other failures", async () => {
		api.get.mockResolvedValueOnce(skillOf());
		const w = open();
		await flushPromises();
		await field(w, "Description").setValue("Better notes");

		api.put.mockRejectedValueOnce(new kit.ApiError("Could not save", 409, ["Someone else changed it."]));
		await saveButton(w).trigger("click");
		await flushPromises();
		expect(kit.toast.error).toHaveBeenCalledWith("Could not save");
		expect(w.text()).toContain("Someone else changed it.");

		await field(w, "Description").setValue("Better notes!");
		await flushPromises();
		expect(w.text()).not.toContain("Someone else changed it.");

		api.put.mockRejectedValueOnce(new kit.ApiError("Refused", 400));
		await saveButton(w).trigger("click");
		await flushPromises();
		expect(kit.toast.error).toHaveBeenCalledWith("Refused");
		expect(w.find('[data-stub="Alert"]').exists()).toBe(false);

		api.put.mockRejectedValueOnce(new Error("Offline"));
		await saveButton(w).trigger("click");
		await flushPromises();
		expect(kit.toast.error).toHaveBeenCalledWith("Offline");
	});

	it("fills in the fields from a whole SKILL.md pasted into the instructions", async () => {
		api.get.mockResolvedValueOnce(skillOf());
		const w = open();
		await flushPromises();
		await body(w).setValue("---\nname: Weekly Report\ndescription: Builds the weekly report\ndisable-model-invocation: true\n---\nGather the numbers.");
		await flushPromises();
		expect(kit.toast.info).toHaveBeenCalledWith("Took the name, description and kind from the pasted file");
		expect(field(w, "Name").element).toHaveProperty("value", "weekly-report");
		expect(field(w, "Description").element).toHaveProperty("value", "Builds the weekly report");
		expect(body(w).element).toHaveProperty("value", "Gather the numbers.");
		expect(w.text()).toContain("Nothing. The skill is not in the instructions until someone asks for it.");

		await body(w).setValue("---\nother: x\n---\nJust steps.");
		await flushPromises();
		expect(field(w, "Name").element).toHaveProperty("value", "weekly-report");
		expect(field(w, "Description").element).toHaveProperty("value", "Builds the weekly report");

		await body(w).setValue("No frontmatter here");
		await flushPromises();
		expect(kit.toast.info).toHaveBeenCalledTimes(2);
	});

	it("previews the instructions, or says there are none", async () => {
		api.get.mockResolvedValueOnce(skillOf());
		const w = open();
		await flushPromises();
		await w.find('[data-tab="preview"]').trigger("click");
		await vi.waitFor(() => expect(attr("Response", "content")).toBe("Write the notes as a list."));
		await w.find('[data-tab="edit"]').trigger("click");
		await body(w).setValue("   ");
		await w.find('[data-tab="preview"]').trigger("click");
		expect(w.text()).toContain("No instructions yet.");
		expect(w.text()).toContain("Instructions · 0 words");

		await w.find('[data-stub="Switch"][aria-label="Ponder can use it on its own"]').trigger("click");
		expect(w.text()).toContain("Nothing. The skill is not in the instructions until someone asks for it.");
	});

	it("downloads the saved file, duplicates and deletes from the menu", async () => {
		api.get.mockResolvedValueOnce(skillOf());
		const w = open();
		await flushPromises();

		const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:skill");
		const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
		const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
		await button(w, "Download SKILL.md").trigger("click");
		expect(create).toHaveBeenCalledOnce();
		expect(click).toHaveBeenCalledOnce();
		expect(revoke).toHaveBeenCalledWith("blob:skill");

		await button(w, "Duplicate").trigger("click");
		expect(attr("NewSkillDialog", "open")).toBe(true);
		expect(attr("NewSkillDialog", "from")).toEqual(skillOf());
		emit("NewSkillDialog", "update:open", false);
		await flushPromises();
		expect(attr("NewSkillDialog", "open")).toBe(false);

		await field(w, "Description").setValue("Unsaved change");
		await button(w, "Delete").trigger("click");
		const options = kit.dialog.danger.mock.calls[0]?.[0];
		expect(options?.title).toBe("Delete Meeting notes?");
		api.remove.mockResolvedValueOnce({});
		await kit.invoke(options?.onConfirm);
		expect(api.remove).toHaveBeenCalledWith({ param: { id: "7" } });
		expect(kit.toast.success).toHaveBeenCalledWith("Deleted Meeting notes");
		expect(router.push).toHaveBeenCalledWith("/skills");
		await flushPromises();
		expect(w.text()).not.toContain("Not saved");
	});

	it("asks before leaving with unsaved changes, and before closing the tab", async () => {
		api.get.mockResolvedValueOnce(skillOf());
		const w = open();
		await flushPromises();
		const confirm = vi.fn<(message: string) => boolean>(() => false);
		vi.stubGlobal("confirm", confirm);

		expect(leave()).toBe(true);
		const clean = new Event("beforeunload", { cancelable: true });
		window.dispatchEvent(clean);
		expect(clean.defaultPrevented).toBe(false);

		await field(w, "Description").setValue("Changed");
		expect(leave()).toBe(false);
		expect(confirm).toHaveBeenCalledWith("Leave without saving your changes to this skill?");
		const dirty = new Event("beforeunload", { cancelable: true });
		window.dispatchEvent(dirty);
		expect(dirty.defaultPrevented).toBe(true);

		const remove = vi.spyOn(window, "removeEventListener");
		w.unmount();
		wrapper = undefined;
		expect(remove).toHaveBeenCalledWith("beforeunload", expect.any(Function));
	});

	it("saves with Cmd or Ctrl+S when there are changes", async () => {
		api.get.mockResolvedValueOnce(skillOf());
		const w = open();
		await flushPromises();
		const root = w.find("div");

		await root.trigger("keydown", { key: "s", ctrlKey: true });
		await root.trigger("keydown", { key: "x", metaKey: true });
		await root.trigger("keydown", { key: "s" });
		expect(api.put).not.toHaveBeenCalled();

		await field(w, "Description").setValue("Changed");
		const answer = deferred();
		api.put.mockReturnValueOnce(answer.promise);
		await root.trigger("keydown", { key: "s", metaKey: true });
		await root.trigger("keydown", { key: "s", ctrlKey: true });
		expect(api.put).toHaveBeenCalledOnce();
		answer.resolve(skillOf({ description: "Changed" }));
		await flushPromises();
		expect(kit.toast.success).toHaveBeenCalledOnce();
	});

	it("says a deleted skill was deleted, with no retry", async () => {
		api.get.mockRejectedValueOnce(new kit.ApiError("Not found", 404));
		const w = open();
		await flushPromises();
		expect(w.text()).toContain("This skill was deleted");
		expect(w.findAll("button").some((b) => b.text() === "Try again")).toBe(false);
		expect(w.findAll("button").some((b) => b.text() === "Save")).toBe(false);
		expect(button(w, "Back to skills").attributes("data-route")).toBe("/skills");
	});

	it("shows a failure to load, tries again, and loads another skill when the id changes", async () => {
		api.get.mockRejectedValueOnce(new Error("Server down"));
		const w = open();
		await flushPromises();
		expect(w.text()).toContain("The skill could not load");
		expect(w.text()).toContain("Server down");

		api.get.mockResolvedValueOnce(skillOf());
		await button(w, "Try again").trigger("click");
		await flushPromises();
		expect(w.text()).toContain("Meeting notes");

		api.get.mockResolvedValueOnce(skillOf({ id: 8, name: "tone" }));
		await w.setProps({ id: "8" });
		await flushPromises();
		expect(api.get).toHaveBeenLastCalledWith({ param: { id: "8" } });
		expect(w.text()).toContain("Tone");
	});

	it("draws the phone header with the skill's name and a Save button", async () => {
		isMobile.value = true;
		const answer = deferred();
		api.get.mockReturnValueOnce(answer.promise);
		const w = open();
		expect(w.find('[data-stub="PageHeaderMobile"]').text()).toContain("Skill");
		answer.resolve(skillOf());
		await flushPromises();
		expect(w.find('[data-stub="PageHeaderMobile"]').text()).toContain("Meeting notes");
		expect(button(w, "Back to skills").attributes("data-route")).toBe("/skills");
		await field(w, "Description").setValue("Changed");
		api.put.mockResolvedValueOnce(skillOf({ description: "Changed" }));
		await saveButton(w).trigger("click");
		await flushPromises();
		expect(api.put).toHaveBeenCalledOnce();
	});
});
