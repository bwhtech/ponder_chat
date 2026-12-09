import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const loadViewer = vi.hoisted(() => vi.fn<() => Promise<unknown>>());
const summary = vi.hoisted(() => vi.fn(() => Promise.resolve({ pendingRequests: 3, invited: 2 })));
vi.mock("./api", () => ({
	loadViewer,
	admin: { summary: { $get: summary } },
	unwrap: (call: unknown) => call,
}));

const { askViewer, counts, refreshCounts, scope, settingsOpen, viewer, viewerError } = await import("./store");

const storage = new Map<string, string>();
const localStorageStub = {
	setItem: vi.fn((key: string, value: string) => void storage.set(key, value)),
	removeItem: vi.fn((key: string) => void storage.delete(key)),
};
const assign = vi.fn<(url: string) => void>();

beforeEach(() => {
	storage.clear();
	vi.stubGlobal("localStorage", localStorageStub);
	vi.stubGlobal("location", { assign });
	viewer.value = undefined;
	viewerError.value = false;
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

const viewerWith = (adminScope: string | null) => ({ user: { id: "u", adminScope } });

describe("askViewer", () => {
	it("keeps who is signed in and remembers a team admin's scope", async () => {
		loadViewer.mockResolvedValue(viewerWith("team"));
		await askViewer();
		expect(viewer.value).toEqual(viewerWith("team"));
		expect(scope.value).toBe("team");
		expect(viewerError.value).toBe(false);
		expect(storage.get("ponder-admin-scope")).toBe("team");
	});

	it("forgets the scope for an org admin", async () => {
		storage.set("ponder-admin-scope", "team");
		loadViewer.mockResolvedValue(viewerWith("org"));
		await askViewer();
		expect(scope.value).toBe("org");
		expect(storage.has("ponder-admin-scope")).toBe(false);
	});

	it("still works when storage is off", async () => {
		vi.stubGlobal("localStorage", {
			setItem: () => {
				throw new Error("blocked");
			},
		});
		loadViewer.mockResolvedValue(viewerWith("team"));
		await askViewer();
		expect(viewer.value).toEqual(viewerWith("team"));
	});

	it("sends a signed-out person to the sign-in page", async () => {
		loadViewer.mockResolvedValue(null);
		await askViewer();
		expect(assign).toHaveBeenCalledWith("/");
		expect(viewer.value).toBeUndefined();
	});

	it("flags an error when the server cannot be reached", async () => {
		loadViewer.mockRejectedValue(new Error("offline"));
		await askViewer();
		expect(viewerError.value).toBe(true);
		expect(scope.value).toBeNull();
	});
});

describe("refreshCounts", () => {
	it("loads the sidebar's counts", async () => {
		await refreshCounts();
		expect(counts).toEqual({ pendingRequests: 3, invited: 2 });
	});
});

describe("settingsOpen", () => {
	it("starts closed", () => {
		expect(settingsOpen.value).toBe(false);
	});
});
