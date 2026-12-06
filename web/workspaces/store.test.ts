// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api";
import { keepOnlyWorkspaces, peekWorkspace } from "./cache";
import type { WorkspaceDetail, WorkspaceSummary } from "./store";

const { meRef, fromBootMock, toastErrorMock, apiMocks } = vi.hoisted(() => {
	const fn = () => vi.fn<(...args: unknown[]) => unknown>();
	return {
		meRef: { value: null as { user: { role: string } } | null },
		fromBootMock: fn(),
		toastErrorMock: vi.fn<(...args: unknown[]) => void>(),
		apiMocks: {
			workspacesGet: fn(),
			workspacesPost: fn(),
			workspaceGet: fn(),
			workspacePatch: fn(),
			workspaceDelete: fn(),
			memberPut: fn(),
			memberDelete: fn(),
			accessPut: fn(),
			teamPut: fn(),
			teamDelete: fn(),
			pinPut: fn(),
			pinDelete: fn(),
			peopleGet: fn(),
			teamsGet: fn(),
		},
	};
});

vi.mock("../account", () => ({
	me: meRef,
}));

vi.mock("../boot", () => ({
	fromBoot: (...args: unknown[]) => fromBootMock(...args),
}));

vi.mock("../toasts", () => ({
	toast: { error: (...args: unknown[]) => toastErrorMock(...args) },
}));

vi.mock("../api", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../api")>();
	return {
		...actual,
		client: {
			api: {
				workspaces: {
					$get: (...args: unknown[]) => apiMocks.workspacesGet(...args),
					$post: (...args: unknown[]) => apiMocks.workspacesPost(...args),
					":id": {
						$get: (...args: unknown[]) => apiMocks.workspaceGet(...args),
						$patch: (...args: unknown[]) => apiMocks.workspacePatch(...args),
						$delete: (...args: unknown[]) => apiMocks.workspaceDelete(...args),
						members: {
							":userId": {
								$put: (...args: unknown[]) => apiMocks.memberPut(...args),
								$delete: (...args: unknown[]) => apiMocks.memberDelete(...args),
							},
						},
						access: {
							$put: (...args: unknown[]) => apiMocks.accessPut(...args),
						},
						teams: {
							":teamId": {
								$put: (...args: unknown[]) => apiMocks.teamPut(...args),
								$delete: (...args: unknown[]) => apiMocks.teamDelete(...args),
							},
						},
						pin: {
							$put: (...args: unknown[]) => apiMocks.pinPut(...args),
							$delete: (...args: unknown[]) => apiMocks.pinDelete(...args),
						},
					},
				},
				people: { $get: (...args: unknown[]) => apiMocks.peopleGet(...args) },
				teams: { $get: (...args: unknown[]) => apiMocks.teamsGet(...args) },
			},
		},
		unwrap: <T>(promise: Promise<T>) => promise,
	};
});

import {
	canDelete,
	createWorkspace,
	deleteWorkspace,
	fetchWorkspace,
	isAdmin,
	isGone,
	loadWorkspaces,
	openingWorkspace,
	openWorkspace,
	openWorkspaceKey,
	pinWorkspace,
	prefetchWorkspace,
	removeMember,
	removeTeam,
	replaceWorkspaceKey,
	searchPeople,
	searchTeams,
	setMember,
	setOrgAccess,
	setTeam,
	showWorkspace,
	takeMadeWorkspace,
	updateWorkspace,
	workspaceById,
	workspaceByKey,
	workspaceHref,
	workspaceInUrl,
	workspaces,
	workspacesLoaded,
} from "./store";

function makeSummary(id: string, overrides: Partial<WorkspaceSummary> = {}): WorkspaceSummary {
	return {
		id,
		slug: `slug-${id}`,
		name: `Workspace ${id}`,
		icon: null,
		access: "owner",
		orgAccess: "none",
		pinned: false,
		memberCount: 0,
		teamCount: 0,
		documentCount: 0,
		createdAt: "2026-12-01T00:00:00.000000Z",
		...overrides,
	} as unknown as WorkspaceSummary;
}

function makeDetail(id: string, overrides: Partial<WorkspaceDetail> = {}): WorkspaceDetail {
	return {
		...makeSummary(id),
		instructions: "",
		updatedAt: "2026-12-01T00:00:00.000000Z",
		members: [],
		teams: [],
		documents: [],
		owner: { id: "u1", name: "Alice", email: "alice@example.com" },
		...overrides,
	} as unknown as WorkspaceDetail;
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

beforeEach(() => {
	workspaces.value = [];
	workspacesLoaded.value = false;
	openWorkspaceKey.value = "";
	meRef.value = null;
	keepOnlyWorkspaces(new Set());
	fromBootMock.mockReset();
	toastErrorMock.mockReset();
	for (const fn of Object.values(apiMocks)) fn.mockReset();
	history.replaceState(null, "", "/");
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("web/workspaces/store", () => {
	it("looks up workspaces, manages URL navigation, and checks admin/delete/isGone helpers", () => {
		const w1 = makeSummary("w1", { slug: "hr-policies" });
		workspaces.value = [w1];

		expect(workspaceById("w1")).toEqual(w1);
		expect(workspaceById(null)).toBeUndefined();
		expect(workspaceByKey("hr-policies")).toEqual(w1);
		expect(workspaceByKey("w1")).toEqual(w1);
		expect(workspaceByKey("")).toBeUndefined();
		expect(workspaceHref("hr policies")).toBe("/?w=hr%20policies");

		history.replaceState(null, "", "/?t=chat-1");
		expect(workspaceInUrl()).toBe("");
		showWorkspace("hr-policies");
		expect(openWorkspaceKey.value).toBe("hr-policies");
		expect(openWorkspace.value).toEqual(w1);
		expect(workspaceInUrl()).toBe("hr-policies");
		expect(location.search).toBe("?w=hr-policies");

		// Calling showWorkspace with same slug does not push duplicate state
		const pushSpy = vi.spyOn(history, "pushState");
		showWorkspace("hr-policies");
		expect(pushSpy).not.toHaveBeenCalled();

		// replaceWorkspaceKey replaces only when opened matches current key and differs from slug
		openWorkspaceKey.value = "w1";
		replaceWorkspaceKey("other", "hr-policies");
		expect(openWorkspaceKey.value).toBe("w1");
		replaceWorkspaceKey("w1", "hr-policies");
		expect(openWorkspaceKey.value).toBe("hr-policies");
		expect(location.search).toBe("?w=hr-policies");

		expect(isGone(new ApiError("gone", 404))).toBe(true);
		expect(isGone(new ApiError("forbidden", 403))).toBe(true);
		expect(isGone(new ApiError("server", 500))).toBe(false);
		expect(isGone(new Error("generic"))).toBe(false);

		expect(canDelete({ access: "owner", orgAccess: "none" })).toBe(true);
		expect(canDelete({ access: "ask", orgAccess: "ask" })).toBe(false);
		expect(isAdmin.value).toBe(false);
	});

	it("loads workspaces from boot or API and ignores offline errors", async () => {
		const w1 = makeSummary("w1");
		fromBootMock.mockReturnValueOnce([w1]);
		await loadWorkspaces();
		expect(workspaces.value).toEqual([w1]);
		expect(workspacesLoaded.value).toBe(true);
		expect(apiMocks.workspacesGet).not.toHaveBeenCalled();

		fromBootMock.mockReturnValueOnce(undefined);
		const w2 = makeSummary("w2");
		apiMocks.workspacesGet.mockResolvedValueOnce({ workspaces: [w2] });
		await loadWorkspaces();
		expect(workspaces.value).toEqual([w2]);

		fromBootMock.mockReturnValueOnce(undefined);
		apiMocks.workspacesGet.mockRejectedValueOnce(new Error("offline"));
		await loadWorkspaces();
		expect(workspaces.value).toEqual([w2]);
	});

	it("prefetches workspaces into cache, reuses in-flight request via openingWorkspace, and handles 404", async () => {
		const w1 = makeSummary("w1");
		const d1 = deferred<{ workspace: WorkspaceDetail }>();
		apiMocks.workspaceGet.mockReturnValueOnce(d1.promise);

		prefetchWorkspace(w1);
		// Second prefetch while in flight is a no-op
		prefetchWorkspace(w1);
		expect(apiMocks.workspaceGet).toHaveBeenCalledTimes(1);

		// openingWorkspace reuses the in-flight prefetch promise
		const opening = openingWorkspace(w1.slug);
		const detail1 = makeDetail("w1");
		d1.resolve({ workspace: detail1 });
		await expect(opening).resolves.toEqual(detail1);
		await Promise.resolve();
		expect(peekWorkspace("w1")).toEqual(detail1);

		// Already cached -> prefetch is skipped
		prefetchWorkspace(w1);
		expect(apiMocks.workspaceGet).toHaveBeenCalledTimes(1);

		// Prefetch encountering 404 forgets workspace without throwing
		const w2 = makeSummary("w2");
		apiMocks.workspaceGet.mockRejectedValueOnce(new ApiError("Not found", 404));
		prefetchWorkspace(w2);
		await Promise.resolve();
		await Promise.resolve();
		expect(peekWorkspace("w2")).toBeUndefined();

		// openingWorkspace without prefetch fetches directly
		const detail3 = makeDetail("w3");
		apiMocks.workspaceGet.mockResolvedValueOnce({ workspace: detail3 });
		await expect(openingWorkspace("slug-w3")).resolves.toEqual(detail3);
	});

	it("creates, takes made workspace, updates, shares, deletes, and searches people/teams", async () => {
		const detail = makeDetail("w1");
		apiMocks.workspacesPost.mockResolvedValueOnce({ workspace: detail });
		apiMocks.workspacesGet.mockResolvedValue({ workspaces: [makeSummary("w1")] });

		await expect(createWorkspace({ name: "Workspace w1", instructions: "" })).resolves.toEqual(detail);
		expect(takeMadeWorkspace("slug-w1")).toEqual(detail);
		expect(takeMadeWorkspace("slug-w1")).toBeUndefined();

		const updated = makeDetail("w1", { name: "Renamed" });
		apiMocks.workspacePatch.mockResolvedValueOnce({ workspace: updated });
		await expect(updateWorkspace("w1", { name: "Renamed" })).resolves.toEqual(updated);

		apiMocks.memberPut.mockResolvedValueOnce({ workspace: detail });
		await expect(setMember("w1", "u2", "edit")).resolves.toEqual(detail);

		apiMocks.memberDelete.mockResolvedValueOnce({ workspace: detail });
		await expect(removeMember("w1", "u2")).resolves.toEqual(detail);

		apiMocks.accessPut.mockResolvedValueOnce({ workspace: detail });
		await expect(setOrgAccess("w1", "ask")).resolves.toEqual(detail);

		apiMocks.teamPut.mockResolvedValueOnce({ workspace: detail });
		await expect(setTeam("w1", "team-1", "ask")).resolves.toEqual(detail);

		apiMocks.teamDelete.mockResolvedValueOnce({ workspace: detail });
		await expect(removeTeam("w1", "team-1")).resolves.toEqual(detail);

		apiMocks.peopleGet.mockResolvedValueOnce({ people: [{ id: "u2", name: "Bob", email: "bob@example.com" }] });
		await expect(searchPeople("bob")).resolves.toEqual([{ id: "u2", name: "Bob", email: "bob@example.com" }]);

		apiMocks.teamsGet.mockResolvedValueOnce({ teams: [{ id: "t1", name: "Eng" }] });
		await expect(searchTeams("eng")).resolves.toEqual([{ id: "t1", name: "Eng" }]);

		apiMocks.workspaceDelete.mockResolvedValueOnce({});
		await deleteWorkspace("w1");
		expect(peekWorkspace("w1")).toBeUndefined();

		apiMocks.workspaceGet.mockResolvedValueOnce({ workspace: detail });
		await expect(fetchWorkspace("w1")).resolves.toEqual(detail);
	});

	it("pins and unpins workspaces optimistically, serializes rapid toggles, overlays stale loads, and reverts failures", async () => {
		const w1 = makeSummary("w1", { createdAt: "2026-12-01T00:00:00Z", pinned: false });
		const w2 = makeSummary("w2", { createdAt: "2026-12-02T00:00:00Z", pinned: false });
		const w3 = makeSummary("w3", { createdAt: "2026-12-02T00:00:00Z", pinned: false });
		workspaces.value = [w3, w2, w1];

		// Pinning unknown id is a no-op
		await pinWorkspace("unknown", true);

		// Start a loadWorkspaces that will resolve stale while pin is in flight
		const loadDef = deferred<{ workspaces: WorkspaceSummary[] }>();
		apiMocks.workspacesGet.mockReturnValueOnce(loadDef.promise);
		const loading = loadWorkspaces();

		const pinDef = deferred<unknown>();
		apiMocks.pinPut.mockReturnValueOnce(pinDef.promise);
		const pPin = pinWorkspace("w1", true);
		// Optimistically moved to top
		expect(workspaces.value[0]?.id).toBe("w1");
		expect(workspaces.value[0]?.pinned).toBe(true);

		// Stale list arrives while pin is writing -> w1 stays pinned at top
		loadDef.resolve({ workspaces: [w3, w2, w1] });
		await loading;
		expect(workspaces.value[0]?.id).toBe("w1");
		expect(workspaces.value[0]?.pinned).toBe(true);

		// Rapid toggle to unpin while pinPut is still in flight
		apiMocks.pinDelete.mockResolvedValueOnce({});
		const pUnpin = pinWorkspace("w1", false);
		expect(workspaces.value.find((w) => w.id === "w1")?.pinned).toBe(false);

		pinDef.resolve({});
		await Promise.all([pPin, pUnpin]);
		expect(apiMocks.pinPut).toHaveBeenCalledTimes(1);
		expect(apiMocks.pinDelete).toHaveBeenCalledTimes(1);

		// Fresh load settles pinStates
		apiMocks.workspacesGet.mockResolvedValueOnce({ workspaces: [w3, w2, w1] });
		await loadWorkspaces();

		// Failed pin reverts and shows error toast
		apiMocks.pinPut.mockRejectedValueOnce(new Error("fail pin"));
		await pinWorkspace("w1", true);
		expect(workspaces.value.find((w) => w.id === "w1")?.pinned).toBe(false);
		expect(toastErrorMock).toHaveBeenCalledWith("The workspace could not be pinned.");

		// Failed unpin reverts and shows error toast (fresh load clears settled pinState first)
		apiMocks.workspacesGet.mockResolvedValueOnce({ workspaces: [makeSummary("w1", { pinned: true })] });
		await loadWorkspaces();
		apiMocks.pinDelete.mockRejectedValueOnce(new Error("fail unpin"));
		await pinWorkspace("w1", false);
		expect(workspaces.value.find((w) => w.id === "w1")?.pinned).toBe(true);
		expect(toastErrorMock).toHaveBeenCalledWith("The workspace could not be unpinned.");
	});
});
