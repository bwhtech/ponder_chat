import { describe, expect, it, vi } from "vitest";

const Response = vi.hoisted(() => ({ name: "Response" }));
vi.mock("./markdown-response", () => ({ Response }));

const { Markdown, loadMarkdown } = await import("./markdown");

describe("loadMarkdown", () => {
	it("is empty until loaded, then holds the renderer", async () => {
		expect(Markdown.value).toBeUndefined();
		await expect(loadMarkdown()).resolves.toBe(Response);
		expect(Markdown.value).toBe(Response);
	});
});
