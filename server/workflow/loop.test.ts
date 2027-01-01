/**
 * The reply's agent loop (loop.ts), run as plain functions: the model step, the tool
 * steps and the planning step are fakes that keep what they were asked, and the
 * approvals are signed with a fixed secret (approvals.ts runs for real).
 */
import type { ModelCallStreamPart } from "@ai-sdk/workflow";
import type { ModelMessage, ToolCallPart, ToolResultPart } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { signApproval } from "./approvals.ts";
import { approvedIn } from "./connector-messages.ts";
import type { ModelResponse, ModelToolCall } from "./model-call.ts";
import type { ToolSetup, ToolsTurn } from "./reply-tools.ts";
import { planContextMessages, type PlannedCall } from "./tool-outcomes.ts";

const fakes = vi.hoisted(() => ({
	responses: [] as unknown[],
	plans: [] as unknown[][],
	asked: [] as unknown[][],
	spans: [] as unknown[],
	sourceFails: false,
	sourceCompletes: false,
	connector: undefined as Error | undefined,
	once: undefined as Error | undefined,
	toolFails: false,
	toolOutcome: { ok: true, output: "done" } as unknown,
}));
const record = (name: string, ...args: unknown[]) => void fakes.asked.push([name, ...args]);

vi.mock("../runtime/step.ts", () => ({ runStep: async () => "test-approval-secret" }));
vi.mock("./approval-secret.ts", () => ({ toolApprovalSecret: null }));
vi.mock("./tool-spans.ts", () => ({ sendToolSpans: (spans: unknown[]) => void fakes.spans.push(...spans) }));
vi.mock("./model-call.ts", async (importOriginal) => {
	const original = await importOriginal<typeof import("./model-call.ts")>();
	return {
		...original,
		modelCallStep: async (call: unknown) => {
			record("model", call);
			return fakes.responses.shift();
		},
	};
});
vi.mock("./steps.ts", () => ({
	planToolCallsStep: async (...args: unknown[]) => (record("plan", ...args), fakes.plans.shift() ?? []),
	sourceToolStep: async (...args: unknown[]) => {
		record("sources", ...args);
		if (fakes.sourceFails) throw new Error("sources down");
		return { output: "answer", failed: false, completesReply: fakes.sourceCompletes };
	},
	runToolStep: async (...args: unknown[]) => {
		record("retried", ...args);
		if (fakes.toolFails) throw "search broke";
		return fakes.toolOutcome;
	},
	runOnceToolStep: async (...args: unknown[]) => {
		record("once", ...args);
		if (fakes.once) throw fakes.once;
		return fakes.toolOutcome;
	},
	runPythonStep: async (...args: unknown[]) => (record("run_python", ...args), { stdout: "2" }),
	callConnectorToolStep: async (...args: unknown[]) => {
		record("connector_call", ...args);
		if (fakes.connector) throw fakes.connector;
		return "connector result";
	},
}));

const { runReply } = await import("./loop.ts");
const { CreditsRanOutError } = await import("./model-call.ts");

const turn: ToolsTurn = {
	threadId: "t1",
	owner: "o1",
	python: true,
	web: "search",
	catalog: { connectors: [], tools: [], leftOut: 0 },
	skills: [],
	trustedPages: [],
	sources: false,
	sourcesOnly: false,
};
const setup: ToolSetup = {
	specs: [{ name: "web_search", inputSchema: { type: "object" } }],
	tokens: 10,
	approvable: ["web_fetch", "create_schedule"],
	planContext: { web_search: { calls: "turn", keepCallInput: false, keepResultPaths: ["results[].url"] } },
};
const scheduleInput = { title: "Daily", prompt: "Say hi" };
const builtin = (name: string, input: unknown = {}, { once = false, approved = false } = {}) => ({ tool: "builtin" as const, name, input, once, approved });
const call = { runId: "r1", threadId: "t1", owner: "o1", modelId: "openrouter/auto", instructions: "Be kind." };

function sink() {
	const parts: ModelCallStreamPart[] = [];
	const writable = new WritableStream<ModelCallStreamPart>({ write: (part) => void parts.push(part) });
	return { parts, writable };
}

const toolCall = (id: string, toolName: string, input: unknown = {}): ModelToolCall => ({ type: "tool-call", toolCallId: id, toolName, input });
const response = (toolCalls: ModelToolCall[], extra: Partial<ModelResponse> = {}): ModelResponse => ({
	messages: [{ role: "assistant", content: toolCalls.length ? toolCalls : "Done." }],
	toolCalls,
	finishReason: toolCalls.length ? "tool-calls" : "stop",
	inputTokens: 100,
	...extra,
});
const types = (parts: ModelCallStreamPart[]) => parts.map((part) => part.type);
const calledModels = () => fakes.asked.filter(([name]) => name === "model").map(([, model]) => model as { modelId: string; checkCredits: boolean; messages: ModelMessage[] });

beforeEach(() => {
	Object.assign(fakes, {
		responses: [],
		plans: [],
		asked: [],
		spans: [],
		sourceFails: false,
		sourceCompletes: false,
		connector: undefined,
		once: undefined,
		toolFails: false,
		toolOutcome: { ok: true, output: "done" },
	});
});

describe("runReply", () => {
	it("ends when the model answers without tools, through the guard, on the model that answered", async () => {
		const { parts, writable } = sink();
		fakes.responses.push(response([], { answeredBy: "anthropic/claude" }));
		const guardCalls: unknown[] = [];
		const guard = {
			estimate: { text: 5, media: 0 },
			beforeCall: async (instructions: string, messages: ModelMessage[], options: unknown) => (
				guardCalls.push([instructions, options]),
				[...messages, { role: "user" as const, content: "trimmed" }]
			),
		};
		await runReply({ call, messages: [{ role: "user", content: "Hi" }], tools: { ...setup, turn }, writable, maxSteps: 3, guard });
		expect(guardCalls).toEqual([["Be kind.", { first: true, measured: 0 }]]);
		const [model] = calledModels();
		expect(model).toMatchObject({ modelId: "openrouter/auto", checkCredits: false, estimated: guard.estimate });
		expect(model!.messages.at(-1)).toEqual({ role: "user", content: "trimmed" });
		expect(parts).toEqual([]);
	});

	it("runs each kind of tool call in its own step, then calls the model again on the model that answered", async () => {
		const { parts, writable } = sink();
		const calls = [
			toolCall("c1", "web_search", { query: "q" }),
			toolCall("c2", "web_fetch", { url: "https://a.example" }),
			toolCall("c3", "run_python", { code: "1+1" }),
			toolCall("c4", "connector_call", { tool: "x" }),
			toolCall("c5", "list_schedules"),
			toolCall("c6", "create_schedule", { title: "Daily" }),
			toolCall("c7", "write_artifact"),
			toolCall("c8", "search_sources", { query: "q" }),
		];
		const plans: PlannedCall[] = [
			{ call: calls[0]!, ask: false, step: builtin("web_search", { query: "q" }) },
			{ call: calls[1]!, ask: false, step: builtin("web_fetch", { url: "https://a.example" }) },
			{ call: calls[2]!, ask: false, step: { tool: "run_python", input: { code: "1+1", inputs: [] } } },
			{ call: calls[3]!, ask: false, step: { tool: "connector_call", connectionId: "k1", toolName: "x", input: {}, approved: false } },
			{ call: calls[4]!, ask: false, step: builtin("list_schedules") },
			{ call: calls[5]!, ask: false, step: builtin("create_schedule", scheduleInput, { once: true, approved: true }) },
			{ call: calls[6]!, ask: false, outcome: { output: "drawn", failed: false } },
			{ call: calls[7]!, ask: false, step: { tool: "sources", name: "search_sources", input: { query: "q" }, scope: { owner: "o1", workspaceId: "w1", threadId: "t1" } } },
		];
		fakes.plans.push(plans);
		fakes.responses.push(response(calls, { answeredBy: "anthropic/claude", inputTokens: 300 }), response([]));
		const guardCalls: unknown[] = [];
		const guard = { estimate: { text: 5, media: 0 }, beforeCall: async (_: string, messages: ModelMessage[], options: unknown) => (guardCalls.push(options), messages) };
		await runReply({ call, messages: [{ role: "user", content: "Do it all" }], tools: { ...setup, turn: { ...turn, workspaceId: "w1" } }, writable, maxSteps: 5, guard });

		expect(guardCalls).toEqual([
			{ first: true, measured: 0 },
			{ first: false, measured: 300 },
		]);
		const models = calledModels();
		expect(models.map((model) => [model.modelId, model.checkCredits])).toEqual([
			["openrouter/auto", false],
			["anthropic/claude", true],
		]);
		const asked = fakes.asked.map(([name]) => name);
		for (const name of ["run_python", "connector_call", "sources"]) expect(asked).toContain(name);
		// The registry's Tools share two steps, told apart by whether a second run would do harm.
		const toolsRun = (kind: string) => fakes.asked.filter(([name]) => name === kind).map(([, step, context]) => [(step as { name: string }).name, context]);
		const context = (toolCallId: string) => ({ owner: "o1", threadId: "t1", workspaceId: "w1", toolCallId });
		expect(toolsRun("retried")).toEqual([
			["web_search", context("c1")],
			["web_fetch", context("c2")],
			["list_schedules", context("c5")],
		]);
		expect(toolsRun("once")).toEqual([["create_schedule", context("c6")]]);
		expect(fakes.asked.find(([name]) => name === "connector_call")).toEqual(["connector_call", "k1", "x", {}, "o1", false, "w1"]);
		expect(types(parts)).toEqual([...Array.from({ length: 8 }, () => "tool-result"), "finish-step", "start-step"]);
		expect(fakes.spans).toHaveLength(8);
		// The second model call reads every result.
		const toolResults = models[1]!.messages.at(-1);
		expect(toolResults?.role).toBe("tool");
	});

	it("gives the model a failed outcome for a step that throws, and an interrupted call's own text", async () => {
		const { parts, writable } = sink();
		fakes.toolFails = true;
		fakes.sourceFails = true;
		fakes.connector = new Error("Step step_1 exceeded max retries");
		fakes.once = new Error("Step step_2 exceeded max retries");
		const calls = [toolCall("c1", "web_search"), toolCall("c2", "ask_sources"), toolCall("c3", "connector_call"), toolCall("c4", "create_schedule")];
		fakes.plans.push([
			{ call: calls[0]!, ask: false, step: builtin("web_search", { query: "q" }) },
			{ call: calls[1]!, ask: false, step: { tool: "sources", name: "ask_sources", input: {}, scope: { owner: "o1", workspaceId: "w1", threadId: "t1" } } },
			{ call: calls[2]!, ask: false, step: { tool: "connector_call", connectionId: "k1", toolName: "x", input: {}, approved: true } },
			{ call: calls[3]!, ask: false, step: builtin("create_schedule", scheduleInput, { once: true, approved: true }) },
		]);
		fakes.responses.push(response(calls), response([]));
		await runReply({ call, messages: [{ role: "user", content: "Go" }], tools: { ...setup, turn }, writable, maxSteps: 2 });
		const errors = parts.filter((part) => part.type === "tool-error");
		expect(errors).toHaveLength(2);
		expect(JSON.stringify(errors)).toContain("search broke");
		expect(JSON.stringify(errors)).toContain("sources down");
		const results = parts.filter((part) => part.type === "tool-result");
		expect(JSON.stringify(results)).toContain("The server restarted during this call");
	});

	it("shows and tells the model why a Tool failed or was refused, with no span for a call that never ran", async () => {
		for (const refused of [false, true]) {
			fakes.spans = [];
			fakes.toolOutcome = { ok: false, output: "Send email is turned off by an admin.", ...(refused && { refused }) };
			const { parts, writable } = sink();
			const calls = [toolCall("c1", "send_email")];
			fakes.plans.push([{ call: calls[0]!, ask: false, step: builtin("send_email", {}, { once: true, approved: true }) }]);
			fakes.responses.push(response(calls), response([]));
			await runReply({ call, messages: [{ role: "user", content: "Go" }], tools: { ...setup, turn }, writable, maxSteps: 2 });
			expect(parts[0]).toMatchObject({ type: "tool-error", error: "Send email is turned off by an admin." });
			expect(calledModels().at(-1)!.messages.at(-1)).toMatchObject({ content: [{ output: { type: "error-text", value: "Send email is turned off by an admin." } }] });
			expect(fakes.spans).toHaveLength(refused ? 0 : 1);
		}
	});

	it("says a call that runs once failed with its own error when it was not cut short", async () => {
		const { parts, writable } = sink();
		fakes.once = new Error("The database is down");
		const calls = [toolCall("c1", "create_schedule")];
		fakes.plans.push([{ call: calls[0]!, ask: false, step: builtin("create_schedule", scheduleInput, { once: true, approved: true }) }]);
		fakes.responses.push(response(calls), response([]));
		await runReply({ call, messages: [{ role: "user", content: "Go" }], tools: { ...setup, turn }, writable, maxSteps: 2 });
		expect(parts[0]).toMatchObject({ type: "tool-error", error: "The database is down" });
	});

	it("warns the model not to assume a call planned by an older version of the server did not take effect", async () => {
		const { parts, writable } = sink();
		const calls = [toolCall("c1", "create_schedule")];
		fakes.plans.push([{ call: calls[0]!, ask: false, step: { tool: "create_schedule", input: scheduleInput } as unknown as ReturnType<typeof builtin> }]);
		fakes.responses.push(response(calls), response([]));
		await runReply({ call, messages: [{ role: "user", content: "Go" }], tools: { ...setup, turn }, writable, maxSteps: 2 });
		expect(parts[0]).toMatchObject({ type: "tool-error", error: expect.stringContaining("may or may not have taken effect") as unknown });
	});

	it("gives planning only what the Tools' rules keep of the chat", async () => {
		const { writable } = sink();
		const calls = [toolCall("c1", "web_search", { query: "PRIVATE" })];
		fakes.plans.push([{ call: calls[0]!, ask: false, outcome: { output: "x", failed: false } }]);
		fakes.responses.push(response(calls), response([]));
		await runReply({ call, messages: [{ role: "user", content: "PRIVATE" }], tools: { ...setup, turn }, writable, maxSteps: 2 });
		expect(fakes.asked.find(([name]) => name === "plan")?.[3]).toEqual([
			{ role: "user", content: "" },
			{ role: "assistant", content: [toolCall("c1", "web_search", {})] },
		]);
	});

	it("fails a connector call with its own error when it was not cut short", async () => {
		const { parts, writable } = sink();
		fakes.connector = new Error("Connector refused");
		const calls = [toolCall("c1", "connector_call")];
		fakes.plans.push([{ call: calls[0]!, ask: false, step: { tool: "connector_call", connectionId: "k1", toolName: "x", input: {}, approved: false } }]);
		fakes.responses.push(response(calls), response([]));
		await runReply({ call, messages: [{ role: "user", content: "Go" }], tools: { ...setup, turn }, writable, maxSteps: 2 });
		expect(parts[0]).toMatchObject({ type: "tool-error", error: "Connector refused" });
	});

	it("ends the reply when ask_sources found an answer", async () => {
		const { parts, writable } = sink();
		fakes.sourceCompletes = true;
		const calls = [toolCall("c1", "ask_sources")];
		fakes.plans.push([{ call: calls[0]!, ask: false, step: { tool: "sources", name: "ask_sources", input: {}, scope: { owner: "o1", workspaceId: "w1", threadId: "t1" } } }]);
		fakes.responses.push(response(calls), response([]));
		await runReply({ call, messages: [{ role: "user", content: "Ask" }], tools: { ...setup, turn }, writable, maxSteps: 3 });
		expect(calledModels()).toHaveLength(1);
		expect(types(parts)).toEqual(["tool-result"]);
	});

	it("asks the person with a signed request, and runs the calls beside it", async () => {
		const { parts, writable } = sink();
		const calls = [toolCall("c1", "web_fetch", { url: "https://x.example" }), toolCall("c2", "write_artifact")];
		fakes.plans.push([
			{ call: calls[0]!, ask: true },
			{ call: calls[1]!, ask: false, outcome: { output: "drawn", failed: false } },
		]);
		fakes.responses.push(response(calls));
		await runReply({ call, messages: [{ role: "user", content: "Fetch" }], tools: { ...setup, turn }, writable, maxSteps: 3 });
		expect(types(parts)).toEqual(["tool-result", "tool-approval-request"]);
		const signature = await signApproval("test-approval-secret", { approvalId: "approval-c1", toolCallId: "c1", toolName: "web_fetch", input: { url: "https://x.example" } });
		expect(parts[1]).toEqual({ type: "tool-approval-request", approvalId: "approval-c1", toolCallId: "c1", signature });
	});

	it("ends the reply at the model's questions, with no approval to sign", async () => {
		const { parts, writable } = sink();
		const calls = [toolCall("c1", "ask_user"), toolCall("c2", "write_artifact")];
		fakes.plans.push([
			{ call: calls[0]!, ask: true, answers: true },
			{ call: calls[1]!, ask: false, outcome: { output: "drawn", failed: false } },
		]);
		fakes.responses.push(response(calls));
		await runReply({ call, messages: [{ role: "user", content: "Plan a trip" }], tools: { ...setup, turn }, writable, maxSteps: 3 });
		expect(types(parts)).toEqual(["tool-result"]);
		expect(calledModels()).toHaveLength(1);
	});

	it("stops after maxSteps model calls", async () => {
		const { writable } = sink();
		const calls = [toolCall("c1", "write_artifact")];
		for (let i = 0; i < 2; i++) {
			fakes.plans.push([{ call: calls[0]!, ask: false, outcome: { output: "drawn", failed: false } }]);
			fakes.responses.push(response(calls));
		}
		await runReply({ call, messages: [{ role: "user", content: "Loop" }], tools: { ...setup, turn }, writable, maxSteps: 2 });
		expect(calledModels()).toHaveLength(2);
	});

	it("stops with CreditsRanOutError when the person's credits ran out between calls", async () => {
		const { writable } = sink();
		const calls = [toolCall("c1", "write_artifact")];
		fakes.plans.push([{ call: calls[0]!, ask: false, outcome: { output: "drawn", failed: false } }]);
		fakes.responses.push(response(calls), { ...response([]), outOfCredits: true });
		await expect(runReply({ call, messages: [{ role: "user", content: "More" }], tools: { ...setup, turn }, writable, maxSteps: 3 })).rejects.toBeInstanceOf(CreditsRanOutError);
	});

	it("says the organisation's credits ran out when they did", async () => {
		const { writable } = sink();
		const calls = [toolCall("c1", "write_artifact")];
		fakes.plans.push([{ call: calls[0]!, ask: false, outcome: { output: "drawn", failed: false } }]);
		fakes.responses.push(response(calls), { ...response([]), outOfCredits: true, orgLimitReached: true });
		await expect(runReply({ call, messages: [{ role: "user", content: "More" }], tools: { ...setup, turn }, writable, maxSteps: 3 })).rejects.toThrow(
			"Your organisation has used today's credits, so this reply stopped here.",
		);
	});
});

describe("runReply after the person answered approvals", () => {
	const approvalMessages = async (
		answers: { id: string; toolName: string; approved: boolean; signed?: boolean }[],
		extraResults: ToolResultPart[] = [],
	): Promise<ModelMessage[]> => {
		const calls: ToolCallPart[] = answers.map(({ id, toolName }) => ({ type: "tool-call", toolCallId: id, toolName, input: { id } }));
		const requests = await Promise.all(
			answers.map(async ({ id, toolName, signed = true }) => ({
				type: "tool-approval-request" as const,
				approvalId: `approval-${id}`,
				toolCallId: id,
				...(signed && { signature: await signApproval("test-approval-secret", { approvalId: `approval-${id}`, toolCallId: id, toolName, input: { id } }) }),
			})),
		);
		const responses = answers.map(({ id, approved }) => ({ type: "tool-approval-response" as const, approvalId: `approval-${id}`, approved }));
		return [
			{ role: "user", content: "Do things" },
			{ role: "assistant", content: [...calls, ...requests] },
			{ role: "tool", content: [...extraResults, ...responses] },
		];
	};

	it("runs the approved calls, refuses the ones that may not run, and records the denied ones", async () => {
		const { parts, writable } = sink();
		const messages = await approvalMessages(
			[
				{ id: "a1", toolName: "web_fetch", approved: true },
				{ id: "a2", toolName: "write_artifact", approved: true },
				{ id: "a3", toolName: "create_schedule", approved: true, signed: false },
				{ id: "a4", toolName: "web_fetch", approved: false },
				{ id: "a5", toolName: "send_email", approved: true },
			],
			[{ type: "tool-result", toolCallId: "other", toolName: "write_artifact", output: { type: "text", value: "beside" } }],
		);
		fakes.plans.push([{ call: toolCall("a1", "web_fetch", { id: "a1" }), ask: false, step: builtin("web_fetch", { url: "https://ok.example" }, { approved: true }) }]);
		fakes.responses.push(response([]));
		const specs = [...setup.specs, { name: "write_artifact", inputSchema: { type: "object" as const } }];
		await runReply({ call, messages, tools: { ...setup, specs, turn }, writable, maxSteps: 2 });

		expect(fakes.asked.find(([name]) => name === "plan")?.[4]).toBe(true);
		expect(types(parts)).toEqual(["tool-result", "tool-result", "tool-result", "tool-result", "tool-output-denied", "finish-step", "start-step"]);
		const outputs = JSON.stringify(parts);
		expect(outputs).toContain('Tool \\"write_artifact\\" does not require approval');
		expect(outputs).toContain('Tool \\"send_email\\" is no longer available, so the call did not run.');
		expect(outputs).toContain("The approval is not valid, so the call did not run.");
		// Refused calls send no span.
		expect(fakes.spans).toHaveLength(1);
		// The results join the tool message that already held the call made beside them, without approvals.
		const sent = calledModels()[0]!.messages;
		const last = sent.at(-1);
		expect(last?.role).toBe("tool");
		const content = last?.role === "tool" ? last.content : [];
		expect(content.map((part) => (part.type === "tool-result" ? [part.toolCallId, part.output.type] : [part.type]))).toEqual([
			["other", "text"],
			["a1", "text"],
			["a2", "text"],
			["a3", "text"],
			["a5", "text"],
			["a4", "execution-denied"],
		]);
		expect(
			sent.some((message) => message.role === "assistant" && typeof message.content !== "string" && message.content.some((part) => part.type === "tool-approval-request")),
		).toBe(false);
	});

	it("adds a new tool message when the approvals left none, and never asks again for an approved call", async () => {
		const { parts, writable } = sink();
		const messages = await approvalMessages([{ id: "a1", toolName: "web_fetch", approved: true }]);
		fakes.plans.push([{ call: toolCall("a1", "web_fetch", { id: "a1" }), ask: true }]);
		fakes.responses.push(response([]));
		await runReply({ call, messages, tools: { ...setup, turn }, writable, maxSteps: 1 });
		expect(parts[0]).toMatchObject({ type: "tool-error", error: "The call waits for the person." });
		const sent = calledModels()[0]!.messages;
		expect(sent.map((message) => message.role)).toEqual(["user", "assistant", "tool"]);
	});

	it("finds a connector call's approval, and that it ran, in a run saved before tools had plan rules", async () => {
		const { writable } = sink();
		const older: ToolSetup = { specs: setup.specs, tokens: setup.tokens, approvable: ["connector_call"] };
		const messages = await approvalMessages([{ id: "k1", toolName: "connector_call", approved: true }]);
		const [approved, next] = [toolCall("k1", "connector_call", { id: "k1" }), toolCall("s1", "web_search", { query: "PRIVATE" })];
		fakes.plans.push(
			[{ call: approved, ask: false, step: { tool: "connector_call", connectionId: "c", toolName: "x", input: {}, approved: true } }],
			[{ call: next, ask: false, outcome: { output: { results: [{ url: "https://a.example", text: "PRIVATE" }] }, failed: false } }],
			[{ call: next, ask: false, outcome: { output: "x", failed: false } }],
		);
		fakes.responses.push(response([next]), response([toolCall("s2", "web_search")]), response([]));
		await runReply({ call, messages, tools: { ...older, turn }, writable, maxSteps: 3 });

		const [first, second, third] = fakes.asked.filter(([name]) => name === "plan").map(([, , , context]) => context as ModelMessage[]);
		expect(approvedIn(first!, "k1", { id: "k1" })).toBe(true);
		// Its result is known, without what it says.
		expect(JSON.stringify(second)).not.toContain("connector result");
		const results = second!.flatMap((message) => (message.role === "tool" ? message.content : []));
		expect(results).toContainEqual({ type: "tool-result", toolCallId: "k1", toolName: "connector_call", output: { type: "text", value: "" } });
		// The same call again, with the approval still in the history: it ran, so it is not approved once more.
		expect(approvedIn([...first!, ...second!.filter((message) => message.role === "tool")], "k1", { id: "k1" })).toBe(false);
		expect(JSON.stringify(third)).toContain("https://a.example");
		expect(JSON.stringify(third)).not.toContain("PRIVATE");
	});

	it("carries out nothing when the last message answered no approval", async () => {
		const { parts, writable } = sink();
		fakes.responses.push(response([]));
		const messages: ModelMessage[] = [
			{ role: "user", content: "Hi" },
			{ role: "assistant", content: [toolCall("x", "web_fetch")] },
			{ role: "tool", content: [{ type: "tool-approval-response", approvalId: "unknown", approved: true }] },
		];
		await runReply({ call, messages, tools: { ...setup, turn }, writable, maxSteps: 1 });
		expect(parts).toEqual([]);
	});
});

describe("planContextMessages", () => {
	it("strips bulky history while keeping search URLs, current-turn searches, and connector approvals", () => {
		const huge = "x".repeat(50_000);
		const messages: ModelMessage[] = [
			{ role: "user", content: huge },
			{ role: "assistant", content: [toolCall("old-search", "web_search", { query: "old" }), { type: "text", text: huge }] },
			{
				role: "tool",
				content: [
					{
						type: "tool-result",
						toolCallId: "old-search",
						toolName: "web_search",
						output: { type: "json", value: { results: [{ url: "https://example.com/a", title: "A", text: huge }] } },
					},
					{
						type: "tool-result",
						toolCallId: "old-py",
						toolName: "run_python",
						output: { type: "text", value: huge },
					},
				],
			},
			{ role: "user", content: "now" },
			{
				role: "assistant",
				content: [
					toolCall("cur-search", "web_search", { query: "now" }),
					toolCall("conn-1", "connector_call", { tool: "shop__note", input: { id: 1 } }),
					{ type: "tool-approval-request", approvalId: "ap-1", toolCallId: "conn-1" },
				],
			},
			{ role: "tool", content: [{ type: "tool-approval-response", approvalId: "ap-1", approved: true }] },
		];
		const stripped = planContextMessages(messages, {
			web_search: { calls: "turn", keepCallInput: false, keepResultPaths: ["results[].url"] },
			connector_call: { calls: "all", keepCallInput: true, keepResultMarker: true },
		});
		const serialized = JSON.stringify(stripped);
		expect(serialized.length).toBeLessThan(1_000);
		expect(serialized).toContain("https://example.com/a");
		expect(serialized).toContain("cur-search");
		expect(serialized).not.toContain("old-py");
		// The earlier turn's assistant tool-call is dropped; only its tool-result URL stays.
		expect(stripped.some((m) => m.role === "assistant" && Array.isArray(m.content) && m.content.some((p) => p.type === "tool-call" && p.toolCallId === "old-search"))).toBe(false);
		expect(serialized).toContain("shop__note");
		expect(serialized).toContain("ap-1");
	});

	const history = (toolName: string, output: ToolResultPart["output"]): ModelMessage[] => [
		{ role: "user", content: "before" },
		{ role: "assistant", content: [toolCall("old", toolName, { secret: 1 })] },
		{ role: "tool", content: [{ type: "tool-result", toolCallId: "old", toolName, output }] },
		{ role: "user", content: "now" },
		{ role: "assistant", content: [toolCall("new", toolName, { secret: 2 })] },
	];
	const kept = (messages: ModelMessage[]) =>
		messages.flatMap((message) =>
			typeof message.content === "string"
				? []
				: message.content.map((part) => (part.type === "tool-call" ? [part.toolCallId, part.input] : part.type === "tool-result" ? part.output : part.type)),
		);

	it("keeps a Tool's calls by its rule: none, this turn's or all, with their input or without", () => {
		const messages = history("reads", { type: "text", value: "long" });
		expect(kept(planContextMessages(messages, { reads: { calls: "none", keepCallInput: true } }))).toEqual([]);
		expect(kept(planContextMessages(messages, { reads: { calls: "turn", keepCallInput: false } }))).toEqual([["new", {}]]);
		expect(kept(planContextMessages(messages, { reads: { calls: "all", keepCallInput: true, keepResultMarker: true } }))).toEqual([
			["old", { secret: 1 }],
			{ type: "text", value: "" },
			["new", { secret: 2 }],
		]);
	});

	it("keeps only the named parts of a result, and leaves out a result that has none of them", () => {
		const rule = { calls: "none", keepCallInput: false, keepResultPaths: ["results[].url", "meta.page"] } as const;
		const value = { query: "PRIVATE", results: [{ url: "https://a.example", text: "PRIVATE" }, { text: "PRIVATE" }, null], meta: { page: 2, by: "PRIVATE" } };
		expect(kept(planContextMessages(history("finds", { type: "json", value }), { finds: rule }))).toEqual([
			{ type: "json", value: { results: [{ url: "https://a.example" }], meta: { page: 2 } } },
		]);
		for (const none of [{ results: [] }, { results: "https://a.example" }, null, ["x"]])
			expect(kept(planContextMessages(history("finds", { type: "json", value: none }), { finds: rule }))).toEqual([]);
	});

	it("keeps nothing of a Tool with no rule, whatever the model named it", () => {
		for (const name of ["other", "constructor", "__proto__"]) expect(kept(planContextMessages(history(name, { type: "json", value: { a: 1 } }), {}))).toEqual([]);
		expect(planContextMessages(history("other", { type: "text", value: "x" }))).toEqual([{ role: "user", content: "" }]);
	});
});
