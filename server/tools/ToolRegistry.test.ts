/**
 * The built-in Tool registry through its service: what a reply gets, what a call becomes,
 * and what stops a step at the last moment. The Tools here are small ones of the test's
 * own, on an empty registry with policies in memory.
 */
import { assert, describe, it } from "@effect/vitest";
import type { ModelMessage, UIMessage } from "ai";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Tracer from "effect/Tracer";
import * as TestClock from "effect/testing/TestClock";
import { z } from "zod";
import * as RateLimits from "../limits/RateLimits.ts";
import * as Accounts from "../people/Accounts.ts";
import { cleanAttributes, cleanName } from "../tracing/privacy.ts";
import type { ToolsTurn } from "../workflow/reply-tools.ts";
import * as ToolPolicy from "./ToolPolicy.ts";
import * as ToolRegistry from "./ToolRegistry.ts";
import type { BuiltinStepCall, ServerTool, ToolPack } from "./ToolRegistry.ts";

const turn: ToolsTurn = {
	threadId: "t1",
	owner: "ana",
	python: false,
	web: "off",
	catalog: { connectors: [], tools: [] } as unknown as ToolsTurn["catalog"],
	skills: [],
	trustedPages: [],
	sources: false,
	sourcesOnly: false,
};
const ctx = { owner: "ana", threadId: "t1", toolCallId: "call-1" };
const BRAND = "Acme Chat";

const textInput = z.object({ text: z.string().trim().min(1) });
type TextInput = z.infer<typeof textInput>;

/** A Tool that echoes its text in a step, with any part changed. */
function toolOf(name: string, changes: Partial<ServerTool<TextInput>> = {}): ServerTool<TextInput> {
	return {
		name,
		admin: { label: `The ${name} Tool`, summary: "For the test.", category: "communication", defaultEnabled: true },
		description: `Does ${name}.`,
		inputSchema: textInput,
		mode: "step",
		approval: "none",
		execute: ({ input }) => Effect.succeed({ echo: input.text }),
		...changes,
	};
}

/** `roles`: the people whose role is not "user", read each time, as the database's is. */
const world = (seed: readonly ToolPolicy.PolicySeed[] = [], roles: Record<string, Accounts.Role> = {}) => {
	const accounts = Layer.mock(Accounts.Accounts)({
		onboarding: { seen: () => Effect.die("unused"), dismiss: () => Effect.die("unused") },
		roleOf: (id) => Effect.sync(() => roles[id] ?? "user"),
	});
	return ToolRegistry.memory().pipe(Layer.provideMerge(Layer.mergeAll(ToolPolicy.memory(seed), RateLimits.layer, accounts)));
};

const register = (...entries: (ServerTool | ToolPack)[]) => ToolRegistry.ToolRegistry.use((registry) => Effect.forEach(entries, (entry) => registry.register(entry)));
const setup = (changes: Partial<ToolsTurn> = {}) => ToolRegistry.ToolRegistry.use((registry) => registry.setupForTurn({ ...turn, ...changes }, BRAND));
const names = Effect.map(setup(), ({ specs }) => specs.map(({ name }) => name));
const turnOff = (toolName: string) => ToolPolicy.ToolPolicy.use((policy) => policy.set({ toolName, scopeType: "org", scopeId: "", enabled: false, updatedBy: "admin-1" }));

const callOf = (toolName: string, input: unknown = { text: "hi" }) => ({ type: "tool-call" as const, toolCallId: `call-${toolName}`, toolName, input });
const plan = (
	toolName: string,
	{ input = { text: "hi" }, approved = false, messages = [], invalid }: { input?: unknown; approved?: boolean; messages?: ModelMessage[]; invalid?: string } = {},
) =>
	ToolRegistry.ToolRegistry.use((registry) => registry.planCalls(turn, [{ ...callOf(toolName, input), ...(invalid && { invalid }) }], messages, approved)).pipe(
		Effect.map(([planned]) => planned!),
	);
const execute = (name: string, changes: Partial<BuiltinStepCall> = {}, who: Partial<ToolRegistry.ToolStepContext> = {}) =>
	ToolRegistry.ToolRegistry.use((registry) => registry.executeStep({ tool: "builtin", name, input: { text: "hi" }, once: false, approved: false, ...changes }, { ...ctx, ...who }));

describe("ToolRegistry: registering", () => {
	it.effect("adds and takes out Tools, and each reply sees the change", () =>
		Effect.gen(function* () {
			const [removeFirst] = yield* register(toolOf("first_tool"));
			assert.deepStrictEqual(yield* names, ["first_tool"]);
			yield* register(toolOf("second_tool"));
			assert.deepStrictEqual(yield* names, ["first_tool", "second_tool"]);
			yield* removeFirst!;
			assert.deepStrictEqual(yield* names, ["second_tool"]);
			yield* ToolRegistry.ToolRegistry.use((registry) => registry.unregister("second_tool"));
			assert.deepStrictEqual(yield* names, []);
		}).pipe(Effect.provide(world())),
	);

	it.effect("gives the new Tool after one of the same name was replaced", () =>
		Effect.gen(function* () {
			const [remove] = yield* register(toolOf("swapped_tool"));
			yield* setup();
			yield* remove!;
			yield* register(toolOf("swapped_tool", { description: "The new one." }));
			// The first registration's handle must not take out the second.
			yield* remove!;
			assert.deepStrictEqual(
				(yield* setup()).specs.map(({ description }) => description),
				["The new one."],
			);
		}).pipe(Effect.provide(world())),
	);

	it.effect("takes out a whole pack by its id, or one of its Tools", () =>
		Effect.gen(function* () {
			const registry = yield* ToolRegistry.ToolRegistry;
			yield* registry.register({ id: "pair", order: 1, tools: [toolOf("pair_a"), toolOf("pair_b")] });
			yield* registry.unregister("pair_a");
			assert.deepStrictEqual(yield* names, ["pair_b"]);
			assert.isTrue(Option.isNone(yield* registry.get("pair_a")));
			yield* registry.unregister("pair");
			assert.deepStrictEqual(yield* registry.list, []);
		}).pipe(Effect.provide(world())),
	);

	it.effect("refuses names that are not valid or are taken, and then adds nothing", () =>
		Effect.gen(function* () {
			const registry = yield* ToolRegistry.ToolRegistry;
			yield* register(toolOf("taken_tool"), { id: "taken_pack", order: 0, tools: [toolOf("in_pack")] });
			const refused: (ServerTool | ToolPack)[] = [
				toolOf("Upper"),
				toolOf("x"),
				toolOf("slack__post"),
				toolOf("9lives"),
				toolOf("taken_tool"),
				toolOf("in_pack"),
				toolOf("taken_pack"),
				{ id: "taken_pack", order: 0, tools: [toolOf("fresh_tool")] },
				{ id: "new_pack", order: 0, tools: [toolOf("fresh_tool"), toolOf("taken_tool")] },
				{ id: "new_pack", order: 0, tools: [toolOf("twice_tool"), toolOf("twice_tool")] },
				{ id: "new_pack", order: 0, tools: [] },
			];
			for (const entry of refused) assert.instanceOf(yield* Effect.flip(registry.register(entry)), ToolRegistry.InvalidTool);
			assert.deepStrictEqual(yield* names, ["in_pack", "taken_tool"]);
		}).pipe(Effect.provide(world())),
	);

	it.effect("refuses a Tool that can't work: nothing to run, or defaults its own schema refuses", () =>
		Effect.gen(function* () {
			const registry = yield* ToolRegistry.ToolRegistry;
			const admin = { ...toolOf("any_tool").admin, configSchema: z.object({ limit: z.number() }) };
			for (const entry of [
				toolOf("no_execute", { execute: undefined }),
				toolOf("asks_and_runs", { mode: "user-answer" }),
				toolOf("stale_schema", { dynamicSchema: true }),
				{ ...toolOf("bad_defaults"), admin },
			])
				assert.instanceOf(yield* Effect.flip(registry.register(entry)), ToolRegistry.InvalidTool);
			// The server does not start with such a Tool: its log must say which one, and why.
			const refused = yield* Effect.flip(registry.register(toolOf("no_execute", { execute: undefined })));
			assert.include(refused.message, "no_execute");
			assert.include(refused.message, "it has no execute");
		}).pipe(Effect.provide(world())),
	);
});

describe("ToolRegistry: a reply's Tools", () => {
	it.effect("orders Tools and guidance by order, then name, whatever order they registered in", () =>
		Effect.gen(function* () {
			const guided = (name: string, order?: number) => toolOf(name, { order, guidance: () => `About ${name}.` });
			yield* register(
				guided("zebra"),
				guided("late_tool", 20),
				{ id: "middle", order: 10, tools: [guided("mid_b"), guided("mid_a")], guidance: () => "About the pack." },
				guided("apple"),
			);
			const { specs, guidance } = yield* setup();
			assert.deepStrictEqual(
				specs.map(({ name }) => name),
				["apple", "zebra", "mid_a", "mid_b", "late_tool"],
			);
			assert.deepStrictEqual(guidance, ["About apple.", "About zebra.", "About the pack.", "About mid_a.", "About mid_b.", "About late_tool."]);
		}).pipe(Effect.provide(world())),
	);

	it.effect("leaves out a Tool that an admin turned off, with its guidance and rules", () =>
		Effect.gen(function* () {
			const planContext = { calls: "all", keepCallInput: false } as const;
			yield* register({
				id: "pair",
				order: 0,
				tools: [toolOf("pair_a", { approval: "always", planContext, guidance: () => "About A." }), toolOf("pair_b")],
				guidance: ({ tools, brandName }: ToolRegistry.PackPromptContext) => `${brandName} has ${tools.join(" and ")}.`,
			});
			const before = yield* setup();
			assert.deepStrictEqual(before.guidance, [`${BRAND} has pair_a and pair_b.`, "About A."]);
			assert.deepStrictEqual(before.approvable, ["pair_a"]);
			assert.deepStrictEqual(before.planContext, { pair_a: planContext });
			yield* turnOff("pair_a");
			const after = yield* setup();
			assert.deepStrictEqual(
				after.specs.map(({ name }) => name),
				["pair_b"],
			);
			assert.deepStrictEqual(after.guidance, [`${BRAND} has pair_b.`]);
			assert.deepStrictEqual(after.approvable, []);
			assert.deepStrictEqual(after.planContext, {});
			assert.isBelow(after.tokens, before.tokens);
			yield* turnOff("pair_b");
			assert.deepStrictEqual((yield* setup()).guidance, []);
		}).pipe(Effect.provide(world())),
	);

	it.effect("gives a Tool only to the turns it is for, and none to deep research", () =>
		Effect.gen(function* () {
			yield* register(toolOf("attended_tool", { enabledForTurn: ({ unattended }) => !unattended }));
			assert.lengthOf((yield* setup()).specs, 1);
			assert.lengthOf((yield* setup({ unattended: true })).specs, 0);
			assert.lengthOf((yield* setup({ web: "research" })).specs, 0);
		}).pipe(Effect.provide(world())),
	);

	it.effect("leaves out a Tool while one that it requires is off or can't run, and refuses its calls", () =>
		Effect.gen(function* () {
			let met = true;
			yield* register(
				toolOf("offers_search", { requires: ["searches"], mode: "inline" }),
				// Not for this turn, which must not matter to the Tool that offers it.
				toolOf("searches", { enabledForTurn: () => false, prerequisite: Effect.sync(() => (met ? { met } : { met, reason: "No key." })) }),
			);
			assert.deepStrictEqual(yield* names, ["offers_search"]);
			assert.deepNestedInclude(yield* plan("offers_search"), { "outcome.failed": false });
			met = false;
			assert.deepStrictEqual(yield* names, []);
			met = true;
			yield* turnOff("searches");
			assert.deepStrictEqual(yield* names, []);
			assert.deepNestedInclude(yield* plan("offers_search"), { "outcome.failed": true });
			assert.deepInclude(yield* execute("offers_search"), { ok: false, refused: true });
			yield* ToolRegistry.ToolRegistry.use((registry) => registry.unregister("searches"));
			assert.deepStrictEqual(yield* names, []);
			assert.deepInclude(yield* execute("offers_search"), { ok: false, refused: true });
		}).pipe(Effect.provide(world())),
	);

	it.effect("follows a prerequisite as it changes, and one that breaks counts as not met", () =>
		Effect.gen(function* () {
			let status: Effect.Effect<ToolRegistry.PrerequisiteStatus> = Effect.succeed({ met: false, reason: "No sender is set up." });
			yield* register(toolOf("needs_sender", { prerequisite: Effect.suspend(() => status) }), toolOf("needs_nothing"));
			assert.deepStrictEqual(yield* names, ["needs_nothing"]);
			status = Effect.succeed({ met: true });
			assert.deepStrictEqual(yield* names, ["needs_nothing", "needs_sender"]);
			status = Effect.die(new Error("the database is down"));
			assert.deepStrictEqual(yield* names, ["needs_nothing"]);
		}).pipe(Effect.provide(world())),
	);

	it.effect("writes each turn's own guidance, and makes a dynamic schema again when its key changes", () =>
		Effect.gen(function* () {
			let choices: [string, ...string[]] = ["one"];
			yield* register({
				...toolOf("picker"),
				get inputSchema() {
					return z.object({ text: z.enum(choices) });
				},
				dynamicSchema: true,
				cacheKey: ({ trustedPages }: ToolsTurn) => trustedPages.join(),
				guidance: ({ turn: { owner } }: ToolRegistry.ToolPromptContext) => `For ${owner}.`,
			});
			const first = yield* setup();
			choices = ["one", "two"];
			const second = yield* setup({ owner: "ben", trustedPages: ["changed"] });
			assert.deepStrictEqual([first.guidance, second.guidance], [["For ana."], ["For ben."]]);
			assert.notInclude(JSON.stringify(first.specs), "two");
			assert.include(JSON.stringify(second.specs), "two");
		}).pipe(Effect.provide(world())),
	);

	it.effect("logs saved settings that are not valid once, and again after they are saved again", () => {
		const lines: string[] = [];
		const logger = Logger.layer([Logger.make(({ message }) => void lines.push(String(message)))]);
		return Effect.gen(function* () {
			const admin = { ...toolOf("configured").admin, configSchema: z.object({ limit: z.number() }), defaultConfig: { limit: 1 } };
			yield* register({ ...toolOf("configured"), admin });
			const saveBroken = ToolPolicy.ToolPolicy.use((policy) =>
				policy.set({ toolName: "configured", scopeType: "org", scopeId: "", enabled: true, config: { limit: "seven" }, updatedBy: "admin-1" }),
			);
			yield* saveBroken;
			for (let i = 0; i < 3; i++) yield* setup();
			yield* execute("configured");
			assert.lengthOf(lines, 1);
			assert.include(lines[0], "configured");
			yield* TestClock.adjust("1 second");
			yield* saveBroken;
			yield* setup();
			assert.lengthOf(lines, 2);
		}).pipe(Effect.provide(Layer.merge(world(), logger)));
	});

	it.effect("turns off a Tool whose saved settings its schema now refuses", () =>
		Effect.gen(function* () {
			const configured: ServerTool<TextInput, unknown, { limit: number }> = {
				...toolOf("configured"),
				admin: { ...toolOf("configured").admin, configSchema: z.object({ limit: z.number() }), defaultConfig: { limit: 1 } },
				guidance: ({ config }) => `At most ${config.limit}.`,
				execute: ({ config }) => Effect.succeed(config.limit),
			};
			yield* register(configured);
			assert.deepStrictEqual((yield* setup()).guidance, ["At most 1."]);
			const save = (config: ToolPolicy.ToolConfig) =>
				ToolPolicy.ToolPolicy.use((policy) => policy.set({ toolName: "configured", scopeType: "org", scopeId: "", enabled: true, config, updatedBy: "admin-1" }));
			yield* save({ limit: 7 });
			assert.deepStrictEqual((yield* setup()).guidance, ["At most 7."]);
			assert.deepStrictEqual(yield* execute("configured"), { ok: true, output: 7 });
			yield* save({ limit: "seven" });
			assert.deepStrictEqual(yield* names, []);
			assert.deepInclude(yield* execute("configured"), { ok: false, refused: true });
		}).pipe(Effect.provide(world())),
	);
});

describe("ToolRegistry: the admin's catalog", () => {
	it.effect("lists every Tool, the ones that are off too, with its policy and prerequisite", () =>
		Effect.gen(function* () {
			const unmet = { met: false, reason: "No sender is set up." } as const;
			yield* register({ id: "pair", order: 5, tools: [toolOf("pair_a", { prerequisite: Effect.succeed(unmet) })] }, toolOf("off_tool"));
			const catalog = yield* ToolRegistry.ToolRegistry.use((registry) => registry.adminCatalog);
			assert.deepStrictEqual(
				catalog.map(({ name, packId, enabled, source, prerequisite }) => ({ name, packId, enabled, source, prerequisite })),
				[
					{ name: "off_tool", packId: null, enabled: false, source: "org", prerequisite: { met: true } },
					{ name: "pair_a", packId: "pair", enabled: true, source: "default", prerequisite: unmet },
				],
			);
			// A route sends it as it is.
			assert.deepStrictEqual(JSON.parse(JSON.stringify(catalog)), catalog);
		}).pipe(Effect.provide(world([{ toolName: "off_tool", enabled: false }]))),
	);
});

describe("ToolRegistry: planning calls", () => {
	it.effect("sends step Tools to a step, and says which must never run again", () =>
		Effect.gen(function* () {
			let ran = 0;
			const count = { execute: () => Effect.sync(() => ++ran) };
			yield* register(toolOf("reads_things", count), toolOf("sends_things", { mode: "step-once", ...count }));
			const step = (name: string, once: boolean) => ({ call: callOf(name), ask: false, step: { tool: "builtin", name, input: { text: "hi" }, once, approved: false } });
			assert.deepStrictEqual<unknown>(yield* plan("reads_things"), step("reads_things", false));
			assert.deepStrictEqual<unknown>(yield* plan("sends_things"), step("sends_things", true));
			assert.strictEqual(ran, 0);
		}).pipe(Effect.provide(world())),
	);

	it.effect("runs an inline Tool, and gives its failure or its error to the model", () =>
		Effect.gen(function* () {
			yield* register(
				toolOf("inline_ok", { mode: "inline" }),
				toolOf("inline_fails", { mode: "inline", execute: () => Effect.fail(new ToolRegistry.ToolExecutionFailed({ message: "No such file." })) }),
				toolOf("inline_breaks", { mode: "inline", execute: () => Effect.die(new Error("It broke.")) }),
			);
			const outcome = (name: string, output: unknown, failed: boolean) => ({ call: callOf(name), ask: false, outcome: { output, failed } });
			assert.deepStrictEqual<unknown>(yield* plan("inline_ok"), outcome("inline_ok", { echo: "hi" }, false));
			assert.deepStrictEqual<unknown>(yield* plan("inline_fails"), outcome("inline_fails", "No such file.", true));
			assert.deepStrictEqual<unknown>(yield* plan("inline_breaks"), outcome("inline_breaks", "It broke.", true));
		}).pipe(Effect.provide(world())),
	);

	it.effect("asks the person by the Tool's rule, and not again once they approved", () =>
		Effect.gen(function* () {
			yield* register(toolOf("always_asks", { approval: "always" }), toolOf("sometimes_asks", { approval: async ({ input }) => input.text === "secret" }));
			assert.isTrue((yield* plan("always_asks")).ask);
			assert.isTrue((yield* plan("sometimes_asks", { input: { text: "secret" } })).ask);
			assert.isFalse((yield* plan("sometimes_asks")).ask);
			assert.deepNestedInclude(yield* plan("always_asks", { approved: true }), { ask: false, "step.approved": true });
			// An input that can't run is never asked about.
			assert.deepNestedInclude(yield* plan("always_asks", { input: { text: "" } }), { ask: false, "outcome.failed": true });
		}).pipe(Effect.provide(world())),
	);

	it.effect("lets a Tool answer a call itself, before the person is asked", () =>
		Effect.gen(function* () {
			yield* register(toolOf("one_per_turn", { approval: "always", preflight: ({ messages }) => (messages.length ? { output: "Only one." } : undefined) }));
			assert.isTrue((yield* plan("one_per_turn")).ask);
			const planned = yield* plan("one_per_turn", { messages: [{ role: "user", content: "again" }] });
			assert.deepNestedInclude(planned, { ask: false, "outcome.output": "Only one.", "outcome.failed": false });
		}).pipe(Effect.provide(world())),
	);

	it.effect("leaves a question to the person", () =>
		Effect.gen(function* () {
			yield* register(toolOf("asks_person", { mode: "user-answer", execute: undefined }));
			assert.deepStrictEqual<unknown>(yield* plan("asks_person"), { call: callOf("asks_person"), ask: true, answers: true });
		}).pipe(Effect.provide(world())),
	);

	it.effect("refuses calls that can't run: invalid, unknown, or turned off since the reply began", () =>
		Effect.gen(function* () {
			let ran = false;
			yield* register(toolOf("off_later", { mode: "inline", execute: () => Effect.sync(() => (ran = true)) }));
			assert.deepNestedInclude(yield* plan("off_later", { invalid: "Not JSON." }), { "outcome.output": "Not JSON.", "outcome.invalid": true });
			assert.deepNestedInclude(yield* plan("never_there"), { "outcome.output": "There is no tool named never_there.", "outcome.failed": true });
			yield* turnOff("off_later");
			assert.deepNestedInclude(yield* plan("off_later", { approved: true }), { ask: false, "outcome.failed": true });
			assert.isFalse(ran);
		}).pipe(Effect.provide(world())),
	);

	it.effect("keeps the calls in the model's order", () =>
		Effect.gen(function* () {
			yield* register(toolOf("asks_first", { approval: "always" }), toolOf("runs_now", { mode: "inline" }));
			const order = ["runs_now", "asks_first", "runs_now"];
			const planned = yield* ToolRegistry.ToolRegistry.use((registry) =>
				registry.planCalls(
					turn,
					order.map((name) => callOf(name)),
					[],
					false,
				),
			);
			assert.deepStrictEqual(
				planned.map(({ call, ask }) => [call.toolName, ask]),
				[
					["runs_now", false],
					["asks_first", true],
					["runs_now", false],
				],
			);
		}).pipe(Effect.provide(world())),
	);
});

describe("ToolRegistry: running a step", () => {
	it.effect("runs the Tool with the reply's person and the checked input", () =>
		Effect.gen(function* () {
			yield* register(
				toolOf("who_and_what", { execute: ({ input, owner, threadId, workspaceId, approved }) => Effect.succeed([input.text, owner, threadId, workspaceId, approved]) }),
			);
			const result = yield* execute("who_and_what", { input: { text: "  hi " }, approved: true }, { workspaceId: "w1" });
			assert.deepStrictEqual(result, { ok: true, output: ["hi", "ana", "t1", "w1", true] });
		}).pipe(Effect.provide(world())),
	);

	it.effect("never runs an approved call that may not run any more", () =>
		Effect.gen(function* () {
			let ran = 0;
			let met = true;
			const sends = {
				mode: "step-once" as const,
				approval: "always" as const,
				execute: () => Effect.sync(() => ++ran),
			};
			yield* register(
				toolOf("turned_off", sends),
				toolOf("lost_sender", { ...sends, prerequisite: Effect.sync(() => (met ? { met } : { met, reason: "No sender is set up." })) }),
				toolOf("taken_out", sends),
			);
			const calls = ["turned_off", "lost_sender", "taken_out"];
			// Each was allowed when the reply planned it, after the person approved.
			for (const name of calls) assert.property(yield* plan(name, { approved: true }), "step");
			yield* turnOff("turned_off");
			met = false;
			yield* ToolRegistry.ToolRegistry.use((registry) => registry.unregister("taken_out"));
			for (const name of calls) assert.deepInclude(yield* execute(name, { once: true, approved: true }), { ok: false, refused: true });
			assert.include((yield* execute("lost_sender", { once: true, approved: true })).output, "No sender is set up.");
			assert.strictEqual(ran, 0);
		}).pipe(Effect.provide(world())),
	);

	it.effect("obeys the policy of the chat's Workspace", () =>
		Effect.gen(function* () {
			yield* register(toolOf("workspace_off"));
			assert.isTrue((yield* execute("workspace_off")).ok);
			assert.deepInclude(yield* execute("workspace_off", {}, { workspaceId: "w1" }), { ok: false, refused: true });
			assert.lengthOf((yield* setup({ workspaceId: "w1" })).specs, 0);
		}).pipe(Effect.provide(world([{ toolName: "workspace_off", scopeType: "workspace", scopeId: "w1", enabled: false }]))),
	);

	it.effect("obeys the policy of the person's role, as it is when each step runs", () => {
		const roles: Record<string, Accounts.Role> = { ana: "admin" };
		return Effect.gen(function* () {
			const registry = yield* ToolRegistry.ToolRegistry;
			let ran = 0;
			yield* register(toolOf("admins_only", { execute: () => Effect.sync(() => ++ran) }), toolOf("for_all"));
			const namesFor = (owner: string) => Effect.map(setup({ owner }), ({ specs }) => specs.map(({ name }) => name));
			const planFor = (owner: string) => Effect.map(registry.planCalls({ ...turn, owner }, [callOf("admins_only")], [], false), ([planned]) => planned!);
			// One after the other, twice: neither gets the setup that was made for the other.
			for (let i = 0; i < 2; i++) {
				assert.deepStrictEqual(yield* namesFor("ana"), ["admins_only", "for_all"]);
				assert.deepStrictEqual(yield* namesFor("ben"), ["for_all"]);
			}
			assert.property(yield* planFor("ana"), "step");
			assert.deepNestedInclude(yield* planFor("ben"), { ask: false, "outcome.failed": true });
			assert.deepStrictEqual(yield* execute("admins_only"), { ok: true, output: 1 });
			assert.deepInclude(yield* execute("admins_only", { approved: true }, { owner: "ben" }), { ok: false, refused: true });
			// Planned while an admin, run after the role was taken away.
			delete roles.ana;
			assert.deepInclude(yield* execute("admins_only"), { ok: false, refused: true });
			assert.strictEqual(ran, 1);
		}).pipe(Effect.provide(world([{ toolName: "admins_only", scopeType: "role", scopeId: "user", enabled: false }], roles)));
	});

	it.effect("refuses a call when the Tool's step mode changed after planning", () =>
		Effect.gen(function* () {
			let ran = 0;
			const registry = yield* ToolRegistry.ToolRegistry;
			yield* register(toolOf("mode_shift", { mode: "step", execute: () => Effect.sync(() => ++ran) }));
			yield* registry.unregister("mode_shift");
			yield* register(toolOf("mode_shift", { mode: "step-once", execute: () => Effect.sync(() => ++ran) }));
			assert.deepInclude(yield* execute("mode_shift", { once: false }), { ok: false, refused: true });
			assert.deepStrictEqual(yield* execute("mode_shift", { once: true }), { ok: true, output: 1 });
			yield* registry.unregister("mode_shift");
			yield* register(toolOf("mode_shift", { mode: "inline", execute: () => Effect.sync(() => ++ran) }));
			assert.deepInclude(yield* execute("mode_shift", { once: false }), { ok: false, refused: true });
			assert.strictEqual(ran, 1);
		}).pipe(Effect.provide(world())),
	);

	it.effect("refuses a call that needed approval and has none, and input that does not pass", () =>
		Effect.gen(function* () {
			let ran = false;
			yield* register(toolOf("needs_yes", { approval: "always", execute: () => Effect.sync(() => (ran = true)) }));
			assert.deepInclude(yield* execute("needs_yes"), { ok: false, refused: true });
			assert.deepInclude(yield* execute("needs_yes", { approved: true, input: { text: 1 } }), { ok: false, refused: true });
			assert.isFalse(ran);
		}).pipe(Effect.provide(world())),
	);

	it.effect("holds each person to the Tool's rate limit", () =>
		Effect.gen(function* () {
			let ran = 0;
			yield* register(toolOf("limited_tool", { rateLimit: "sendEmail", execute: () => Effect.sync(() => ++ran) }));
			// A call that can't run takes nothing of the limit.
			for (let i = 0; i < 10; i++) assert.deepInclude(yield* execute("limited_tool", { input: { text: 1 } }), { ok: false, refused: true });
			for (let i = 0; i < 10; i++) assert.isTrue((yield* execute("limited_tool")).ok);
			const refused = yield* execute("limited_tool");
			assert.deepInclude(refused, { ok: false, refused: true });
			assert.include(refused.output, "60 minutes");
			assert.strictEqual(ran, 10);
			assert.isTrue((yield* execute("limited_tool", {}, { owner: "ben" })).ok);
			yield* TestClock.adjust("1 hour");
			assert.isTrue((yield* execute("limited_tool")).ok);
		}).pipe(Effect.provide(world())),
	);

	it.effect("gives the Tool's own failure to the model, and lets an unexpected error fail the step", () =>
		Effect.gen(function* () {
			yield* register(
				toolOf("fails_plainly", { execute: () => Effect.fail(new ToolRegistry.ToolExecutionFailed({ message: "No such file." })) }),
				toolOf("breaks_down", { execute: () => Effect.die(new Error("Connection reset.")) }),
			);
			assert.deepStrictEqual(yield* execute("fails_plainly"), { ok: false, output: "No such file." });
			assert.strictEqual((yield* Effect.exit(execute("breaks_down")))._tag, "Failure");
		}).pipe(Effect.provide(world())),
	);

	it.effect("traces names and outcomes, never what a call was about", () =>
		Effect.gen(function* () {
			const spans: Tracer.Span[] = [];
			const recording = Tracer.make({
				span: (options) => {
					const span = Tracer.nativeTracer.span(options);
					spans.push(span);
					return span;
				},
			});
			const SECRET = "Salary of priya@example.com";
			yield* register(
				toolOf("private_ok"),
				toolOf("private_fails", { execute: ({ input }) => Effect.fail(new ToolRegistry.ToolExecutionFailed({ message: `Not sent: ${input.text}` })) }),
				toolOf("private_off"),
			);
			for (const name of ["private_ok", "private_fails", "private_off"]) yield* execute(name, { input: { text: SECRET } }).pipe(Effect.withTracer(recording));
			const steps = spans.filter((span) => span.name === "ToolRegistry.executeStep").map((span) => Object.fromEntries(span.attributes));
			const attributes = (name: string, outcome: string) => ({ "gen_ai.tool.name": name, "gen_ai.tool.call.id": "call-1", "ponder.outcome": outcome });
			assert.deepStrictEqual(steps, [attributes("private_ok", "ok"), attributes("private_fails", "failed"), attributes("private_off", "disabled")]);
			// The exporter keeps all of it: nothing here relies on being dropped.
			for (const step of steps) assert.deepStrictEqual<unknown>(cleanAttributes(step as Record<string, string>), step);
			assert.strictEqual(cleanName("ToolRegistry.executeStep"), "ToolRegistry.executeStep");
			assert.notInclude(JSON.stringify(spans.map((span) => [span.name, [...span.attributes]])), "Salary");
		}).pipe(Effect.provide(world([{ toolName: "private_off", enabled: false }]))),
	);
});

describe("ToolRegistry: compaction", () => {
	const message = (text: string): UIMessage => ({ id: text, role: "user", parts: [{ type: "text", text }] });
	const part = { input: { text: "hi" }, output: undefined, errorText: undefined };

	it.effect("asks the Tool, then its pack, how a summary reads its calls, also when the Tool is off", () =>
		Effect.gen(function* () {
			yield* register(
				{
					id: "pair",
					order: 1,
					tools: [toolOf("pair_a", { compaction: { transcript: (_, max) => `A in ${max}` } }), toolOf("pair_b")],
					compaction: { transcript: ({ toolName }) => `pack for ${toolName}` },
				},
				toolOf("plain_tool"),
			);
			yield* turnOff("pair_a");
			const { compactTranscript } = yield* ToolRegistry.ToolRegistry;
			assert.strictEqual(compactTranscript("pair_a", part, 280), "A in 280");
			assert.strictEqual(compactTranscript("pair_b", part, 280), "pack for pair_b");
			assert.isUndefined(compactTranscript("plain_tool", part, 280));
			assert.isUndefined(compactTranscript("legacy_tool", part, 280));
		}).pipe(Effect.provide(world())),
	);

	it.effect("keeps each Tool's and pack's block once, in order, and none that is empty", () =>
		Effect.gen(function* () {
			yield* register(
				toolOf("later_tool", { order: 9, compaction: { carryInSummary: (covered, kept) => `${covered.length} covered, ${kept.length} kept` } }),
				{ id: "pair", order: 1, tools: [toolOf("pair_a"), toolOf("pair_b")], compaction: { carryInSummary: () => "pack" } },
				toolOf("quiet_tool", { compaction: { carryInSummary: () => "" } }),
			);
			const { compactSummaryBlocks } = yield* ToolRegistry.ToolRegistry;
			assert.deepStrictEqual(compactSummaryBlocks([message("a"), message("b")], [message("c")]), ["pack", "2 covered, 1 kept"]);
		}).pipe(Effect.provide(world())),
	);
});
