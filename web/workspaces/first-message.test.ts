import { describe, expect, it } from "vitest";
import { handOver, takeFirstMessage, type FirstMessage } from "./first-message";

describe("web/workspaces/first-message", () => {
	it("hands over a first message and returns it only once per threadId", () => {
		const message: FirstMessage = {
			text: "Summarize the handbook",
			files: [],
			skills: ["summarize"],
			model: "openai/gpt-4o",
			workspaceId: "ws-1",
			web: { web: "search" },
			from: { left: 100, bottom: 500 },
		};

		handOver("thread-1", message);
		expect(takeFirstMessage("thread-1")).toEqual(message);
		expect(takeFirstMessage("thread-1")).toBeUndefined();
		expect(takeFirstMessage("unknown-thread")).toBeUndefined();
	});
});
