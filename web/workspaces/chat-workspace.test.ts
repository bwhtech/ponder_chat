// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, nextTick, ref } from "vue";
import { handOver } from "./first-message";
import type { WorkspaceSummary } from "./store";

const loadWorkspacesMock = vi.fn<(...args: unknown[]) => unknown>();
const { workspacesRef, workspacesLoadedRef } = vi.hoisted(() => ({
	workspacesRef: { value: [] as WorkspaceSummary[] },
	workspacesLoadedRef: { value: false },
}));

vi.mock("./WorkspaceChip.vue", async () => {
	const vue = await import("vue");
	return { default: vue.defineComponent({ name: "WorkspaceChip", setup: () => () => vue.h("span", "chip") }) };
});
vi.mock("./WorkspacePicker.vue", async () => {
	const vue = await import("vue");
	return { default: vue.defineComponent({ name: "WorkspacePicker", setup: () => () => vue.h("span", "picker") }) };
});
vi.mock("./store", () => ({
	workspaces: workspacesRef,
	workspacesLoaded: workspacesLoadedRef,
	workspaceById: (id: string | null | undefined) => (id ? workspacesRef.value.find((w) => w.id === id) : undefined),
	loadWorkspaces: (...args: unknown[]) => loadWorkspacesMock(...args),
}));

import { useChatWorkspace, WorkspacePicker } from "./chat-workspace";

function makeSummary(id: string): WorkspaceSummary {
	return {
		id,
		slug: `ws-${id}`,
		name: `WS ${id}`,
		icon: null,
		access: "owner",
		orgAccess: "none",
		pinned: false,
		memberCount: 0,
		teamCount: 0,
		documentCount: 0,
		createdAt: "2026-12-01T00:00:00Z",
	} as unknown as WorkspaceSummary;
}

beforeEach(() => {
	workspacesRef.value = [makeSummary("w1")];
	workspacesLoadedRef.value = true;
	loadWorkspacesMock.mockReset();
});

describe("web/workspaces/chat-workspace", () => {
	it("exports WorkspacePicker and handles a new pickable chat that locks once started or saved", async () => {
		const wrapper = mount(defineComponent({ setup: () => () => h(WorkspacePicker) }));
		await flushPromises();
		expect(wrapper.text()).toBe("picker");
		wrapper.unmount();

		const savedId = ref<string | undefined>(undefined);
		const started = ref(false);

		const chat = useChatWorkspace("t-new", () => savedId.value, () => started.value);
		expect(chat.firstMessage).toBeUndefined();
		expect(chat.chosen.value).toBeNull();
		expect(chat.locked.value).toBe(false);
		expect(chat.pickable.value).toBe(true);
		expect(chat.summary.value).toBeUndefined();
		expect(chat.lostAccess.value).toBe(false);

		// recheck does nothing when no workspace is chosen
		chat.recheck();
		expect(loadWorkspacesMock).not.toHaveBeenCalled();

		// Picking a workspace enables summary and recheck
		chat.chosen.value = "w1";
		expect(chat.summary.value?.id).toBe("w1");
		chat.recheck();
		expect(loadWorkspacesMock).toHaveBeenCalledTimes(1);

		// Starting locks picker
		started.value = true;
		expect(chat.locked.value).toBe(true);
		expect(chat.pickable.value).toBe(false);

		// Updating saved workspace syncs chosen and detects lostAccess when missing from list
		savedId.value = "w-removed";
		await nextTick();
		expect(chat.chosen.value).toBe("w-removed");
		expect(chat.lostAccess.value).toBe(true);
	});

	it("takes handed-over firstMessage and locks immediately", () => {
		handOver("t-handover", {
			text: "Hello",
			files: [],
			skills: [],
			model: "openai/gpt-4o",
			workspaceId: "w1",
			web: { web: "off" },
		});

		const chat = useChatWorkspace("t-handover", () => undefined, () => false);
		expect(chat.firstMessage?.text).toBe("Hello");
		expect(chat.chosen.value).toBe("w1");
		expect(chat.locked.value).toBe(true);
		expect(chat.pickable.value).toBe(false);
		expect(chat.summary.value?.id).toBe("w1");
	});
});
