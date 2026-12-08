import { afterEach, describe, expect, it, vi } from "vitest";
import type { TeamDetail } from "../api";

type DialogArgs = { title: string; message: string; confirmLabel?: string; onConfirm: () => Promise<void> };

const mocks = vi.hoisted(() => ({
	dialog: { confirm: vi.fn((_args: DialogArgs) => undefined), danger: vi.fn((_args: DialogArgs) => undefined) },
	toast: { success: vi.fn((_message: string) => undefined), error: vi.fn((_message: string) => undefined) },
	archive: vi.fn((_input: unknown) => Promise.resolve({ team: { id: "t", archived: true } })),
	restore: vi.fn((_input: unknown) => Promise.resolve({ team: { id: "t", archived: false } })),
	remove: vi.fn((_input: unknown) => Promise.resolve({})),
}));

vi.mock("frappe-ui", () => ({ dialog: mocks.dialog, toast: mocks.toast }));
vi.mock("../api", () => ({
	unwrap: async (call: Promise<unknown>) => call,
	admin: { teams: { ":id": { archive: { $post: mocks.archive }, restore: { $post: mocks.restore }, $delete: mocks.remove } } },
}));

const { teamActions } = await import("./team-actions");

function team(fields: Record<string, unknown>): TeamDetail {
	return { id: "t 1", name: "HR", canOrganise: true, archived: false, grantCount: 0, members: [], invites: [], ...fields } as unknown as TeamDetail;
}
const handlers = () => ({ shown: vi.fn((_team: TeamDetail) => undefined), deleted: vi.fn(() => undefined) });
const lastArgs = (fn: { mock: { calls: [DialogArgs][] } }) => {
	const args = fn.mock.calls.at(-1)?.[0];
	if (!args) throw new Error("No dialog");
	return args;
};
const flush = () => new Promise((resolve) => setTimeout(resolve));

afterEach(() => vi.clearAllMocks());

describe("teamActions", () => {
	it("offers nothing to someone who cannot organise the team", () => {
		expect(teamActions(team({ canOrganise: false }), handlers())).toEqual([]);
	});

	it("archives an active team after asking", async () => {
		const own = handlers();
		const [archive] = teamActions(team({}), own);
		expect(archive?.label).toBe("Archive team");
		archive?.onClick();
		const args = lastArgs(mocks.dialog.confirm);
		expect(args.title).toBe("Archive HR?");
		expect(args.message.startsWith("No one can change")).toBe(true);
		await args.onConfirm();
		expect(mocks.archive).toHaveBeenCalledWith({ param: { id: "t%201" } });
		expect(own.shown).toHaveBeenCalledWith({ id: "t", archived: true });
		expect(mocks.toast.success).toHaveBeenCalledWith("Archived HR");
	});

	it("mentions the grants that stop when archiving", () => {
		teamActions(team({ grantCount: 2 }), handlers())[0]?.onClick();
		expect(lastArgs(mocks.dialog.confirm).message).toContain("Its 2 workspace grants stop giving access, but stay.");
	});

	it("restores and deletes an archived team", async () => {
		const own = handlers();
		const actions = teamActions(team({ archived: true, grantCount: 1, members: [{}], invites: [{}, {}] }), own);
		expect(actions.map((action) => action.label)).toEqual(["Restore team", "Delete team"]);
		expect(actions[1]?.theme).toBe("red");

		actions[0]?.onClick();
		await flush();
		expect(mocks.restore).toHaveBeenCalledWith({ param: { id: "t%201" } });
		expect(own.shown).toHaveBeenCalledWith({ id: "t", archived: false });
		expect(mocks.toast.success).toHaveBeenCalledWith("Restored HR");

		actions[1]?.onClick();
		const args = lastArgs(mocks.dialog.danger);
		expect(args.message).toBe(
			"This deletes the team with its 1 member, 1 workspace grant and 2 invites. Emails that only this team invited can no longer sign in. You can't undo this.",
		);
		await args.onConfirm();
		expect(mocks.remove).toHaveBeenCalledWith({ param: { id: "t%201" } });
		expect(mocks.toast.success).toHaveBeenCalledWith("Deleted HR");
		expect(own.deleted).toHaveBeenCalled();
	});

	it("says nothing about invites when there are none", () => {
		teamActions(team({ archived: true }), handlers())[1]?.onClick();
		expect(lastArgs(mocks.dialog.danger).message).toBe("This deletes the team with its 0 members, 0 workspace grants and 0 invites. You can't undo this.");
	});

	it("shows the error when restoring fails", async () => {
		mocks.restore.mockRejectedValueOnce(new Error("Gone"));
		teamActions(team({ archived: true }), handlers())[0]?.onClick();
		await flush();
		expect(mocks.toast.error).toHaveBeenCalledWith("Gone");
	});
});
