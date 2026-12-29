/**
 * The chat workflow's steps (steps.ts), run as plain functions, as Workflow runs them once
 * it decided to. Each step loads its modules and runs its Effect on the app's runtime
 * (runtime/step.ts): here that runtime holds fakes of the services the steps use, and the
 * modules whose work is tested elsewhere (the reply's tools, the thread's context, the
 * summarizer, the source tools, the built-in Tools and the save) are fakes that keep
 * what they were asked. Also the cache marks (cache.ts), which the model step adds.
 */
import type { LanguageModelV4Prompt } from "@ai-sdk/provider";
import type { ModelCallStreamPart } from "@ai-sdk/workflow";
import type { ModelMessage, UIMessage } from "ai";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompactionState, CompactRequest } from "../compaction/compaction.ts";
import * as Connectors from "../mcp/Connectors.ts";
import * as WorkspaceConnectors from "../mcp/WorkspaceConnectors.ts";
import * as Memory from "../memory.ts";
import * as RunPython from "../python/tool.ts";
import * as Skills from "../skills.ts";
import * as Threads from "../threads/Threads.ts";
import { ToolRegistry } from "../tools/ToolRegistry.ts";
import type { ChatTurn } from "./chat.ts";
import type { ThreadContext } from "./thread-messages.ts";

/** What the fakes were asked, and what they answer. */
const fakes = vi.hoisted(() => ({
	runtime: undefined as unknown,
	attempt: 1,
	asked: [] as unknown[][],
	context: undefined as unknown,
	workspace: undefined as unknown,
	workspaceFails: false,
	/** Draft answers the source tool sends while it writes. */
	drafts: [] as unknown[],
	toolBreaks: false,
}));

const record = (name: string, ...args: unknown[]) => void fakes.asked.push([name, ...args]);

vi.mock("../runtime/runtime.ts", () => ({ runtime: () => fakes.runtime }));
vi.mock("workflow", async (importOriginal) => {
	const workflow = await importOriginal<typeof import("workflow")>();
	return { ...workflow, getStepMetadata: () => ({ attempt: fakes.attempt }), getWorkflowMetadata: () => ({ workflowRunId: "wrun_TEST" }) };
});
vi.mock("./reply-tools.ts", async () => {
	const Effect = await import("effect/Effect");
	return {
		isUnattended: () => false,
		systemPrompt: (turn: ChatTurn, context: { guidance: string; sourcesOnly: boolean; toolGuidance: string[] }) =>
			`system for ${turn.threadId}: ${context.guidance}; sourcesOnly=${context.sourcesOnly}; ${context.toolGuidance.join()}`,
		toolSetup: (turn: unknown, brandName: string) =>
			Effect.sync(() => (record("toolSetup", turn), { setup: { specs: [], tokens: 42, approvable: [], planContext: {} }, guidance: [`Tools of ${brandName}`] })),
		planToolCalls: (...args: unknown[]) => Effect.sync(() => (record("planToolCalls", ...args), [{ planned: true }])),
	};
});
vi.mock("./thread-messages.ts", async () => {
	const Effect = await import("effect/Effect");
	return { loadThreadContext: (threadId: string, options: unknown) => Effect.sync(() => (record("loadThreadContext", threadId, options), fakes.context)) };
});
vi.mock("../workspaces/documents/turn.ts", async () => {
	const Effect = await import("effect/Effect");
	const Option = await import("effect/Option");
	return {
		workspaceTurn: (input: unknown) =>
			Effect.suspend(() => {
				record("workspaceTurn", input);
				return fakes.workspaceFails ? Effect.die(new Error("workspace down")) : Effect.succeed(Option.fromNullishOr(fakes.workspace));
			}),
	};
});
vi.mock("../compaction/compact.ts", async () => {
	const Effect = await import("effect/Effect");
	return {
		compact: (request: CompactRequest, options: { lastAttempt: boolean; status: (state: CompactionState) => Promise<void> }) =>
			Effect.promise(async () => {
				record("compact", request.mode, options.lastAttempt);
				await options.status({ state: "running" });
				await options.status({ state: "done", through: "m9" });
				return { kind: "unchanged" };
			}),
	};
});
vi.mock("../workspaces/documents/source-tools.ts", async () => {
	const Effect = await import("effect/Effect");
	return {
		runSourceTool: (scope: unknown, call: unknown, onDraft: (draft: unknown) => void) =>
			Effect.sync(() => {
				record("runSourceTool", scope, call);
				for (const draft of fakes.drafts) onDraft(draft);
				return { output: "answer", failed: false, completesReply: true };
			}),
	};
});
vi.mock("./reply.ts", async () => {
	const Effect = await import("effect/Effect");
	return {
		saveRunReply: (...args: unknown[]) => Effect.sync(() => record("saveRunReply", ...args)),
		finishFailedRun: (...args: unknown[]) => Effect.sync(() => record("finishFailedRun", ...args)),
	};
});

const Steps = await import("./steps.ts");
const { withCacheMarks, needsCacheMarks } = await import("./cache.ts");

/** The thread's messages; the first `failReads` reads fail. */
const thread = { messages: [] as UIMessage[], failReads: 0, skillsFail: false };
const unused = Effect.die("unused");
const services = Layer.mergeAll(
	Layer.succeed(
		Threads.Threads,
		Threads.Threads.of({
			load: (threadId: string) =>
				Effect.suspend(() => {
					record("load", threadId);
					return thread.failReads-- > 0 ? Effect.die(new Error("database busy")) : Effect.succeed(thread.messages);
				}),
		} as unknown as Threads.Threads["Service"]),
	),
	Layer.succeed(
		Memory.Memory,
		Memory.Memory.of({
			forRun: (ctx: Memory.MemoryContext, messages: UIMessage[]) => Effect.succeed({ guidance: "remember well", recalled: `${messages.length} messages for ${ctx.user}` }),
		} as unknown as Memory.Memory["Service"]),
	),
	Layer.succeed(
		Connectors.Connectors,
		Connectors.Connectors.of({
			connectorCatalogFor: () => Effect.succeed({ tools: [], connectors: [], leftOut: 0 }),
			callConnectorTool: (connectionId: string, tool: string, input: unknown, owner: string, approved: boolean) =>
				Effect.sync(() => (record("callConnectorTool", connectionId, tool, input, owner, approved), "connector said ok")),
		} as unknown as Connectors.Connectors["Service"]),
	),
	Layer.succeed(
		WorkspaceConnectors.WorkspaceConnectors,
		WorkspaceConnectors.WorkspaceConnectors.of({
			catalogFor: () => Effect.succeed({ tools: [], connectors: [], leftOut: 0 }),
			callTool: (connectionId: string, tool: string, input: unknown, owner: string, approved: boolean, workspaceId?: string) =>
				Effect.sync(() => (record("callConnectorTool", connectionId, tool, input, owner, approved, workspaceId), "connector said ok")),
		} as unknown as WorkspaceConnectors.WorkspaceConnectors["Service"]),
	),
	Layer.succeed(
		Skills.Skills,
		Skills.Skills.of({
			active: Effect.suspend(() =>
				thread.skillsFail ? Effect.die(new Error("skills down")) : Effect.succeed([{ name: "notes", description: "Notes", automatic: true, body: "Write notes." }]),
			),
		} as unknown as Skills.Skills["Service"]),
	),
	Layer.succeed(
		ToolRegistry,
		ToolRegistry.of({
			executeStep: (...args: unknown[]) =>
				Effect.suspend(() => (record("executeStep", ...args), fakes.toolBreaks ? Effect.die(new Error("Connection reset.")) : Effect.succeed({ ok: true, output: "done" }))),
		} as unknown as ToolRegistry["Service"]),
	),
	Layer.succeed(
		RunPython.RunPython,
		RunPython.RunPython.of({ execute: (input, context) => Effect.sync(() => (record("python", input, context), { ok: true, stdout: "2", stderr: "", files: [] })) }),
	),
);
const runtime = ManagedRuntime.make(services);
fakes.runtime = runtime;
afterAll(() => runtime.dispose());

const baseContext: ThreadContext = { messages: [{ role: "user", content: "hi" }], estimate: { text: 1, media: 0 }, ratio: 1.6, window: 128_000 };

beforeEach(() => {
	fakes.asked.length = 0;
	fakes.attempt = 1;
	fakes.context = baseContext;
	fakes.workspace = undefined;
	fakes.workspaceFails = false;
	fakes.drafts = [];
	fakes.toolBreaks = false;
	thread.messages = [{ id: "u1", role: "user", parts: [{ type: "text", text: "read https://example.com/a" }] }];
	thread.failReads = 0;
	thread.skillsFail = false;
});

/** A stream that keeps what is written to it. */
function sink({ failWrites = false } = {}) {
	const parts: unknown[] = [];
	let closed = false;
	const writable = new WritableStream<ModelCallStreamPart>({
		write: (part) => {
			if (failWrites) throw new Error("stream gone");
			parts.push(part);
		},
		close: () => void (closed = true),
	});
	return { parts, writable, closed: () => closed };
}

const turn: ChatTurn = { threadId: "t1", owner: "p1", model: { id: "test/model", name: "Test" }, python: true, today: "2026-12-06", maxSteps: 10, continued: null, web: "search" };
const asked = (name: string) => fakes.asked.filter((each) => each[0] === name).map((each) => each.slice(1));

describe("turnContextStep", () => {
	it("reads memory, connectors, skills, trusted pages and the thread once, and builds the reply's prompt and tools", async () => {
		const { parts, writable } = sink();
		const context = await Steps.turnContextStep(writable, turn, { modelId: "test/model" });
		expect(context.memory).toEqual({ guidance: "remember well", recalled: "1 messages for p1" });
		expect(context.skills.map((skill) => skill.name)).toEqual(["notes"]);
		expect(context.trustedPages.length).toBeGreaterThanOrEqual(0);
		expect(context.workspace).toBeNull();
		expect(context.context).toBe(baseContext);
		expect(context.connectors).toBe("");
		expect(context.system).toBe("system for t1: remember well; sourcesOnly=false; Tools of Ponder");
		expect(context.tools.tokens).toBe(42);
		expect(context.toolsTurn).toEqual({
			threadId: "t1",
			owner: "p1",
			python: true,
			web: "search",
			catalog: context.catalog,
			skills: context.skills,
			trustedPages: context.trustedPages,
			sources: false,
			sourcesOnly: false,
		});
		expect(asked("load")).toEqual([["t1"]]);
		expect(asked("loadThreadContext")).toEqual([
			["t1", { owner: "p1", modelId: "test/model", recalled: "1 messages for p1", skills: context.skills, connectors: "", excerpts: "", keepReasoningOf: undefined }],
		]);
		expect(asked("workspaceTurn")).toEqual([]);
		// No saved summary: nothing is said to the page.
		expect(parts).toEqual([]);
	});

	it("reads the workspace of a workspace chat, and keeps it to its sources with the web off", async () => {
		fakes.workspace = { name: "Docs", instructions: "Be exact.", sources: [{ name: "a.pdf", pages: 3 }], excerpts: "<workspace_excerpts>x</workspace_excerpts>" };
		const context = await Steps.turnContextStep(sink().writable, { ...turn, workspaceId: "w1", web: "off" }, { modelId: "test/model", keepReasoningOf: "m7" });
		expect(asked("workspaceTurn")).toEqual([[{ owner: "p1", workspaceId: "w1", threadId: "t1", research: false }]]);
		expect(context.toolsTurn).toMatchObject({ workspaceId: "w1", sources: true, sourcesOnly: true });
		expect(asked("loadThreadContext")[0]?.[1]).toMatchObject({ excerpts: "<workspace_excerpts>x</workspace_excerpts>", keepReasoningOf: "m7" });
	});

	it("puts the <dashboard> note with the latest message only, and leaves the system prompt as it is", async () => {
		const dashboard = { title: "Sales", description: "", connectorName: "ERP", connectorSlug: "erp", path: "/app/sales-invoice", currentPath: "/app/sales-invoice/SINV-1" };
		const context = await Steps.turnContextStep(sink().writable, { ...turn, dashboard }, { modelId: "test/model" });
		expect(context.connectors).toMatch(/^<dashboard title="Sales" connector="ERP" connector_slug="erp">/);
		expect(context.connectors).toContain("Current path: /app/sales-invoice/SINV-1");
		expect(context.system).toBe("system for t1: remember well; sourcesOnly=false; Tools of Ponder");
		expect(asked("loadThreadContext")[0]?.[1]).toMatchObject({ connectors: context.connectors });
	});

	it("says a saved summary to the page, as the reply that wrote it did", async () => {
		fakes.context = { ...baseContext, through: "m3" };
		const { parts } = sink();
		const writable = new WritableStream<ModelCallStreamPart>({ write: (part) => void parts.push(part) });
		await Steps.turnContextStep(writable, turn, { modelId: "test/model" });
		expect(parts).toEqual([{ type: "raw", rawValue: { ponderCompaction: { state: "done", through: "m3" } } }, { type: "finish-step" }, { type: "start-step" }]);
	});

	it("reads the thread again after a failed read, and goes on without a part that keeps failing", { timeout: 15_000 }, async () => {
		thread.failReads = 1;
		thread.skillsFail = true;
		fakes.workspaceFails = true;
		const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const warnings = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const context = await Steps.turnContextStep(sink().writable, { ...turn, workspaceId: "w1", web: "research" }, { modelId: "test/model" });
		expect(context.memory.recalled).toBe("1 messages for p1");
		expect(context.skills).toEqual([]);
		expect(context.workspace).toBeNull();
		expect(asked("load")).toEqual([["t1"], ["t1"]]);
		expect(asked("workspaceTurn")[0]?.[0]).toMatchObject({ research: true });
		expect(errors.mock.calls.map((call) => String(call[0]))).toEqual(
			expect.arrayContaining([expect.stringMatching(/^reply degraded: skills/), expect.stringMatching(/^reply degraded: workspace/)]),
		);
		expect(warnings).toHaveBeenCalled();
		errors.mockRestore();
		warnings.mockRestore();
	});
});

describe("compactStep", () => {
	it("tells the page while it summarizes, and leaves the old messages out only on its last attempt", async () => {
		const request = { mode: "start" } as unknown as CompactRequest;
		const { parts } = sink();
		const writable = new WritableStream<ModelCallStreamPart>({ write: (part) => void parts.push(part) });
		expect(await Steps.compactStep(writable, request)).toEqual({ kind: "unchanged" });
		fakes.attempt = Steps.COMPACT_RETRIES + 1;
		await Steps.compactStep(writable, request);
		expect(asked("compact")).toEqual([
			["start", false],
			["start", true],
		]);
		expect(parts.slice(0, 4)).toEqual([
			{ type: "raw", rawValue: { ponderCompaction: { state: "running" } } },
			{ type: "raw", rawValue: { ponderCompaction: { state: "done", through: "m9" } } },
			{ type: "finish-step" },
			{ type: "start-step" },
		]);
		expect(Steps.compactStep.maxRetries).toBe(2);
	});
});

describe("sourceToolStep", () => {
	const call = { tool: "sources" as const, name: "ask_sources" as const, input: { question: "Q?" }, scope: { owner: "p1", workspaceId: "w1", threadId: "t1" } };

	it("runs the tool keyed by the run and the call, and streams each draft as the call's output so far", async () => {
		fakes.drafts = [{ text: "Part" }, { text: "Partial answer" }];
		const { parts, writable } = sink();
		const outcome = await Steps.sourceToolStep(call, "call-1", writable);
		expect(outcome).toEqual({ output: "answer", failed: false, completesReply: true });
		expect(asked("runSourceTool")).toEqual([[call.scope, { name: "ask_sources", input: { question: "Q?" }, toolCallId: "call-1", turnKey: "wrun_TEST" }]]);
		expect(parts).toEqual(fakes.drafts.map((draft) => ({ type: "raw", rawValue: { ponderSourceAnswer: { toolCallId: "call-1", draft } } })));
	});

	it("gives the answer when a draft can't be written", async () => {
		fakes.drafts = [{ text: "lost" }];
		const { writable } = sink({ failWrites: true });
		expect((await Steps.sourceToolStep(call, "call-2", writable)).output).toBe("answer");
	});
});

describe("the tool steps", () => {
	it("run Python and connectors on the app's services", async () => {
		expect(await Steps.runPythonStep({ code: "print(1+1)", inputs: [] }, "t1", "p1")).toEqual({ ok: true, stdout: "2", stderr: "", files: [] });
		expect(await Steps.callConnectorToolStep("c1", "create_issue", { title: "x" }, "p1", true)).toBe("connector said ok");
		expect(fakes.asked).toEqual([
			["python", { code: "print(1+1)", inputs: [] }, { threadId: "t1", owner: "p1" }],
			["callConnectorTool", "c1", "create_issue", { title: "x" }, "p1", true, undefined],
		]);
		// A connector call is never run twice.
		expect(Steps.callConnectorToolStep.maxRetries).toBe(0);
	});

	it("run a built-in Tool through the registry, as the reply's person, and never twice when it acts", async () => {
		const context = { owner: "p1", threadId: "t1", workspaceId: "w1", toolCallId: "call-1" };
		const search = { tool: "builtin", name: "web_search", input: { query: "ramen" }, once: false, approved: false } as const;
		const email = { tool: "builtin", name: "send_email", input: { subject: "Hi" }, once: true, approved: true } as const;
		expect(await Steps.runToolStep(search, context)).toEqual({ ok: true, output: "done" });
		expect(await Steps.runOnceToolStep(email, context)).toEqual({ ok: true, output: "done" });
		expect(asked("executeStep")).toEqual([
			[search, context],
			[email, context],
		]);
		expect(Steps.runOnceToolStep.maxRetries).toBe(0);
		// Workflow's own retries: it reads the property, and none is set.
		expect(Steps.runToolStep).not.toHaveProperty("maxRetries");
		// Thrown, so that Workflow runs a retryable step again.
		fakes.toolBreaks = true;
		await expect(Steps.runToolStep(search, context)).rejects.toThrow("Connection reset.");
	});

	it("plans the model's tool calls", async () => {
		const messages: ModelMessage[] = [{ role: "user", content: "hi" }];
		const toolsTurn = { threadId: "t1" } as unknown as Parameters<typeof Steps.planToolCallsStep>[0];
		expect(await Steps.planToolCallsStep(toolsTurn, [], messages)).toEqual([{ planned: true }]);
		await Steps.planToolCallsStep(toolsTurn, [], messages, true);
		expect(asked("planToolCalls")).toEqual([
			[toolsTurn, [], messages, false],
			[toolsTurn, [], messages, true],
		]);
	});
});

describe("the last steps", () => {
	it("save the reply, or mark the run failed, with what the run carried on", async () => {
		const continued = { messageId: "m1", baseParts: 2 };
		await Steps.saveReplyStep("t1", "p1", "wrun_1", "test/model");
		await Steps.saveReplyStep("t1", "p1", "wrun_1", "test/model", true, continued);
		await Steps.finishRunStep("t1", "wrun_1", "test/model");
		await Steps.finishRunStep("t1", "wrun_1", "test/model", continued);
		expect(fakes.asked).toEqual([
			["saveRunReply", "t1", "p1", "wrun_1", "test/model", { failed: false, continued: null }],
			["saveRunReply", "t1", "p1", "wrun_1", "test/model", { failed: true, continued }],
			["finishFailedRun", "t1", "wrun_1", "test/model", null],
			["finishFailedRun", "t1", "wrun_1", "test/model", continued],
		]);
	});

	it("end the reply's stream, with the error first when there is one", async () => {
		const failed = sink();
		await Steps.endReplyStream(failed.writable, "The model could not finish.");
		expect(failed.parts).toEqual([{ type: "error", error: "The model could not finish." }]);
		expect(failed.closed()).toBe(true);
		const done = sink();
		await Steps.endReplyStream(done.writable);
		expect(done.parts).toEqual([]);
		expect(done.closed()).toBe(true);
	});

	it("throw the step's failure as the error itself", async () => {
		// The runtime has no RunPython: the step's Effect dies, and the step throws the defect.
		const broken = ManagedRuntime.make(Layer.empty);
		fakes.runtime = broken;
		await expect(Steps.runPythonStep({ code: "1", inputs: [] }, "t1", "p1")).rejects.toThrow(/RunPython/);
		fakes.runtime = runtime;
		await broken.dispose();
	});
});

describe("cache marks", () => {
	const text = (value: string) => [{ type: "text" as const, text: value }];
	const toolCall = (id: string) => ({ role: "assistant" as const, content: [{ type: "tool-call" as const, toolCallId: id, toolName: "web_fetch", input: {} }] });
	const results = (...ids: string[]) => ({
		role: "tool" as const,
		content: ids.map((id) => ({ type: "tool-result" as const, toolCallId: id, toolName: "web_fetch", output: { type: "text" as const, value: "page" } })),
	});
	const prompt: LanguageModelV4Prompt = [
		{ role: "system", content: "instructions" },
		{ role: "user", content: text("first") },
		toolCall("a"),
		results("a"),
		{ role: "assistant", content: text("answer") },
		{ role: "user", content: text("second") },
		{ role: "assistant", content: text("answer") },
		{ role: "user", content: text("third") },
		toolCall("b"),
		results("b", "c"),
	];
	const isMarked = (value: { providerOptions?: Record<string, unknown> }) => Boolean(value.providerOptions?.openrouter);
	const marksOf = (messages: LanguageModelV4Prompt) =>
		withCacheMarks(messages).flatMap((message, index) => [
			...(isMarked(message) ? [index] : []),
			...(message.role === "tool" ? message.content.filter(isMarked).map(() => index) : []),
		]);

	it("marks the instructions, the ends of the history before the kept turns and the latest, and the last message", () => {
		expect(marksOf(prompt)).toEqual([0, 3, 5, 9]);
		const last = withCacheMarks(prompt)[9];
		expect(last?.role === "tool" ? last.content.map((part) => isMarked(part)) : []).toEqual([false, true]);
		expect(marksOf(prompt.slice(0, 6))).toEqual([0, 3, 5]);
		expect(marksOf([prompt[1]!])).toEqual([0]);
		// A message's own provider options stay.
		const own: LanguageModelV4Prompt = [{ role: "system", content: "i", providerOptions: { other: { x: 1 } } }];
		expect(withCacheMarks(own)[0]?.providerOptions).toEqual({ other: { x: 1 }, openrouter: { cacheControl: { type: "ephemeral" } } });
	});

	it("are asked for Anthropic's models and Auto only", () => {
		expect(needsCacheMarks("anthropic/claude-opus")).toBe(true);
		expect(needsCacheMarks("openrouter/auto")).toBe(true);
		expect(needsCacheMarks("openai/gpt")).toBe(false);
	});
});
