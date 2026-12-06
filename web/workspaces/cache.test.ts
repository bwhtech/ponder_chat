import { beforeEach, describe, expect, it } from "vitest";
import type { ThreadSummary } from "../threads";
import {
	firstGreeting,
	forgetChat,
	forgetWorkspace,
	keepOnlyWorkspaces,
	peekWorkspace,
	peekWorkspaceChats,
	writeWorkspace,
	writeWorkspaceChats,
} from "./cache";
import type { WorkspaceDetail } from "./store";

function makeWorkspace(id: string): WorkspaceDetail {
	return {
		id,
		slug: `slug-${id}`,
		name: `Workspace ${id}`,
		icon: null,
		instructions: "",
		access: "owner",
		orgAccess: "none",
		pinned: false,
		memberCount: 0,
		teamCount: 0,
		documentCount: 0,
		createdAt: "2026-12-01T00:00:00Z",
		updatedAt: "2026-12-01T00:00:00Z",
		members: [],
		teams: [],
		documents: [],
		owner: { id: "u1", name: "Alice", email: "alice@example.com" },
	} as unknown as WorkspaceDetail;
}

function makeChat(id: string): ThreadSummary {
	return {
		id,
		title: `Chat ${id}`,
		updatedAt: "2026-12-01T00:00:00Z",
	} as unknown as ThreadSummary;
}

beforeEach(() => {
	keepOnlyWorkspaces(new Set());
});

describe("web/workspaces/cache", () => {
	it("writes, peeks by id or slug, stores chats, forgets workspaces/chats, and prunes missing workspaces", () => {
		const w1 = makeWorkspace("w1");
		const w2 = makeWorkspace("w2");
		writeWorkspace(w1);
		writeWorkspace(w2);
		writeWorkspaceChats("w1", [makeChat("c1"), makeChat("c2")]);
		writeWorkspaceChats("w2", [makeChat("c2")]);

		expect(peekWorkspace("w1")).toEqual(w1);
		expect(peekWorkspace("slug-w1")).toEqual(w1);
		expect(peekWorkspace("missing")).toBeUndefined();
		expect(peekWorkspaceChats("w1")?.map((c) => c.id)).toEqual(["c1", "c2"]);

		forgetChat("c2");
		expect(peekWorkspaceChats("w1")?.map((c) => c.id)).toEqual(["c1"]);
		expect(peekWorkspaceChats("w2")).toEqual([]);

		// Pruning keeps only specified ids
		keepOnlyWorkspaces(new Set(["w1"]));
		expect(peekWorkspace("w1")).toEqual(w1);
		expect(peekWorkspace("w2")).toBeUndefined();

		forgetWorkspace("w1");
		expect(peekWorkspace("w1")).toBeUndefined();
		expect(peekWorkspaceChats("w1")).toBeUndefined();
	});

	it("evicts the least recently used entry beyond 20 workspaces", () => {
		for (let i = 1; i <= 20; i++) {
			writeWorkspace(makeWorkspace(`ws-${i}`));
		}
		// Touch ws-1 so ws-2 becomes the oldest
		writeWorkspaceChats("ws-1", [makeChat("c-touch")]);
		// Adding ws-21 evicts ws-2
		writeWorkspace(makeWorkspace("ws-21"));

		expect(peekWorkspace("ws-1")).toBeDefined();
		expect(peekWorkspace("ws-2")).toBeUndefined();
		expect(peekWorkspace("ws-21")).toBeDefined();
	});

	it("tracks firstGreeting per workspace id", () => {
		expect(firstGreeting("greet-1")).toBe(true);
		expect(firstGreeting("greet-1")).toBe(false);
		expect(firstGreeting("greet-2")).toBe(true);
	});
});
