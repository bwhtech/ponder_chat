import type { UIMessage } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { effectScope, ref } from "vue";

const sdk = vi.hoisted(() => ({ useChat: vi.fn() }));

function fakeChat(messages: UIMessage[]) {
	return {
		messages: ref(messages),
		status: ref("streaming"),
		error: ref<Error | undefined>(new Error("boom")),
		sendMessage: vi.fn((...args: unknown[]) => Promise.resolve(["send", ...args])),
		addToolApprovalResponse: vi.fn((...args: unknown[]) => Promise.resolve(["approve", ...args])),
		regenerate: vi.fn((...args: unknown[]) => Promise.resolve(["regenerate", ...args])),
		resumeStream: vi.fn((...args: unknown[]) => Promise.resolve(["resume", ...args])),
		stop: vi.fn(() => Promise.resolve("stopped")),
	};
}

/** The SDK's chunk: loads, or fails as offline would. */
function sdkLoads(loads: boolean) {
	vi.doMock("./chat-sdk", () => {
		if (!loads) throw new Error("offline");
		return { useChat: sdk.useChat, WorkflowChatTransport: class {}, lastAssistantMessageIsCompleteWithApprovalResponses: () => false };
	});
}
sdkLoads(true);

const { loadChatSdk, useLazyChat } = await import("./lazy-chat");

const message = (id: string): UIMessage => ({ id, role: "user", parts: [{ type: "text", text: id }] });

afterEach(() => vi.clearAllMocks());

function setup() {
	const scope = effectScope();
	const made: ReturnType<typeof fakeChat>[] = [];
	sdk.useChat.mockImplementation((options: { messages: UIMessage[] }) => {
		const chat = fakeChat(options.messages);
		made.push(chat);
		return chat;
	});
	const options = vi.fn((_sdk: unknown) => ({ id: "t1" }));
	const chat = scope.run(() => useLazyChat(options, [message("m1")]));
	if (!chat) throw new Error("no chat");
	return { scope, chat, made, options };
}

describe("useLazyChat", () => {
	it("shows the first messages and a ready status before the SDK loads", async () => {
		const { chat, made } = setup();
		expect(chat.messages.value.map((each) => each.id)).toEqual(["m1"]);
		expect(chat.status.value).toBe("ready");
		expect(chat.error.value).toBeUndefined();
		chat.messages.value = [message("m2")];
		expect(chat.messages.value.map((each) => each.id)).toEqual(["m2"]);
		await expect(chat.stop()).resolves.toBeUndefined();
		expect(made).toHaveLength(0);
	});

	it("starts the chat at the first call, from the messages so far, once", async () => {
		const { chat, made, options } = setup();
		chat.messages.value = [message("m2")];
		await expect(chat.sendMessage({ text: "hi" })).resolves.toEqual(["send", { text: "hi" }]);
		expect(made).toHaveLength(1);
		expect(sdk.useChat).toHaveBeenCalledWith({ id: "t1", messages: [message("m2")] });
		expect(options).toHaveBeenCalledTimes(1);
		expect(chat.status.value).toBe("streaming");
		expect(chat.error.value?.message).toBe("boom");

		await expect(chat.addToolApprovalResponse({ id: "a", approved: true })).resolves.toEqual(["approve", { id: "a", approved: true }]);
		await expect(chat.regenerate()).resolves.toEqual(["regenerate"]);
		await expect(chat.resumeStream()).resolves.toEqual(["resume"]);
		await expect(chat.stop()).resolves.toBe("stopped");
		expect(made).toHaveLength(1);

		chat.messages.value = [message("m3")];
		expect(made[0]?.messages.value.map((each) => each.id)).toEqual(["m3"]);
		expect(chat.messages.value.map((each) => each.id)).toEqual(["m3"]);
	});

	it("makes no chat when the component closed while the SDK loaded", async () => {
		const { scope, chat, made } = setup();
		scope.stop();
		await expect(chat.sendMessage({ text: "hi" })).resolves.toBeUndefined();
		expect(made).toHaveLength(0);
	});

	it("tries again after the SDK fails to load", async () => {
		vi.resetModules();
		sdkLoads(false);
		const fresh = await import("./lazy-chat");
		const scope = effectScope();
		sdk.useChat.mockImplementation((options: { messages: UIMessage[] }) => fakeChat(options.messages));
		const chat = scope.run(() => fresh.useLazyChat(() => ({}), []));
		await expect(chat?.sendMessage({ text: "hi" })).rejects.toThrow();
		sdkLoads(true);
		await expect(chat?.sendMessage({ text: "hi" })).resolves.toEqual(["send", { text: "hi" }]);
	});

	it("loads the SDK once ahead of time", async () => {
		expect(await loadChatSdk()).toBe(await loadChatSdk());
	});
});
