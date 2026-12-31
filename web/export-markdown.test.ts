// @vitest-environment happy-dom
import type { UIMessage } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	toastError: vi.fn((_message: string) => undefined),
	modelName: vi.fn((id: unknown) => (id === "openai/gpt" ? "GPT" : undefined)),
}));
vi.mock("./toasts", () => ({ toast: { error: mocks.toastError } }));
vi.mock("./models", () => ({ modelName: mocks.modelName }));

const { downloadThreadMarkdown, threadMarkdown } = await import("./export-markdown");

const message = (role: UIMessage["role"], parts: unknown[], metadata?: unknown): UIMessage => ({ id: role, role, parts: parts as UIMessage["parts"], metadata });

describe("threadMarkdown", () => {
	it("writes each message under its heading, with the reply's model", () => {
		const markdown = threadMarkdown("Trip", [
			message("user", [{ type: "text", text: "  Plan a trip  " }, { type: "file", filename: "map.png" }, { type: "file" }]),
			message("assistant", [{ type: "text", text: "Sure." }], { model: "openai/gpt" }),
			message("assistant", [{ type: "text", text: "Again." }], { model: "unknown/model" }),
			message("assistant", [{ type: "text", text: "Auto." }], { model: "openrouter/auto" }),
			message("assistant", [{ type: "text", text: "None." }]),
		]);
		expect(markdown).toBe(
			[
				"# Trip",
				"## You\n\nPlan a trip\n\n📎 map.png\n\n📎 Attached file",
				"---",
				"## Ponder (GPT)\n\nSure.",
				"---",
				"## Ponder (unknown/model)\n\nAgain.",
				"---",
				"## Ponder\n\nAuto.",
				"---",
				"## Ponder\n\nNone.\n",
			].join("\n\n"),
		);
	});

	it("names the model Auto picked", () => {
		const markdown = threadMarkdown("Q", [message("assistant", [{ type: "text", text: "Hi." }], { model: "openrouter/auto", answeredBy: "openai/gpt" })]);
		expect(markdown).toContain("## Ponder (GPT)");
	});

	it("quotes citations, with the comment below", () => {
		const markdown = threadMarkdown("Q", [
			message("user", [
				{ type: "data-citation", data: { text: "line one\nline two\n", messageId: "m" } },
				{ type: "data-citation", data: { text: "alone", messageId: "m", comment: "Why?" } },
			]),
		]);
		expect(markdown).toContain("> line one\n> line two");
		expect(markdown).toContain("> alone\n\nWhy?");
	});

	it("sums up the tools, and leaves out what it does not know", () => {
		const markdown = threadMarkdown("Tools", [
			message("assistant", [
				{ type: "tool-web_search", input: { query: "weather" } },
				{ type: "tool-web_search" },
				{ type: "tool-web_fetch", input: { url: "https://in.put" }, output: { url: "https://out.put" } },
				{ type: "tool-web_fetch", input: { url: "https://in.put" } },
				{ type: "tool-web_fetch" },
				{ type: "tool-run_python", input: { code: "print(1)\n" }, output: { files: [{ name: "a.csv" }, { name: "b.png" }] } },
				{ type: "tool-run_python" },
				{ type: "tool-send_email", state: "output-available", input: { subject: "Weekly brief" }, output: { sent: true, attachments: [{ name: "a.csv" }] } },
				{ type: "tool-send_email", state: "output-available", input: { subject: "Never sent" }, output: "The call did not run." },
				{ type: "tool-other" },
				{ type: "reasoning", text: "hidden" },
			]),
		]);
		expect(markdown).toBe(
			[
				"# Tools",
				"## Ponder",
				"> Searched the web for “weather”",
				"> Searched the web for “”",
				"> Read https://out.put",
				"> Read https://in.put",
				"> Read a page",
				"> Ran Python\n\n```python\nprint(1)\n```\n\n📎 a.csv\n📎 b.png",
				"> Ran Python",
				"> Sent email “Weekly brief” (a.csv)\n",
			].join("\n\n"),
		);
	});
});

describe("downloadThreadMarkdown", () => {
	const clicked: { href: string; download: string }[] = [];

	beforeEach(() => {
		clicked.length = 0;
		vi.useFakeTimers();
		vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
			clicked.push({ href: this.href, download: this.download });
		});
		vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn((_blob: Blob) => "blob:chat"), revokeObjectURL: vi.fn((_url: string) => undefined) }));
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.clearAllMocks();
	});

	const thread = { messages: [message("user", [{ type: "text", text: "hi" }])] };

	it("downloads the chat as a Markdown file named by its title", async () => {
		const fetchStub = vi.fn<typeof fetch>(() => Promise.resolve(Response.json(thread)));
		vi.stubGlobal("fetch", fetchStub);
		await downloadThreadMarkdown("t/1", 'A: "plan" / <draft>\u0001  ok');
		expect(fetchStub).toHaveBeenCalledWith("/api/threads/t%2F1", { cache: "no-store" });
		expect(clicked).toEqual([{ href: "blob:chat", download: "A plan draft ok.md" }]);
		vi.advanceTimersByTime(1_000);
		expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:chat");
		expect(mocks.toastError).not.toHaveBeenCalled();
	});

	it("names an untitled chat Chat", async () => {
		vi.stubGlobal("fetch", vi.fn<typeof fetch>(() => Promise.resolve(Response.json(thread))));
		await downloadThreadMarkdown("t1", "///");
		expect(clicked[0]?.download).toBe("Chat.md");
	});

	it("says so when the chat cannot be exported", async () => {
		for (const response of [new Response("", { status: 404 }), Response.json({ messages: "nope" }), Response.json([])]) {
			vi.stubGlobal("fetch", vi.fn<typeof fetch>(() => Promise.resolve(response)));
			await downloadThreadMarkdown("t1", "x");
		}
		vi.stubGlobal("fetch", vi.fn<typeof fetch>(() => Promise.reject(new Error("offline"))));
		await downloadThreadMarkdown("t1", "x");
		expect(mocks.toastError).toHaveBeenCalledTimes(4);
		expect(mocks.toastError).toHaveBeenCalledWith("The chat could not be exported. Try again.");
		expect(clicked).toEqual([]);
	});
});
