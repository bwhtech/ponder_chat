/**
 * What the model reads of a thread (context.ts), and the guard that keeps each call of a
 * reply inside the model's window (context-guard.ts). The summarizer is a step of its own
 * (steps.ts, compactStep): here it is a fake that answers as each test says, and records
 * what it was asked. Sizes are small: a large measured ratio makes each estimated token
 * count as many provider tokens.
 */
import type { ModelCallStreamPart } from "@ai-sdk/workflow";
import type { ModelMessage, ToolResultPart, UIMessage } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CompactRequest, CompactResult } from "../compaction/compaction.ts";
import { estimate } from "../compaction/tokens.ts";
import { deferredFileUrl, estimateWithFiles } from "./deferred-files.ts";
import type { ThreadContext } from "./thread-messages.ts";

const summarizer = vi.hoisted(() => ({ requests: [] as CompactRequest[], answer: undefined as ((request: CompactRequest) => CompactResult) | undefined }));

vi.mock("./steps.ts", () => ({
	compactStep: async (_writable: WritableStream<ModelCallStreamPart>, request: CompactRequest): Promise<CompactResult> => {
		summarizer.requests.push(request);
		if (!summarizer.answer) throw new Error("The summarizer was not expected");
		return summarizer.answer(request);
	},
}));

const { ContextGuard, ContextOverLimitError, foldCanFit, trimEarlierSteps } = await import("./context-guard.ts");
const Context = await import("./context.ts");

beforeEach(() => {
	summarizer.requests.length = 0;
	summarizer.answer = undefined;
});

const base = { threadId: "t1", owner: "p1", runId: "wrun_1", modelId: "test/model", recalled: "", skills: [], connectors: "", excerpts: "" };
/** 300,000 tokens: the trigger is 200,000 and the limit 270,000. With a ratio of 1,000, that is 200 and 270 estimated text tokens. */
const WINDOW = 300_000;
const RATIO = 1_000;

const user = (text: string): ModelMessage => ({ role: "user", content: text });
const reply = (text: string): ModelMessage => ({ role: "assistant", content: text });
const call = (id: string): ModelMessage => ({ role: "assistant", content: [{ type: "tool-call", toolCallId: id, toolName: "web_fetch", input: {} }] });
const result = (id: string, value: string, toolName = "web_fetch"): ModelMessage => ({
	role: "tool",
	content: [{ type: "tool-result", toolCallId: id, toolName, output: { type: "text", value } }],
});
const summary: ModelMessage = { role: "user", content: "<summary>Earlier: they asked about ramen.</summary>" };

function guardFor(messages: ModelMessage[], { ratio = RATIO, window = WINDOW, toolTokens = 0 }: { ratio?: number; window?: number | null; toolTokens?: number } = {}) {
	const context: ThreadContext = { messages, estimate: estimate(messages), ratio, window };
	return new ContextGuard(base, context, toolTokens, new WritableStream<ModelCallStreamPart>(), "Test Model");
}

describe("ContextGuard.initialMessages", () => {
	it("gives the thread as it is when it is under the trigger, with no summary", async () => {
		const messages = [user("hello"), reply("hi")];
		expect(await guardFor(messages).initialMessages("Be brief.")).toBe(messages);
		expect(summarizer.requests).toEqual([]);
	});

	it("summarizes a thread over the trigger, and gives the summarized messages", async () => {
		const messages = [user("a".repeat(900)), reply("b".repeat(200)), user("now?")];
		for (const kind of ["compacted", "left-out"] as const) {
			summarizer.answer = () => ({ kind, messages: [summary, user("now?")], tokens: 10 });
			expect(await guardFor(messages, { toolTokens: 5 }).initialMessages("Be brief.")).toEqual([summary, user("now?")]);
		}
		const [request] = summarizer.requests;
		expect(request).toMatchObject({ ...base, mode: "start", ratio: RATIO, window: WINDOW });
		expect(request?.envelope).toBeGreaterThan(5);
	});

	it("refuses a message the summary can't bring under the limit", async () => {
		const messages = [user("a".repeat(2_000))];
		summarizer.answer = () => ({ kind: "over-limit", tokens: 600_000, limit: 270_000 });
		await expect(guardFor(messages).initialMessages("x")).rejects.toThrow(
			new ContextOverLimitError("This message is too long for Test Model. Shorten it, or attach the text as a file."),
		);

		// Unchanged and still over the limit: refused too.
		summarizer.answer = () => ({ kind: "unchanged" });
		const refused = guardFor(messages).initialMessages("x");
		await expect(refused).rejects.toBeInstanceOf(ContextOverLimitError);
		await expect(refused).rejects.toHaveProperty("name", "ContextOverLimitError");
	});

	it("sends the thread unchanged when the summary changes nothing and it fits the limit", async () => {
		// Over the trigger (200 text tokens), under the limit (270).
		const messages = [user("a".repeat(900))];
		summarizer.answer = () => ({ kind: "unchanged" });
		expect(await guardFor(messages).initialMessages("x")).toBe(messages);
		expect(summarizer.requests).toHaveLength(1);
	});
});

describe("ContextGuard.beforeCall", () => {
	it("keeps a call under the trigger as it is, and remembers its estimate", async () => {
		const messages = [user("hello")];
		const guard = guardFor(messages, { toolTokens: 7 });
		expect(await guard.beforeCall("Be brief.", messages, { first: true, measured: 0 })).toBe(messages);
		expect(guard.estimate.text).toBe(estimate([{ role: "system", content: "Be brief." }, ...messages]).text + 7);
		expect(summarizer.requests).toEqual([]);
	});

	it("summarizes what came before the current turn once a reply, and keeps the turn word for word", async () => {
		const earlier = [user("o".repeat(1_000)), reply("old answer")];
		const turn = [user("new question"), call("a"), result("a", "short page")];
		const guard = guardFor([...earlier, ...turn]);
		summarizer.answer = () => ({ kind: "compacted", messages: [summary], tokens: 20 });
		const kept = await guard.beforeCall("Be brief.", [...earlier, ...turn], { first: false, measured: 0 });
		expect(kept).toEqual([summary, ...turn]);
		const [request] = summarizer.requests;
		expect(request?.mode).toBe("turn");
		expect(request?.turn).toEqual(estimate(turn));

		// A second call over the trigger is not summarized again: the turn is what it is.
		await expect(guard.beforeCall("Be brief.", [...earlier, ...turn], { first: false, measured: 0 })).rejects.toThrow(/This reply grew too long for Test Model/);
		expect(summarizer.requests).toHaveLength(1);
	});

	it("keeps the messages when the summary of the earlier turns changes nothing, and refuses them over the limit", async () => {
		const messages = [user("o".repeat(1_000)), reply("old"), user("new")];
		summarizer.answer = () => ({ kind: "unchanged" });
		await expect(guardFor(messages).beforeCall("x", messages, { first: true, measured: 0 })).rejects.toThrow(/This message is too long/);
		expect(summarizer.requests).toHaveLength(1);
	});

	it("does not summarize when that can't bring the call under the trigger, or there is nothing before the turn", async () => {
		// The current turn alone is over the trigger.
		const big = [user("old"), reply("old"), user("n".repeat(1_000))];
		await expect(guardFor(big).beforeCall("x", big, { first: true, measured: 0 })).rejects.toBeInstanceOf(ContextOverLimitError);
		// No message of the person's: no turn.
		const noTurn = [reply("r".repeat(1_200))];
		await expect(guardFor(noTurn).beforeCall("x", noTurn, { first: true, measured: 0 })).rejects.toBeInstanceOf(ContextOverLimitError);
		// Only the instructions.
		await expect(guardFor([]).beforeCall("i".repeat(1_200), [], { first: true, measured: 0 })).rejects.toBeInstanceOf(ContextOverLimitError);
		expect(summarizer.requests).toEqual([]);
	});

	it("cuts the long tool results of the turn's earlier steps when the turn alone is over the trigger", async () => {
		const page = "p".repeat(900_000);
		const messages = [user("read both"), call("a"), result("a", page), call("b"), result("b", "the last page")];
		const kept = await guardFor(messages, { ratio: 1 }).beforeCall("x", messages, { first: true, measured: 0 });
		expect(kept).toHaveLength(messages.length);
		const cut = kept[2];
		expect(cut?.role === "tool" && cut.content[0]?.type === "tool-result" ? cut.content[0].output : undefined).toEqual({
			type: "text",
			value: `${"p".repeat(1_000)}…\n[Trimmed: this web_fetch result is from an earlier turn and had 900000 characters. Run the tool again if you need the rest.]`,
		});
		expect(kept[4]).toBe(messages[4]);
		expect(summarizer.requests).toEqual([]);
	});

	it("counts from the last call's measured tokens plus an estimate of what was added since", async () => {
		const messages = [user("hello")];
		const guard = guardFor(messages, { ratio: 1 });
		await guard.beforeCall("x", messages, { first: true, measured: 0 });
		// The provider measured far more than estimated: the ratio rises to its cap, 8, and with
		// the new step the call is over the trigger, so the turn's history is offered to the summarizer.
		const grown = [...messages, call("a"), result("a", "r".repeat(400))];
		summarizer.answer = () => ({ kind: "unchanged" });
		expect(await guard.beforeCall("x", grown, { first: false, measured: 199_990 })).toBe(grown);
		expect(summarizer.requests.map((request) => [request.mode, request.ratio])).toEqual([["turn", 8]]);
		// Under the trigger with a measurement: kept as it is.
		const small = guardFor(messages, { ratio: 1 });
		await small.beforeCall("x", messages, { first: true, measured: 0 });
		expect(await small.beforeCall("x", grown, { first: false, measured: 100 })).toBe(grown);
	});

	it("takes an unknown window as 128,000 tokens", async () => {
		const messages = [user("hello")];
		expect(await guardFor(messages, { window: null }).initialMessages("x")).toBe(messages);
	});

	it("counts deferred binary files by their metadata byte size and reuses initialMessages estimate on step 1", async () => {
		const messages: ModelMessage[] = [
			{
				role: "user",
				content: [
					{ type: "text", text: "read this" },
					{ type: "file", mediaType: "application/pdf", filename: "plan.pdf", data: new URL(deferredFileUrl("pdf1", 600_000)) },
					{ type: "file", mediaType: "image/png", filename: "chart.png", data: new URL(deferredFileUrl("img1", 200_000)) },
				],
			},
		];
		const context: ThreadContext = { messages, estimate: estimateWithFiles(messages), ratio: 1, window: WINDOW };
		expect(context.estimate.media).toBe(50_000 + 1_600);
		const guard = new ContextGuard(base, context, 10, new WritableStream<ModelCallStreamPart>(), "Test Model");
		const initial = await guard.initialMessages("Be brief.");
		expect(initial).toBe(messages);
		const kept = await guard.beforeCall("Be brief.", initial, { first: true, measured: 0 });
		expect(kept).toBe(messages);
		expect(guard.estimate.media).toBe(51_600);
	});
});

describe("foldCanFit and trimEarlierSteps", () => {
	it("folds only when what stays fits the trigger", () => {
		const prompt = [{ role: "system" as const, content: "s" }, user("o".repeat(4_000)), user("now")];
		expect(foldCanFit(prompt, { system: 1, turn: 2, toolTokens: 0, ratio: 1, trigger: 100 })).toBe(true);
		expect(foldCanFit(prompt, { system: 1, turn: 2, toolTokens: 200, ratio: 1, trigger: 100 })).toBe(false);
	});

	it("leaves the person's messages, the replies, other parts and the last tool message whole", () => {
		const long = "z".repeat(4_000);
		const approval: ModelMessage = { role: "tool", content: [{ type: "tool-approval-response", approvalId: "ap1", approved: true }] };
		const prompt: ModelMessage[] = [result("old", long), user("go"), call("a"), result("a", long), approval, call("b"), result("b", long)];
		const trimmed = trimEarlierSteps(prompt);
		expect(trimmed[0]).toBe(prompt[0]);
		expect(trimmed[3]).not.toEqual(prompt[3]);
		expect(trimmed[4]).toEqual(approval);
		expect(trimmed[6]).toBe(prompt[6]);
	});
});

describe("trimOldToolResults", () => {
	const long = "x".repeat(5_000);
	const turn = (text: string, id: string) => [user(text), call(id), result(id, long), reply("answer")];

	it("cuts long results older than the last two turns, and keeps them cut on the next call", () => {
		const thread = [...turn("one", "a"), ...turn("two", "b"), ...turn("three", "c")];
		const trimmed = Context.trimOldToolResults(thread);
		expect(JSON.stringify(trimmed[2])).toMatch(/Trimmed: this web_fetch result/);
		expect(trimmed.slice(4)).toEqual(thread.slice(4));
		expect(Context.trimOldToolResults(thread)).toEqual(trimmed);
		expect(Context.trimOldToolResults(thread.slice(0, 8))).toEqual(thread.slice(0, 8));
	});

	it("leaves the parts of a tool message that are not results", () => {
		const approval: ModelMessage = { role: "tool", content: [{ type: "tool-approval-response", approvalId: "x", approved: false }] };
		const thread = [user("one"), approval, ...turn("two", "b"), ...turn("three", "c")];
		expect(Context.trimOldToolResults(thread)[1]).toEqual(approval);
	});
});

describe("trimResult", () => {
	const part = (output: ToolResultPart["output"]): ToolResultPart => ({ type: "tool-result", toolCallId: "c", toolName: "run_python", output });

	it("cuts text, error text, JSON and error JSON over 3,000 characters to their first 1,000", () => {
		for (const output of [
			{ type: "text", value: "t".repeat(3_001) },
			{ type: "error-text", value: "e".repeat(3_500) },
			{ type: "json", value: { text: "j".repeat(4_000) } },
			{ type: "error-json", value: ["k".repeat(4_000)] },
		] as const) {
			const trimmed = Context.trimResult(part(output));
			expect(trimmed.output.type).toBe("text");
			expect(trimmed.output.type === "text" && trimmed.output.value).toMatch(/^.{1000}…\n\[Trimmed: this run_python result/s);
		}
	});

	it("leaves short results and results that are not text", () => {
		const short = part({ type: "text", value: "s".repeat(3_000) });
		expect(Context.trimResult(short)).toBe(short);
		const content = part({ type: "content", value: [{ type: "text", text: "c".repeat(5_000) }] });
		expect(Context.trimResult(content)).toBe(content);
	});
});

describe("turnsStart", () => {
	it("finds where the last turns start, or 0 when there are fewer", () => {
		const roles = ["system", "user", "assistant", "user", "assistant", "tool", "user"];
		expect(Context.turnsStart(roles, 1)).toBe(6);
		expect(Context.turnsStart(roles, 2)).toBe(3);
		expect(Context.turnsStart(roles, 3)).toBe(1);
		expect(Context.turnsStart(roles, 4)).toBe(0);
		expect(Context.turnsStart(["user"], 2)).toBe(0);
		expect(Context.turnsStart([], 1)).toBe(0);
		expect(Context.WHOLE_TURNS).toBe(2);
	});
});

describe("addRecalledMemory and addWorkspaceExcerpts", () => {
	it("add their note before the person's latest message, as text", () => {
		const thread = [user("first"), reply("ok"), user("second")];
		const withMemory = Context.addRecalledMemory(thread, "1. likes tea");
		expect(withMemory.slice(0, 2)).toEqual(thread.slice(0, 2));
		expect(withMemory[2]).toEqual({
			role: "user",
			content: [
				{ type: "text", text: "<memory>\n1. likes tea\n</memory>" },
				{ type: "text", text: "second" },
			],
		});

		const parts: ModelMessage = {
			role: "user",
			content: [
				{ type: "text", text: "look" },
				{ type: "image", image: new URL("https://example.com/a.png") },
			],
		};
		const withExcerpts = Context.addWorkspaceExcerpts([parts], "<workspace_excerpts>x</workspace_excerpts>");
		expect(withExcerpts[0]?.content).toEqual([{ type: "text", text: "<workspace_excerpts>x</workspace_excerpts>" }, ...(Array.isArray(parts.content) ? parts.content : [])]);
	});

	it("change nothing when there is nothing to add, or no message of the person's", () => {
		const thread = [user("first")];
		expect(Context.addRecalledMemory(thread, "")).toBe(thread);
		expect(Context.addWorkspaceExcerpts(thread, "")).toBe(thread);
		const replies = [reply("only a reply")];
		expect(Context.addRecalledMemory(replies, "memory")).toBe(replies);
	});
});

describe("dropOtherModelsReasoning", () => {
	const details = { openrouter: { reasoning_details: [{ type: "reasoning.encrypted", data: "sig" }], other: 1 } };
	const assistant = (id: string, model: string | undefined, parts: UIMessage["parts"]): UIMessage => ({ id, role: "assistant", parts, ...(model && { metadata: { model } }) });
	const signed: UIMessage["parts"] = [
		{ type: "reasoning", text: "thinking", state: "done" },
		{ type: "text", text: "answer", state: "done", providerMetadata: details },
		{ type: "tool-web_fetch", toolCallId: "c1", state: "output-available", input: {}, output: "page", callProviderMetadata: details },
		{ type: "text", text: "plain", state: "done", providerMetadata: { anthropic: { cacheCreation: 1 } } },
	];

	it("drops the reasoning and its signatures from replies another model wrote", () => {
		const [stripped] = Context.dropOtherModelsReasoning([assistant("m1", "anthropic/claude", signed)], "deepseek/v4");
		expect(stripped?.parts.map((part) => part.type)).toEqual(["text", "tool-web_fetch", "text"]);
		expect(stripped?.parts[0]).toMatchObject({ providerMetadata: { openrouter: { other: 1 } } });
		expect(JSON.stringify(stripped)).not.toContain("reasoning_details");
		expect(stripped?.parts[2]).toBe(signed[3]);
	});

	it("keeps a part that has the signature in one of its two places, and strips only that one", () => {
		const part = { type: "text" as const, text: "a", state: "done" as const, providerMetadata: details, callProviderMetadata: { openrouter: { id: "x" } } };
		const [stripped] = Context.dropOtherModelsReasoning([assistant("m1", "anthropic/claude", [part])], "other/model");
		expect(stripped?.parts[0]).toEqual({ ...part, providerMetadata: { openrouter: { other: 1 } }, callProviderMetadata: { openrouter: { id: "x" } } });
	});

	it("keeps the reasoning of this model's replies, of the kept reply, of replies with no model, and of the person", () => {
		const own = assistant("m1", "anthropic/claude", signed);
		const kept = assistant("m2", "other/model", signed);
		const unknown = assistant("m3", undefined, signed);
		const person: UIMessage = { id: "u1", role: "user", parts: [{ type: "text", text: "hi" }], metadata: { model: "x" } };
		expect(Context.dropOtherModelsReasoning([own, kept, unknown, person], "anthropic/claude", "m2")).toEqual([own, kept, unknown, person]);
	});

	it("drops it under Auto, which may pick another model", () => {
		const [stripped] = Context.dropOtherModelsReasoning([assistant("m1", "openrouter/auto", signed)], "openrouter/auto");
		expect(stripped?.parts.some((part) => part.type === "reasoning")).toBe(false);
	});
});
