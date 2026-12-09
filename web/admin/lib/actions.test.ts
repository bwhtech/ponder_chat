import { afterEach, describe, expect, it, vi } from "vitest";
import type { Person } from "../api";

type DialogArgs = { title: string; message: string; confirmLabel?: string; onConfirm: (context: { values: Record<string, unknown> }) => Promise<void> };

const mocks = vi.hoisted(() => {
	const ok = () => vi.fn((_input?: unknown) => Promise.resolve({}));
	return {
		dialog: { confirm: vi.fn((_args: DialogArgs) => undefined), danger: vi.fn((_args: DialogArgs) => undefined), prompt: vi.fn((_args: DialogArgs) => undefined) },
		toast: { success: vi.fn((_message: string) => undefined), error: vi.fn((_message: string) => undefined) },
		refreshCounts: vi.fn(() => Promise.resolve()),
		send: ok(),
		cancel: ok(),
		role: ok(),
		signOut: ok(),
		unlink: ok(),
		ban: ok(),
		unban: ok(),
	};
});

vi.mock("frappe-ui", () => ({ dialog: mocks.dialog, toast: mocks.toast }));
vi.mock("../store", () => ({ refreshCounts: mocks.refreshCounts }));
vi.mock("../api", () => ({
	unwrap: async (call: Promise<unknown>) => call,
	admin: {
		invites: { ":email": { send: { $post: mocks.send }, $delete: mocks.cancel } },
		people: {
			":id": {
				role: { $put: mocks.role },
				"sign-out": { $post: mocks.signOut },
				microsoft: { $delete: mocks.unlink },
				ban: { $post: mocks.ban },
				unban: { $post: mocks.unban },
			},
		},
	},
}));

const { personActions } = await import("./actions");

function person(fields: Record<string, unknown>): Person {
	return { id: "u/1", name: "Ana", email: "ana+x@example.com", role: "user", status: "active", microsoft: false, ...fields } as unknown as Person;
}

function handlers() {
	return { openCredits: vi.fn((_person: Person) => undefined), changed: vi.fn(() => undefined) };
}

const labels = (actions: { label: string }[]) => actions.map((action) => action.label);
const pick = (actions: { label: string; onClick: () => void }[], label: string) => {
	const action = actions.find((each) => each.label === label);
	if (!action) throw new Error(`No action ${label}`);
	return action;
};
const lastArgs = (fn: { mock: { calls: [DialogArgs][] } }) => {
	const args = fn.mock.calls.at(-1)?.[0];
	if (!args) throw new Error("No dialog");
	return args;
};
const flush = () => new Promise((resolve) => setTimeout(resolve));

afterEach(() => vi.clearAllMocks());

describe("personActions for an invited person", () => {
	it("offers credits, resend, activity and cancel", () => {
		const actions = personActions(person({ status: "invited" }), { ...handlers(), activity: vi.fn() });
		expect(labels(actions)).toEqual(["Set daily credits", "Email the invite again", "Admin activity", "Cancel invite"]);
	});

	it("opens credits and the activity log", () => {
		const own = { ...handlers(), activity: vi.fn((_person: Person) => undefined) };
		const target = person({ status: "invited" });
		const actions = personActions(target, own);
		pick(actions, "Set daily credits").onClick();
		pick(actions, "Admin activity").onClick();
		expect(own.openCredits).toHaveBeenCalledWith(target);
		expect(own.activity).toHaveBeenCalledWith(target);
	});

	it("emails the invite again, by its encoded email", async () => {
		pick(personActions(person({ status: "invited" }), handlers()), "Email the invite again").onClick();
		await flush();
		expect(mocks.send).toHaveBeenCalledWith({ param: { email: "ana%2Bx%40example.com" } });
		expect(mocks.toast.success).toHaveBeenCalledWith("Sent to ana+x@example.com");
	});

	it("shows the error when the email fails", async () => {
		mocks.send.mockRejectedValueOnce(new Error("Mail is down"));
		pick(personActions(person({ status: "invited" }), handlers()), "Email the invite again").onClick();
		await flush();
		expect(mocks.toast.error).toHaveBeenCalledWith("Mail is down");
	});

	it("cancels the invite, then leaves the page when it can", async () => {
		const own = { ...handlers(), removed: vi.fn(() => undefined) };
		pick(personActions(person({ status: "invited" }), own), "Cancel invite").onClick();
		const args = lastArgs(mocks.dialog.danger);
		expect(args.title).toBe("Cancel the invite for ana+x@example.com?");
		await args.onConfirm({ values: {} });
		expect(mocks.cancel).toHaveBeenCalledWith({ param: { email: "ana%2Bx%40example.com" } });
		expect(mocks.refreshCounts).toHaveBeenCalled();
		expect(own.removed).toHaveBeenCalled();
		expect(own.changed).not.toHaveBeenCalled();
	});

	it("cancels the invite and reloads without a removed handler", async () => {
		const own = handlers();
		pick(personActions(person({ status: "invited" }), own), "Cancel invite").onClick();
		await lastArgs(mocks.dialog.danger).onConfirm({ values: {} });
		expect(own.changed).toHaveBeenCalled();
	});
});

describe("personActions for an account", () => {
	it("offers the full menu for a linked admin with extras", () => {
		const actions = personActions(person({ role: "admin", microsoft: true }), { ...handlers(), giveExtra: vi.fn(), activity: vi.fn() });
		expect(labels(actions)).toEqual([
			"Set daily credits",
			"Give extra credits today",
			"Remove admin role",
			"Sign out everywhere",
			"Unlink Microsoft account",
			"Admin activity",
			"Ban",
		]);
	});

	it("offers the short menu for a banned user", () => {
		expect(labels(personActions(person({ status: "banned" }), handlers()))).toEqual(["Set daily credits", "Make admin", "Sign out everywhere", "Unban"]);
	});

	it("gives extra credits", () => {
		const own = { ...handlers(), giveExtra: vi.fn((_person: Person) => undefined) };
		const target = person({});
		pick(personActions(target, own), "Give extra credits today").onClick();
		expect(own.giveExtra).toHaveBeenCalledWith(target);
	});

	it("makes a user an admin", async () => {
		const own = handlers();
		pick(personActions(person({}), own), "Make admin").onClick();
		const args = lastArgs(mocks.dialog.confirm);
		expect(args).toMatchObject({ title: "Make Ana an admin?", confirmLabel: "Make admin" });
		await args.onConfirm({ values: {} });
		expect(mocks.role).toHaveBeenCalledWith({ param: { id: "u%2F1" }, json: { role: "admin" } });
		expect(mocks.toast.success).toHaveBeenCalledWith("Ana is now an admin");
		expect(own.changed).toHaveBeenCalled();
	});

	it("removes the admin role", async () => {
		pick(personActions(person({ role: "admin" }), handlers()), "Remove admin role").onClick();
		const args = lastArgs(mocks.dialog.confirm);
		expect(args).toMatchObject({ title: "Remove Ana's admin role?", confirmLabel: "Remove admin role" });
		expect(args.message).toContain("no longer open this page");
		await args.onConfirm({ values: {} });
		expect(mocks.role).toHaveBeenCalledWith({ param: { id: "u%2F1" }, json: { role: "user" } });
		expect(mocks.toast.success).toHaveBeenCalledWith("Ana is no longer an admin");
	});

	it("signs out everywhere, counting the sessions when known", async () => {
		const own = handlers();
		pick(personActions(person({}), own), "Sign out everywhere").onClick();
		expect(lastArgs(mocks.dialog.confirm).message).toContain("This ends all their sessions.");
		pick(personActions(person({}), { ...own, sessions: 1 }), "Sign out everywhere").onClick();
		expect(lastArgs(mocks.dialog.confirm).message).toContain("This ends their 1 session.");
		pick(personActions(person({}), { ...own, sessions: 3 }), "Sign out everywhere").onClick();
		const args = lastArgs(mocks.dialog.confirm);
		expect(args.message).toContain("This ends their 3 sessions.");
		await args.onConfirm({ values: {} });
		expect(mocks.signOut).toHaveBeenCalledWith({ param: { id: "u%2F1" } });
		expect(mocks.toast.success).toHaveBeenCalledWith("Ana is signed out");
		expect(own.changed).toHaveBeenCalled();
	});

	it("unlinks the Microsoft account", async () => {
		const own = handlers();
		pick(personActions(person({ microsoft: true }), own), "Unlink Microsoft account").onClick();
		await lastArgs(mocks.dialog.confirm).onConfirm({ values: {} });
		expect(mocks.unlink).toHaveBeenCalledWith({ param: { id: "u%2F1" } });
		expect(mocks.toast.success).toHaveBeenCalledWith("Unlinked Ana's Microsoft account");
		expect(own.changed).toHaveBeenCalled();
	});

	it("bans forever or for some days", async () => {
		const own = handlers();
		pick(personActions(person({}), own), "Ban").onClick();
		const args = lastArgs(mocks.dialog.prompt);
		expect(args.title).toBe("Ban Ana?");
		await args.onConfirm({ values: { until: "forever", reason: "Spam" } });
		expect(mocks.ban).toHaveBeenLastCalledWith({ param: { id: "u%2F1" }, json: { reason: "Spam", days: null } });
		await args.onConfirm({ values: { until: "7" } });
		expect(mocks.ban).toHaveBeenLastCalledWith({ param: { id: "u%2F1" }, json: { reason: "", days: 7 } });
		expect(mocks.toast.success).toHaveBeenCalledWith("Ana is banned");
		expect(own.changed).toHaveBeenCalledTimes(2);
	});

	it("unbans, and shows the error when that fails", async () => {
		const own = handlers();
		pick(personActions(person({ status: "banned" }), own), "Unban").onClick();
		await flush();
		expect(mocks.unban).toHaveBeenCalledWith({ param: { id: "u%2F1" } });
		expect(mocks.toast.success).toHaveBeenCalledWith("Ana can sign in again");
		expect(own.changed).toHaveBeenCalled();

		mocks.unban.mockRejectedValueOnce(new Error("Nope"));
		pick(personActions(person({ status: "banned" }), own), "Unban").onClick();
		await flush();
		expect(mocks.toast.error).toHaveBeenCalledWith("Nope");
	});
});
