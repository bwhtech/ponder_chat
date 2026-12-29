/**
 * A reply's tools and system prompt (reply-tools.ts): which tools each kind of reply gets,
 * what their `execute` hands the loop, what the workflow keeps of them, and the prompt's
 * parts by mode. No database, no network.
 */
import type { ModelMessage } from "ai";
import { describe, expect, it } from "vitest";
import { EMPTY_CATALOG, type CatalogData } from "../mcp/catalog.ts";
import { SEARCH_LIMIT_REACHED } from "../search/schema.ts";
import type { ChatTurn } from "./chat.ts";
import { planToolCalls, replyTools, systemPrompt, toolSetup, type ToolsTurn } from "./reply-tools.ts";

const turn = (overrides: Partial<ToolsTurn> = {}): ToolsTurn => ({
	threadId: "t1",
	owner: "o1",
	python: false,
	web: "off",
	catalog: EMPTY_CATALOG,
	skills: [],
	trustedPages: [],
	sources: false,
	sourcesOnly: false,
	...overrides,
});

const chatTurn = (overrides: Partial<ChatTurn> = {}): ChatTurn => ({
	threadId: "t1",
	owner: "o1",
	model: { id: "anthropic/claude-sonnet", name: "Claude Sonnet" },
	python: false,
	today: "2026-12-06",
	maxSteps: 10,
	continued: null,
	web: "search",
	...overrides,
});

describe("replyTools", () => {
	it("gives deep research no tools", () => {
		expect(replyTools(turn({ web: "research" }))).toEqual({});
	});

	it("leaves out the web tools when the web is off, and Python when it is off", () => {
		const names = Object.keys(replyTools(turn()));
		expect(names).not.toContain("web_search");
		expect(names).not.toContain("web_fetch");
		expect(names).not.toContain("run_python");
		expect(names).not.toContain("offer_web_search");
		expect(names).not.toContain("ask_sources");
	});

	it("hands the loop a step for web_search, web_fetch, run_python and the source tools", async () => {
		const full = turn({ web: "search", python: true, workspaceId: "w1", sources: true, sourcesOnly: true });
		expect(Object.keys(replyTools(full))).toEqual(
			expect.arrayContaining(["web_search", "web_fetch", "run_python", "offer_web_search", "ask_sources", "search_sources", "read_pages", "list_sources"]),
		);
		const calls = [
			{ name: "web_search", input: { query: "weather" } },
			{ name: "web_fetch", input: { url: "https://a.example" } },
			{ name: "run_python", input: { code: "1+1" } },
			{ name: "offer_web_search", input: { missing: "city permits" } },
			{ name: "ask_sources", input: { question: "What is the leave policy?" } },
		].map(({ name, input }, index) => ({ type: "tool-call" as const, toolCallId: `c${index}`, toolName: name, input }));
		const planned = await planToolCalls(full, calls, [], true);
		expect(planned.map((plan) => ("step" in plan ? plan.step : "outcome" in plan ? plan.outcome.output : "ask"))).toEqual([
			{ tool: "web_search", input: { query: "weather" } },
			{ tool: "web_fetch", input: { url: "https://a.example" } },
			{ tool: "run_python", input: { code: "1+1", inputs: [] } },
			{ offered: true },
			{ tool: "sources", name: "ask_sources", input: { question: "What is the leave policy?" }, scope: { owner: "o1", workspaceId: "w1", threadId: "t1" } },
		]);
	});

	it("gives no source tools without a ready document", () => {
		expect(Object.keys(replyTools(turn({ workspaceId: "w1", sources: false })))).not.toContain("ask_sources");
	});
});

describe("toolSetup and planToolCalls", () => {
	it("keeps the specs, their size, and which tools may ask first", async () => {
		const setup = await toolSetup(turn({ web: "search", python: true }));
		const names = setup.specs.map((spec) => spec.name);
		expect(names).toEqual(expect.arrayContaining(["web_search", "web_fetch", "run_python"]));
		expect(setup.tokens).toBeGreaterThan(0);
		expect(setup.approvable).toContain("web_fetch");
		expect(setup.approvable).not.toContain("web_search");
	});

	it("plans each call: a step, an outcome, or a question for the person", async () => {
		const planned = await planToolCalls(
			turn({ web: "search" }),
			[
				{ type: "tool-call", toolCallId: "c1", toolName: "web_search", input: { query: "weather" } },
				{ type: "tool-call", toolCallId: "c2", toolName: "web_fetch", input: { url: "https://unknown.example/" } },
			],
			[],
			false,
		);
		expect(planned[0]).toMatchObject({ ask: false, step: { tool: "web_search" } });
		expect(planned[1]).toMatchObject({ ask: true });
	});

	it("waits for the person's answers to valid questions, and tells the model what is wrong with others", async () => {
		const ask = (toolCallId: string, questions: unknown[]) => ({ type: "tool-call" as const, toolCallId, toolName: "ask_user", input: { questions } });
		const planned = await planToolCalls(turn(), [ask("c1", [{ id: "days", question: "How many days?", kind: "number" }]), ask("c2", [{ id: "city", question: "Which city?", kind: "single" }])], [], false);
		expect(planned[0]).toMatchObject({ ask: true, answers: true });
		expect(planned[1]).toMatchObject({ ask: false, outcome: { failed: true } });
		expect(JSON.stringify(planned[1])).toContain("needs options");
	});

	it("gives a Schedule's run no way to ask: nobody is there", async () => {
		const names = async (overrides: Partial<ToolsTurn>) => (await toolSetup(turn(overrides))).specs.map((spec) => spec.name);
		expect(await names({})).toContain("ask_user");
		expect(await names({ unattended: true })).not.toContain("ask_user");
		expect(await names({ email: true })).toContain("send_email");
		expect(await names({ email: false })).not.toContain("send_email");
		expect(await names({ email: true, unattended: true })).not.toContain("send_email");
		const prompt = (functionId?: string, email = false) =>
			systemPrompt(chatTurn({ functionId }), { guidance: "", workspace: null, sourcesOnly: false, skills: [], catalog: EMPTY_CATALOG, email });
		expect(prompt()).toContain("ask_user");
		expect(prompt("scheduled-chat")).not.toContain("ask_user");
		expect(prompt(undefined, true)).toContain("send_email");
		expect(prompt(undefined, false)).not.toContain("send_email");
		expect(prompt("scheduled-chat", true)).not.toContain("send_email");
	});

	it("names the time zone, and leaves it out of a run started without one", () => {
		const prompt = (timezone?: string) => systemPrompt(chatTurn({ timezone }), { guidance: "", workspace: null, sourcesOnly: false, skills: [], catalog: EMPTY_CATALOG });
		expect(prompt("Asia/Kolkata")).toContain("The person's time zone is Asia/Kolkata, a hint at where they are.");
		expect(prompt()).not.toContain("time zone is");
	});

	it("runs no search past the most a reply may make", async () => {
		const calls = Array.from({ length: 6 }, (_, index) => ({ type: "tool-call" as const, toolCallId: `c${index}`, toolName: "web_search", input: { query: "weather" } }));
		const messages: ModelMessage[] = [
			{ role: "user", content: "Weather?" },
			{ role: "assistant", content: calls },
		];
		const planned = await planToolCalls(turn({ web: "search" }), calls, messages, false);
		expect(planned[4]).toMatchObject({ step: { tool: "web_search" } });
		expect(planned[5]).toMatchObject({ outcome: { output: { results: [], error: SEARCH_LIMIT_REACHED } } });
	});
});

describe("systemPrompt", () => {
	const catalog: CatalogData = { ...EMPTY_CATALOG, connectors: [{ slug: "gh", name: "GitHub", tools: 3 }] as CatalogData["connectors"] };
	const workspace = { name: "Handbook", instructions: "Be formal.", sources: [{ name: "Handbook.pdf", pages: 12 }], excerpts: "" };

	it("writes the research prompt, with and without a workspace", () => {
		const plain = systemPrompt(chatTurn({ web: "research" }), { guidance: "Guide.", workspace: null, sourcesOnly: false, skills: [], catalog: EMPTY_CATALOG });
		expect(plain).toContain("You are Ponder's deep research. Today is 2026-12-06.");
		expect(plain).not.toContain("This chat is in a workspace.");
		expect(plain.endsWith("Guide.")).toBe(true);
		const inWorkspace = systemPrompt(chatTurn({ web: "research", workspaceId: "w1" }), { guidance: "", workspace, sourcesOnly: false, skills: [], catalog: EMPTY_CATALOG });
		expect(inWorkspace).toContain("Cite a fact from them by the document's name and the page");
		expect(inWorkspace).toContain("Handbook");
	});

	it("writes the tools prompt by web mode, Python, the workspace and connectors", () => {
		const search = systemPrompt(chatTurn({ python: true }), { guidance: "", workspace: null, sourcesOnly: false, skills: [], catalog });
		expect(search).toContain("You run on Claude Sonnet.");
		expect(search).toContain("You can search the web with web_search");
		expect(search).toContain("You can run Python with run_python.");
		const off = systemPrompt(chatTurn({ web: "off", model: { id: "openrouter/auto", name: "Auto" } }), {
			guidance: "G",
			workspace,
			sourcesOnly: true,
			skills: [],
			catalog: EMPTY_CATALOG,
		});
		expect(off).toContain("OpenRouter's Auto Router");
		expect(off).toContain("Web search is off in this chat");
		expect(off).not.toContain("You can run Python with run_python.");
		expect(off).toContain("Handbook");
		const tools = systemPrompt(chatTurn(), { guidance: "", workspace, sourcesOnly: false, skills: [], catalog: EMPTY_CATALOG });
		expect(tools).toContain("Handbook");
	});

	it("uses the configured white-label brand name in regular and research prompts", () => {
		const chat = systemPrompt(chatTurn(), { guidance: "", workspace: null, sourcesOnly: false, skills: [], catalog: EMPTY_CATALOG, brandName: "BWH AI" });
		expect(chat).toContain("You are BWH AI, a helpful assistant.");
		const research = systemPrompt(chatTurn({ web: "research" }), { guidance: "", workspace: null, sourcesOnly: false, skills: [], catalog: EMPTY_CATALOG, brandName: "BWH AI" });
		expect(research).toContain("You are BWH AI's deep research.");
	});
});
