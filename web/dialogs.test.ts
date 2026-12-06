import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { dialog as frappeDialog } from "frappe-ui";
import type { PendingDialog } from "./dialogs";

type Args = { title: string; onConfirm?: () => void; onCancel?: () => void };
/** Arguments that fit each kind of dialog, so one helper makes them for all three. */
type EveryArgs = Parameters<(typeof frappeDialog)["confirm"]>[0] & Parameters<(typeof frappeDialog)["prompt"]>[0] & Parameters<(typeof frappeDialog)["danger"]>[0];
const host = vi.hoisted(() => ({
	dialog: { confirm: vi.fn((_args: Args) => undefined), prompt: vi.fn((_args: Args) => undefined), danger: vi.fn((_args: Args) => undefined) },
}));

/** The dialogs' chunk: loads, or fails as offline would. */
function hostLoads(loads: boolean) {
	vi.doMock("./dialogs-host", () => {
		if (!loads) throw new Error("offline");
		return { dialog: host.dialog, Dialogs: {} };
	});
}

let dialogs: typeof import("./dialogs");

beforeEach(async () => {
	vi.resetModules();
	hostLoads(true);
	dialogs = await import("./dialogs");
});
afterEach(() => vi.clearAllMocks());

/** The dialogs' chunk has come, or failed, and open() has handled it. */
async function settled() {
	await dialogs.loadDialogs().catch(() => undefined);
	await new Promise((resolve) => setTimeout(resolve));
}
const args = (title: string, onCancel?: () => void) => ({ title, message: "", onConfirm: () => undefined, onCancel }) as unknown as EveryArgs;

describe("dialog", () => {
	it("shows a stand-in until the code comes, then the real dialog", async () => {
		const confirm = args("Sure?");
		dialogs.dialog.confirm(confirm);
		expect(dialogs.dialogsWanted.value).toBe(true);
		expect(dialogs.pendingDialog.value).toEqual({ kind: "confirm", args: confirm });
		await settled();
		expect(dialogs.pendingDialog.value).toBeNull();
		expect(host.dialog.confirm).toHaveBeenCalledWith(confirm);
	});

	it("opens at once once loaded, each kind with its own call", async () => {
		dialogs.dialog.danger(args("Delete?"));
		await settled();
		expect(host.dialog.danger).toHaveBeenCalledTimes(1);
		dialogs.dialog.prompt(args("Name?"));
		expect(dialogs.pendingDialog.value).toBeNull();
		expect(host.dialog.prompt).toHaveBeenCalledTimes(1);
		dialogs.dialog.confirm(args("Ok?"));
		expect(host.dialog.confirm).toHaveBeenCalledTimes(1);
	});

	it("drops a dialog that was replaced or closed while the code loaded", async () => {
		dialogs.dialog.confirm(args("First"));
		const second = args("Second");
		dialogs.dialog.prompt(second);
		await settled();
		expect(host.dialog.confirm).not.toHaveBeenCalled();
		expect(host.dialog.prompt).toHaveBeenCalledWith(second);
	});

	it("removes the stand-in when the code cannot load, and tries again next time", async () => {
		hostLoads(false);
		dialogs.dialog.confirm(args("Offline"));
		await vi.waitFor(() => expect(dialogs.pendingDialog.value).toBeNull());
		expect(host.dialog.confirm).not.toHaveBeenCalled();
		hostLoads(true);
		dialogs.dialog.confirm(args("Online"));
		await vi.waitFor(() => expect(host.dialog.confirm).toHaveBeenCalledTimes(1));
	});

	it("keeps a newer stand-in when an older load fails", async () => {
		hostLoads(false);
		dialogs.dialog.confirm(args("Old"));
		const newer: PendingDialog = { kind: "confirm", args: args("Newer") };
		dialogs.pendingDialog.value = newer;
		// The same load, still on its way: its failure has been handled once this settles.
		await dialogs.loadDialogs().catch(() => undefined);
		expect(dialogs.pendingDialog.value).toBe(newer);
	});
});

describe("cancelPendingDialog", () => {
	it("closes the stand-in as Cancel would", () => {
		const onCancel = vi.fn(() => undefined);
		dialogs.pendingDialog.value = { kind: "confirm", args: args("Sure?", onCancel) };
		dialogs.cancelPendingDialog();
		expect(dialogs.pendingDialog.value).toBeNull();
		expect(onCancel).toHaveBeenCalled();
	});

	it("does nothing without a stand-in or a cancel handler", () => {
		dialogs.cancelPendingDialog();
		dialogs.pendingDialog.value = { kind: "danger", args: args("Delete?") };
		dialogs.cancelPendingDialog();
		expect(dialogs.pendingDialog.value).toBeNull();
	});
});
