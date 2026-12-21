import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Connector, NewConnector, Probe } from "./api";

const fn = () => vi.fn<(...args: unknown[]) => unknown>();
const mocks = {
	get: fn(),
	probePost: fn(),
	post: fn(),
	signInPost: fn(),
	refreshPost: fn(),
	patch: fn(),
	del: fn(),
};

vi.mock("../api", () => ({
	client: {
		api: {
			connectors: {
				$get: (...args: unknown[]) => mocks.get(...args),
				probe: { $post: (...args: unknown[]) => mocks.probePost(...args) },
				$post: (...args: unknown[]) => mocks.post(...args),
				":id": {
					"sign-in": { $post: (...args: unknown[]) => mocks.signInPost(...args) },
					refresh: { $post: (...args: unknown[]) => mocks.refreshPost(...args) },
					$patch: (...args: unknown[]) => mocks.patch(...args),
					$delete: (...args: unknown[]) => mocks.del(...args),
				},
			},
		},
	},
	unwrap: <T>(promise: Promise<T>) => promise,
}));

import {
	addConnector,
	changeConnector,
	connectors,
	connectorsError,
	findTool,
	loadConnectors,
	probeServer,
	refreshConnector,
	removeConnector,
	RULES,
	startSignIn,
	toolTitle,
} from "./api";

function makeConnector(id: string, overrides: Partial<Connector> = {}): Connector {
	return {
		id,
		name: `Connector ${id}`,
		url: `https://example.com/${id}`,
		host: "example.com",
		icon: null,
		transport: "http",
		auth: "none",
		status: "connected",
		enabled: true,
		headerNames: [],
		oauthClientId: null,
		serverName: null,
		lastError: null,
		toolsCheckedAt: null,
		lastUsedAt: null,
		createdAt: "2026-01-01T00:00:00Z",
		tools: [],
		skills: [],
		...overrides,
	};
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
	connectors.value = undefined;
	connectorsError.value = "";
	for (const fn of Object.values(mocks)) fn.mockReset();
});

describe("web/connectors/api", () => {
	it("exports rule options and formats tool titles and lookups", () => {
		expect(RULES.map((r) => r.value)).toEqual(["allow", "ask", "off"]);
		expect(toolTitle({ name: "create_issue", title: "Create Issue" })).toBe("Create Issue");
		expect(toolTitle({ name: "create_issue", title: null })).toBe("Create issue");
		expect(toolTitle({ name: "fetch-all__items", title: "" })).toBe("Fetch all items");

		expect(findTool("linear__create_issue")).toBeUndefined();
		const c = makeConnector("c1", {
			tools: [
				{
					name: "create_issue",
					title: "Create issue",
					description: null,
					readOnly: false,
					rule: "ask",
					modelName: "linear__create_issue",
				},
			],
		});
		connectors.value = [c];
		expect(findTool("linear__create_issue")).toEqual({ connector: c, tool: c.tools[0] });
		expect(findTool("other__tool")).toBeUndefined();
	});

	it("loads connectors, handles errors, and ignores stale loads", async () => {
		const d1 = deferred<{ connectors: Connector[] }>();
		const d2 = deferred<{ connectors: Connector[] }>();
		mocks.get.mockReturnValueOnce(d1.promise).mockReturnValueOnce(d2.promise);

		const p1 = loadConnectors();
		const p2 = loadConnectors();

		d2.resolve({ connectors: [makeConnector("newer")] });
		await p2;
		expect(connectors.value?.map((c) => c.id)).toEqual(["newer"]);

		// Older load resolves later and must be ignored
		d1.resolve({ connectors: [makeConnector("older")] });
		await p1;
		expect(connectors.value?.map((c) => c.id)).toEqual(["newer"]);

		// Errors set connectorsError only for the newest load
		const err1 = deferred<{ connectors: Connector[] }>();
		const err2 = deferred<{ connectors: Connector[] }>();
		mocks.get.mockReturnValueOnce(err1.promise).mockReturnValueOnce(err2.promise);

		const pe1 = loadConnectors();
		const pe2 = loadConnectors();
		err1.reject(new Error("Stale failure"));
		await expect(pe1).rejects.toThrow("Stale failure");
		expect(connectorsError.value).toBe("");

		err2.reject("non-error failure");
		await expect(pe2).rejects.toBe("non-error failure");
		expect(connectorsError.value).toBe("The connectors could not load.");

		mocks.get.mockRejectedValueOnce(new Error("Network down"));
		await expect(loadConnectors()).rejects.toThrow("Network down");
		expect(connectorsError.value).toBe("Network down");
	});

	it("preserves local mutations made while loadConnectors is in flight", async () => {
		const initial = makeConnector("c1", { name: "Original" });
		const toRemove = makeConnector("c2", { name: "Removing" });
		connectors.value = [initial, toRemove];

		const listLoad = deferred<{ connectors: Connector[] }>();
		mocks.get.mockReturnValueOnce(listLoad.promise);
		const loading = loadConnectors();

		// Local mutations during load: update c1, remove c2, add c3
		const updatedC1 = makeConnector("c1", { name: "Locally Edited" });
		const addedC3 = makeConnector("c3", { name: "Locally Added" });
		mocks.refreshPost.mockResolvedValueOnce({ connector: updatedC1 });
		mocks.del.mockResolvedValueOnce({});
		mocks.post.mockResolvedValueOnce({ connector: addedC3 });

		await refreshConnector("c1");
		await removeConnector("c2");
		await addConnector({
			name: "Locally Added",
			url: "https://example.com/c3",
			transport: "http",
			auth: "none",
			headers: [],
		});

		listLoad.resolve({ connectors: [initial, toRemove, makeConnector("c4", { name: "Server Only" })] });
		await loading;

		expect(connectors.value).toEqual([updatedC1, makeConnector("c4", { name: "Server Only" }), addedC3]);
	});

	it("probes, adds (direct and OAuth), starts sign-in, refreshes, and removes connectors", async () => {
		const probe: Probe = { ok: true, transport: "http", auth: "none", message: "Ready" };
		mocks.probePost.mockResolvedValueOnce(probe);
		await expect(probeServer("https://mcp.example.com")).resolves.toEqual(probe);

		const oauthInput: NewConnector = {
			name: "Linear",
			url: "https://mcp.linear.app",
			transport: "http",
			auth: "oauth",
			headers: [],
		};
		mocks.post.mockResolvedValueOnce({ authorizeUrl: "https://linear.app/oauth" });
		await expect(addConnector(oauthInput)).resolves.toEqual({ authorizeUrl: "https://linear.app/oauth" });
		expect(connectors.value).toBeUndefined();

		const direct = makeConnector("c10");
		mocks.post.mockResolvedValueOnce({ connector: direct });
		await addConnector({ ...oauthInput, auth: "none" });
		expect(connectors.value).toEqual([direct]);

		mocks.signInPost.mockResolvedValueOnce({ authorizeUrl: "https://linear.app/reauth" });
		await expect(startSignIn("c10")).resolves.toEqual({ authorizeUrl: "https://linear.app/reauth" });

		const refreshed = makeConnector("c10", { name: "Refreshed" });
		mocks.refreshPost.mockResolvedValueOnce({ connector: refreshed });
		await expect(refreshConnector("c10")).resolves.toEqual(refreshed);
		expect(connectors.value).toEqual([refreshed]);

		mocks.del.mockResolvedValueOnce({});
		await removeConnector("c10");
		expect(connectors.value).toEqual([]);
	});

	it("orders concurrent changeConnector calls and falls back to older answer when newest fails", async () => {
		const base = makeConnector("c1", { name: "Base" });
		connectors.value = [base];

		// Case 1: change A finishes first, then change B (newest) finishes -> B wins
		const a = deferred<{ connector: Connector }>();
		const b = deferred<{ connector: Connector }>();
		mocks.patch.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);

		const pa = changeConnector("c1", { name: "A" });
		const pb = changeConnector("c1", { name: "B" });

		a.resolve({ connector: makeConnector("c1", { name: "A" }) });
		await pa;
		// Held as olderAnswer, not applied yet
		expect(connectors.value?.[0]?.name).toBe("Base");

		b.resolve({ connector: makeConnector("c1", { name: "B" }) });
		await pb;
		expect(connectors.value?.[0]?.name).toBe("B");

		// Case 2: change C finishes, then change D (newest) fails -> falls back to C
		const c = deferred<{ connector: Connector }>();
		const d = deferred<{ connector: Connector }>();
		mocks.patch.mockReturnValueOnce(c.promise).mockReturnValueOnce(d.promise);

		const pc = changeConnector("c1", { name: "C" });
		const pd = changeConnector("c1", { name: "D" });

		c.resolve({ connector: makeConnector("c1", { name: "C" }) });
		await pc;

		d.reject(new Error("D failed"));
		await expect(pd).rejects.toThrow("D failed");
		expect(connectors.value?.[0]?.name).toBe("C");

		// Case 3: older change fails after newer change started; newer succeeds -> older failure does not revert
		const e = deferred<{ connector: Connector }>();
		const f = deferred<{ connector: Connector }>();
		mocks.patch.mockReturnValueOnce(e.promise).mockReturnValueOnce(f.promise);

		const pe = changeConnector("c1", { name: "E" });
		const pf = changeConnector("c1", { name: "F" });

		f.resolve({ connector: makeConnector("c1", { name: "F" }) });
		await pf;
		expect(connectors.value?.[0]?.name).toBe("F");

		e.reject(new Error("E failed"));
		await expect(pe).rejects.toThrow("E failed");
		expect(connectors.value?.[0]?.name).toBe("F");

		// Case 4: newest change fails with no older answer
		mocks.patch.mockRejectedValueOnce(new Error("Solo failure"));
		await expect(changeConnector("c1", { name: "G" })).rejects.toThrow("Solo failure");
		expect(connectors.value?.[0]?.name).toBe("F");
	});
});
