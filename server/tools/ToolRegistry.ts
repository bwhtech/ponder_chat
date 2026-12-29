import { asSchema, type ModelMessage, type UIMessage } from "ai";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";
import type { z } from "zod";
import { estimateTokens } from "../compaction/tokens.ts";
import * as RateLimits from "../limits/RateLimits.ts";
import * as Accounts from "../people/Accounts.ts";
import * as Tracing from "../tracing/Tracing.ts";
import type { ModelToolCall, ToolSpec } from "../workflow/model-call.ts";
import type { ToolSetup, ToolsTurn } from "../workflow/reply-tools.ts";
import { errorText } from "../workflow/tool-outcomes.ts";
import { compactionHooks, type CompactionHooks } from "./compaction-hooks.ts";
import { isToolName, ToolPolicy, type PolicyEvalContext, type PolicyScopeType, type PolicySnapshot, type ResolvedPolicy, type ToolConfig } from "./ToolPolicy.ts";
import type { BuiltinPlannedCall, BuiltinStepCall, BuiltinStepOutcome, PlanContextRule, ToolStepContext } from "./workflow-types.ts";

export type { BuiltinPlannedCall, BuiltinStepCall, BuiltinStepOutcome, PlanContextRule, ToolStepContext } from "./workflow-types.ts";

/**
 * The built-in Tools of a reply (docs/adr/0003-builtin-tool-registry-and-workflow-seam.md).
 * A Tool registers here with everything about it: what the model reads, who approves it,
 * how it runs, and what a summary keeps of it. The reply's steps ask the registry, never
 * the Tool, so adding one changes no workflow code.
 *
 * A Tool runs only while its policy (ToolPolicy.ts) and its prerequisite allow it. Both
 * are checked when the reply gets its tools, when a call is planned, and again right
 * before a step runs: a person can approve a call long after an admin turned the Tool off.
 * The policy is that of the reply's person and Workspace. The person's role is read from
 * the database each time (people/Accounts.ts), never from what the reply was started with.
 */

/**
 * A function of a Tool, which takes the Tool's own input and config types. The registry
 * holds Tools of all types together, and gives each one only what its own schemas
 * checked, so a method's looser rule for its parameters is safe here.
 */
type Hook<Args extends unknown[], Result> = { method(...args: Args): Result }["method"];

/**
 * How a Tool's calls run:
 * - inline: in the planning step. For work with no effect outside it: it may run twice.
 * - step: in a durable step of its own, which runs again after an error or a restart.
 * - step-once: in a step that never runs again, such as sending an email.
 * - user-answer: it does not run. The person's answer is its result.
 */
export type ToolExecutionMode = "inline" | "step" | "step-once" | "user-answer";

export type ToolApprovalRule<TInput = unknown, TConfig = ToolConfig> =
	"none" | "always" | Hook<[ctx: { readonly input: TInput; readonly turn: ToolsTurn; readonly messages: ModelMessage[]; readonly config: TConfig }], boolean | Promise<boolean>>;

/** Whether what a Tool needs is set up, such as an email sender. Admins and the model read the reason. */
export type PrerequisiteStatus = { readonly met: true } | { readonly met: false; readonly reason: string };

/** A setting of a Tool as Admin → Tools draws it. */
export type AdminConfigField = {
	readonly key: string;
	readonly label: string;
	readonly description?: string;
	readonly kind: "boolean" | "number" | "select" | "string";
	readonly options?: readonly { readonly value: string; readonly label: string }[];
};

export type ToolPromptContext<TConfig = ToolConfig> = { readonly turn: ToolsTurn; readonly brandName: string; readonly config: TConfig };

/**
 * `tools` are the names of the pack's Tools that this reply has. `available` are also those
 * that may run but are not for this turn, such as web_search while the person has the web off.
 */
export type PackPromptContext = { readonly turn: ToolsTurn; readonly brandName: string; readonly tools: readonly string[]; readonly available: readonly string[] };

export type PreflightContext<TInput = unknown, TConfig = ToolConfig> = {
	readonly input: TInput;
	readonly turn: ToolsTurn;
	readonly messages: ModelMessage[];
	readonly toolCallId: string;
	readonly config: TConfig;
};

export type ToolExecutionContext<TInput = unknown, TConfig = ToolConfig> = ToolStepContext & {
	readonly input: TInput;
	readonly config: TConfig;
	readonly approved: boolean;
};

/**
 * A failure that the model reads, such as a file that was not found. The call is over: its
 * step does not run again. For a failure worth another try, let the effect die instead.
 */
export class ToolExecutionFailed extends Schema.TaggedError<ToolExecutionFailed>()("ToolExecutionFailed", {
	message: Schema.String,
	cause: Schema.optional(Schema.Defect()),
}) {}

export type ToolCallPayload = { readonly input: unknown; readonly output: unknown; readonly errorText: unknown; readonly state?: unknown };

/** What a summary of the chat keeps of a Tool's calls. Called for old calls too, whether or not the Tool is on now. */
export type ToolCompaction = {
	/** The call as the summarizer reads it. Undefined for the usual text. `toolName` tells a pack's Tools apart. */
	readonly transcript?: (part: ToolCallPayload & { readonly toolName: string }, maxChars: number) => string | undefined;
	/** Text to keep word for word beside the summary. */
	readonly carryInSummary?: (covered: readonly UIMessage[], kept: readonly UIMessage[]) => string | undefined;
};

export type ToolCategory = "web" | "documents" | "automation" | "communication" | "compute" | "workspace" | "interaction";

export type ServerTool<TInput = unknown, TOutput = unknown, TConfig extends ToolConfig = ToolConfig> = {
	/** See isToolName. */
	readonly name: string;
	/** Tools go to the model by order, then name, so providers can cache them. A pack's Tool without one takes the pack's. */
	readonly order?: number;
	readonly admin: {
		readonly label: string;
		readonly summary: string;
		readonly category: ToolCategory;
		readonly defaultEnabled: boolean;
		readonly configSchema?: z.ZodType<TConfig>;
		readonly defaultConfig?: TConfig;
		readonly fields?: readonly AdminConfigField[];
		readonly settingsLink?: { readonly tab: string; readonly label: string };
	};
	readonly description: string;
	readonly inputSchema: z.ZodType<TInput>;
	/** `inputSchema` is a getter that changes: its JSON schema is made again whenever `cacheKey` changes, so it needs one. */
	readonly dynamicSchema?: boolean;
	readonly guidance?: Hook<[ctx: ToolPromptContext<TConfig>], string | undefined>;
	readonly enabledForTurn?: Hook<[turn: ToolsTurn, config: TConfig], boolean>;
	/** What of the turn a dynamic schema depends on. */
	readonly cacheKey?: Hook<[turn: ToolsTurn, config: TConfig], string>;
	readonly prerequisite?: Effect.Effect<PrerequisiteStatus>;
	/** Other Tools that must be on, with what they need, or this one is of no use. Their own `requires` do not count. */
	readonly requires?: readonly string[];
	readonly mode: ToolExecutionMode;
	readonly approval: ToolApprovalRule<TInput, TConfig>;
	readonly rateLimit?: RateLimits.LimitName;
	/** Answers a call without running it or asking the person, such as one search too many. */
	readonly preflight?: Hook<[ctx: PreflightContext<TInput, TConfig>], { readonly output: TOutput } | undefined>;
	readonly execute?: Hook<[ctx: ToolExecutionContext<TInput, TConfig>], Effect.Effect<TOutput, ToolExecutionFailed>>;
	readonly planContext?: PlanContextRule;
	readonly compaction?: ToolCompaction;
	/** Not used yet: every Tool is eager. */
	readonly discovery?: { readonly mode: "eager" | "deferred"; readonly summary: string; readonly keywords: readonly string[] };
};

/** Tools that share one block of guidance, such as the web's. */
export type ToolPack = {
	readonly id: string;
	readonly order: number;
	readonly tools: readonly ServerTool[];
	/** Read when the reply has at least one of the pack's Tools. */
	readonly guidance?: (ctx: PackPromptContext) => string | undefined;
	/** Read when the reply has none of them, such as what to say while the web is off. */
	readonly absentGuidance?: (ctx: Omit<PackPromptContext, "tools">) => string | undefined;
	readonly cacheKey?: (turn: ToolsTurn) => unknown;
	/** For the pack's Tools that have no hook of their own. */
	readonly compaction?: ToolCompaction;
};

/** A Tool as Admin → Tools shows it: plain data. */
export type AdminToolEntry = {
	readonly name: string;
	readonly packId: string | null;
	readonly label: string;
	readonly summary: string;
	readonly category: ToolCategory;
	readonly enabled: boolean;
	readonly defaultEnabled: boolean;
	readonly source: PolicyScopeType | "default";
	readonly config: ToolConfig;
	/** False when the saved settings do not pass the Tool's own check: it stays off in replies until they are saved again. */
	readonly configValid: boolean;
	readonly fields: readonly AdminConfigField[];
	readonly requires: readonly string[];
	readonly settingsLink: { readonly tab: string; readonly label: string } | null;
	readonly prerequisite: PrerequisiteStatus;
	readonly updatedBy: string | null;
	readonly updatedAt: string | null;
};

/** A reply's built-in Tools as the workflow keeps them, and `guidance`: the blocks for the system prompt, in order. */
export type RegistrySetup = ToolSetup & { planContext: Record<string, PlanContextRule>; guidance: string[] };

/** A Tool or pack that can't register. It is a mistake in the code, so `problem` is for a developer. */
export class InvalidTool extends Schema.TaggedError<InvalidTool>()("InvalidTool", { name: Schema.String, problem: Schema.String }) {
	override get message() {
		return `The Tool or pack "${this.name}" can't register: ${this.problem}`;
	}
}

export class ToolRegistry extends Context.Service<
	ToolRegistry,
	{
		/** Adds a Tool or a pack, all of it or nothing. Gives an effect that takes it out again. */
		readonly register: (entry: ServerTool | ToolPack) => Effect.Effect<Effect.Effect<void>, InvalidTool>;
		/** Takes out a pack, or a Tool, also one of a pack. A name that is not registered is ignored. */
		readonly unregister: (nameOrPackId: string) => Effect.Effect<void>;
		/** The Tools, by order and name. */
		readonly list: Effect.Effect<readonly ServerTool[]>;
		readonly get: (name: string) => Effect.Effect<Option.Option<ServerTool>>;
		/** Every Tool with the organisation's policy and whether its prerequisite is met, as they are now. */
		readonly adminCatalog: Effect.Effect<readonly AdminToolEntry[], SqlError>;
		/** The Tools of one reply. Deep research has none. */
		readonly setupForTurn: (turn: ToolsTurn, brandName: string) => Effect.Effect<RegistrySetup, SqlError>;
		/** What to do with each call of a response, in order: ask the person, run its step, or its outcome. An `approved` call is not asked about again. */
		readonly planCalls: (turn: ToolsTurn, calls: readonly ModelToolCall[], messages: ModelMessage[], approved: boolean) => Effect.Effect<BuiltinPlannedCall[], SqlError>;
		/**
		 * Runs a planned call. A call that may not run any more is refused. An unexpected error
		 * fails the effect, so that Workflow runs a retryable step again.
		 */
		readonly executeStep: (call: BuiltinStepCall, ctx: ToolStepContext) => Effect.Effect<BuiltinStepOutcome, SqlError>;
	} & CompactionHooks
>()("ponder/tools/ToolRegistry") {}

type Registered = { readonly tool: ServerTool; readonly order: number; readonly pack?: ToolPack };
type Resolved = Registered & { readonly policy: ResolvedPolicy; readonly config: ToolConfig; readonly configValid: boolean };
type Availability = { readonly on: true } | { readonly on: false; readonly outcome: "disabled" | "unavailable"; readonly reason: string };

const MAX_SETUPS = 64;
const INVALID_CONFIG: PrerequisiteStatus = { met: false, reason: "Its saved settings are not valid. An admin must save them again." };
const NOT_CHECKED: PrerequisiteStatus = { met: false, reason: "What it needs could not be checked." };

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const isPack = (entry: ServerTool | ToolPack): entry is ToolPack => "tools" in entry;
const noTool = (name: string) => `There is no tool named ${name}.`;

const make = Effect.gen(function* () {
	const policy = yield* ToolPolicy;
	const limits = yield* RateLimits.RateLimits;
	const accounts = yield* Accounts.Accounts;

	// Plain values: each change is made in one go, and the compaction hooks read them without an Effect.
	let registered: readonly Registered[] = [];
	let revision = 0;
	const setups = new Map<string, Omit<RegistrySetup, "guidance">>();
	let specs = new WeakMap<ServerTool, ToolSpec>();
	/** The saved settings that were logged as not valid: every reply reads them, and one line each is enough. */
	const warned = new Set<string>();

	const find = (name: string) => registered.find((each) => each.tool.name === name);

	const change = (next: readonly Registered[]) => {
		registered = [...next].sort((a, b) => a.order - b.order || compare(a.tool.name, b.tool.name));
		revision++;
		setups.clear();
		specs = new WeakMap();
	};

	const remove = (gone: (each: Registered) => boolean) =>
		Effect.sync(() => {
			if (registered.some(gone)) change(registered.filter((each) => !gone(each)));
		});

	const register = Effect.fn("ToolRegistry.register")(function* (entry: ServerTool | ToolPack) {
		const added = isPack(entry) ? entry.tools.map((tool): Registered => ({ tool, order: tool.order ?? entry.order, pack: entry })) : [{ tool: entry, order: entry.order ?? 0 }];
		const name = isPack(entry) ? entry.id : entry.name;
		if (!isToolName(name)) return yield* new InvalidTool({ name, problem: "its name is not valid." });
		if (!added.length) return yield* new InvalidTool({ name, problem: "it has no Tools." });
		for (const { tool } of added) {
			const problem = yield* problemOf(tool);
			if (problem) return yield* new InvalidTool({ name: tool.name, problem });
		}
		// From here to `change` nothing else runs, so two registrations can't both take a name.
		const taken = new Set(registered.flatMap(({ tool, pack }) => (pack ? [tool.name, pack.id] : [tool.name])));
		for (const each of isPack(entry) ? [name, ...added.map(({ tool }) => tool.name)] : [name]) {
			if (taken.has(each)) return yield* new InvalidTool({ name: each, problem: "its name is taken." });
			taken.add(each);
		}
		change([...registered, ...added]);
		// By identity: a later Tool with the same name stays.
		return remove((each) => added.includes(each));
	});

	const unregister = (nameOrPackId: string) => remove(({ tool, pack }) => tool.name === nameOrPackId || pack?.id === nameOrPackId);

	const resolve = Effect.fnUntraced(function* (entries: readonly Registered[], ctx: PolicyEvalContext, fresh: boolean, loadRoles?: Effect.Effect<readonly string[], SqlError>) {
		const defaults = new Map(entries.map(({ tool }) => [tool.name, { enabled: tool.admin.defaultEnabled, config: tool.admin.defaultConfig ?? {} }]));
		const policies = yield* policy.evaluate(defaults, ctx, { fresh, loadRoles });
		return yield* Effect.forEach(
			entries,
			Effect.fnUntraced(function* (entry) {
				const own = policies[entry.tool.name]!;
				// Checked at each read too: a new version of the Tool can refuse what an old one saved.
				const config = yield* parse(entry.tool.admin.configSchema, own.config);
				const saved = JSON.stringify([entry.tool.name, own.source, own.updatedAt]);
				if (!config.success && !warned.has(saved)) {
					warned.add(saved);
					yield* Effect.logWarning(`tools: the saved settings of ${entry.tool.name} are not valid`);
				}
				return { ...entry, policy: own, config: config.success ? config.data : own.config, configValid: config.success } satisfies Resolved;
			}),
		);
	});

	/** Whether the Tool may run now. What it needs is only checked for a Tool that is on. */
	const availability = Effect.fnUntraced(function* ({ tool, policy: own, configValid }: Resolved): Effect.fn.Return<Availability> {
		const { label } = tool.admin;
		if (!own.enabled) return { on: false, outcome: "disabled", reason: `${label} is turned off by an admin, so this call did not run.` };
		const status = configValid ? yield* prerequisiteOf(tool) : INVALID_CONFIG;
		if (!status.met) return { on: false, outcome: "unavailable", reason: `${label} is not available, so this call did not run. ${status.reason}` };
		return { on: true };
	});

	/** Resolves the person's role from the database only when at least one role-scoped policy row exists. */
	const rolesOf = (owner: string) => Effect.map(accounts.roleOf(owner), (role): readonly string[] => [role]);

	/** `entries`, then the Tools that they require. */
	const withRequired = (entries: readonly Registered[]) => [...new Set([...entries, ...entries.flatMap(({ tool }) => (tool.requires ?? []).flatMap((name) => find(name) ?? []))])];

	/** The Tools among `entries` that may run for this reply's person, whether or not they are for this turn (isFor). */
	const usableFor = Effect.fnUntraced(function* (entries: readonly Registered[], turn: ToolsTurn) {
		if (turn.web === "research" || !entries.length) return [];
		const resolved = yield* resolve(withRequired(entries), { workspaceId: turn.workspaceId }, false, rolesOf(turn.owner));
		const checked = yield* Effect.forEach(resolved, (each) => Effect.map(availability(each), ({ on }) => ({ each, on })), { concurrency: "unbounded" });
		const on = new Map(checked.flatMap((one) => (one.on ? [[one.each.tool.name, one.each]] : [])));
		const asked = new Set(entries.map(({ tool }) => tool.name));
		return [...on.values()].filter(({ tool }) => asked.has(tool.name) && (tool.requires ?? []).every((name) => on.has(name)));
	});

	const isFor =
		(turn: ToolsTurn) =>
		({ tool, config }: Resolved) =>
			tool.enabledForTurn?.(turn, config) ?? true;

	const specOf = Effect.fnUntraced(function* (tool: ServerTool) {
		const known = specs.get(tool);
		if (known) return known;
		const spec: ToolSpec = {
			name: tool.name,
			description: tool.description,
			inputSchema: yield* Effect.promise(async () => asSchema(tool.inputSchema).jsonSchema),
		};
		if (!tool.dynamicSchema) specs.set(tool, spec);
		return spec;
	});

	const setupForTurn = Effect.fn("ToolRegistry.setupForTurn")(function* (turn: ToolsTurn, brandName: string) {
		const builtAt = revision;
		const usable = yield* usableFor(registered, turn);
		const active = usable.filter(isFor(turn));
		const allPacks = [...new Set(registered.flatMap(({ pack }) => pack ?? []))];
		const packs = allPacks.filter((pack) => active.some((each) => each.pack === pack));
		const policies: PolicySnapshot = Object.fromEntries(active.map(({ tool, policy: own, config }) => [tool.name, { enabled: own.enabled, config }]));
		// A Tool whose prerequisite is not met is not in `active`, so not in the key.
		const key = JSON.stringify([builtAt, brandName, policies, active.map(({ tool, config }) => tool.cacheKey?.(turn, config)), packs.map((pack) => pack.cacheKey?.(turn))]);
		let setup = setups.get(key);
		if (!setup) {
			const made = yield* Effect.forEach(active, ({ tool }) => specOf(tool));
			setup = {
				specs: made,
				tokens: estimateTokens(made.map(({ name, description, inputSchema }) => ({ name, description, schema: inputSchema }))),
				approvable: active.filter(({ tool }) => tool.approval !== "none").map(({ tool }) => tool.name),
				planContext: Object.fromEntries(active.flatMap(({ tool }) => (tool.planContext ? [[tool.name, tool.planContext]] : []))),
			};
			if (setups.size >= MAX_SETUPS) setups.delete(setups.keys().next().value!);
			// A Tool registered or taken out while this was made: the setup is of the old revision.
			if (builtAt === revision) setups.set(key, setup);
		}
		return {
			specs: [...setup.specs],
			tokens: setup.tokens,
			approvable: [...setup.approvable],
			planContext: { ...setup.planContext },
			// Never cached: it can read anything of the turn, and one person's must not reach another.
			guidance: guidanceOf(active, usable, turn.web === "research" ? [] : allPacks, turn, brandName),
		};
	});

	const planCalls = Effect.fn("ToolRegistry.planCalls")(function* (turn: ToolsTurn, calls: readonly ModelToolCall[], messages: ModelMessage[], approved: boolean) {
		const called = new Set(calls.map((call) => call.toolName));
		const usable = yield* usableFor(
			registered.filter(({ tool }) => called.has(tool.name)),
			turn,
		);
		const active = usable.filter(isFor(turn));
		const plan = Effect.fnUntraced(function* ({ invalid, ...call }: ModelToolCall): Effect.fn.Return<BuiltinPlannedCall> {
			const { toolName, toolCallId } = call;
			const failed = (output: string): BuiltinPlannedCall => ({ call, ask: false, outcome: { output, failed: true } });
			if (invalid) return { call, ask: false, outcome: { output: invalid, failed: true, invalid: true } };
			const found = active.find(({ tool }) => tool.name === toolName);
			if (!found) return failed(find(toolName) ? `${toolName} is not available in this reply.` : noTool(toolName));
			const { tool, config } = found;
			const checked = yield* parse(tool.inputSchema, call.input);
			if (!checked.success) return failed(invalidInput(toolName, checked.error));
			const input = checked.data;
			if (tool.mode === "user-answer") return { call, ask: true, answers: true };
			const answer = tool.preflight?.({ input, turn, messages, toolCallId, config });
			if (answer) return { call, ask: false, outcome: { output: answer.output, failed: false } };
			const { approval } = tool;
			if (!approved && approval !== "none" && (approval === "always" || (yield* Effect.promise(async () => approval({ input, turn, messages, config })))))
				return { call, ask: true };
			if (tool.mode !== "inline") return { call, ask: false, step: { tool: "builtin", name: toolName, input: call.input, once: tool.mode === "step-once", approved } };
			const limited = yield* overLimit(tool, turn.owner);
			if (limited) return failed(limited);
			const { owner, threadId, workspaceId } = turn;
			const outcome = yield* run(tool, { input, config, approved, owner, threadId, workspaceId, toolCallId }).pipe(
				// An inline call has no step to run again: the model reads the error.
				Effect.catchDefect((defect) => Effect.succeed({ ok: false as const, output: errorText(defect) })),
			);
			return { call, ask: false, outcome: { output: outcome.output, failed: !outcome.ok } };
		});
		return yield* Effect.forEach(calls, plan, { concurrency: "unbounded" });
	});

	/** The seconds to wait as text for the model, when the person is over the Tool's limit. */
	const overLimit = Effect.fnUntraced(function* (tool: ServerTool, owner: string) {
		const wait = tool.rateLimit ? yield* limits.take(tool.rateLimit, owner) : 0;
		if (!wait) return undefined;
		const minutes = Math.ceil(wait / 60);
		return `${tool.admin.label} was used too often, so this call did not run. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
	});

	const attempt = Effect.fnUntraced(function* (call: BuiltinStepCall, ctx: ToolStepContext) {
		const refuse = (outcome: string, output: string) => ({ outcome, result: { ok: false, output, refused: true } satisfies BuiltinStepOutcome });
		const entry = find(call.name);
		if (!entry?.tool.execute) return refuse("unknown", noTool(call.name));
		const { tool } = entry;
		if (tool.mode !== "step" && tool.mode !== "step-once") return refuse("mode_mismatch", `${tool.admin.label} cannot run in this step.`);
		if (call.once !== (tool.mode === "step-once")) return refuse("mode_mismatch", `${tool.admin.label} changed while this call was in flight, so it did not run.`);
		// The planning step asked. This stops a call that got here some other way.
		if (tool.approval === "always" && !call.approved) return refuse("not_approved", `${tool.admin.label} needs the person's approval, so this call did not run.`);
		const needed = withRequired([entry]);
		const missing = (tool.requires ?? []).find((name) => !find(name));
		if (missing) return refuse("unavailable", noTool(missing));
		const resolved = yield* resolve(needed, { workspaceId: ctx.workspaceId }, true, rolesOf(ctx.owner));
		// The Tool itself is the first one.
		for (const each of resolved) {
			const now = yield* availability(each);
			if (!now.on) return refuse(now.outcome, now.reason);
		}
		const checked = yield* parse(tool.inputSchema, call.input);
		if (!checked.success) return refuse("invalid_input", invalidInput(call.name, checked.error));
		// After the input's check: a call that could not run takes nothing of the limit.
		const limited = yield* overLimit(tool, ctx.owner);
		if (limited) return refuse("rate_limited", limited);
		const result = yield* run(tool, { ...ctx, input: checked.data, config: resolved[0]!.config, approved: call.approved });
		return { outcome: result.ok ? "ok" : "failed", result };
	});

	const executeStep = Effect.fn("ToolRegistry.executeStep")(function* (call: BuiltinStepCall, ctx: ToolStepContext) {
		// Names and the outcome only. The input, the output and the reason stay here (tracing/privacy.ts).
		yield* Tracing.annotate({ "gen_ai.tool.name": call.name, "gen_ai.tool.call.id": ctx.toolCallId });
		const { outcome, result } = yield* attempt(call, ctx);
		yield* Tracing.annotate({ "ponder.outcome": outcome });
		return result;
	});

	const adminCatalog = Effect.gen(function* () {
		const resolved = yield* resolve(registered, {}, true);
		return yield* Effect.forEach(
			resolved,
			({ tool, pack, policy: own, config, configValid }) =>
				Effect.map(configValid ? prerequisiteOf(tool) : Effect.succeed(INVALID_CONFIG), (prerequisite): AdminToolEntry => ({
					name: tool.name,
					packId: pack?.id ?? null,
					label: tool.admin.label,
					summary: tool.admin.summary,
					category: tool.admin.category,
					enabled: own.enabled,
					defaultEnabled: tool.admin.defaultEnabled,
					source: own.source,
					config,
					configValid,
					fields: tool.admin.fields ?? [],
					requires: tool.requires ?? [],
					settingsLink: tool.admin.settingsLink ?? null,
					prerequisite,
					updatedBy: own.updatedBy,
					updatedAt: own.updatedAt,
				})),
			{ concurrency: "unbounded" },
		);
	}).pipe(Effect.withSpan("ToolRegistry.adminCatalog"));

	return ToolRegistry.of({
		register,
		unregister,
		list: Effect.sync(() => registered.map(({ tool }) => tool)),
		get: (name) => Effect.sync(() => Option.fromUndefinedOr(find(name)?.tool)),
		adminCatalog,
		setupForTurn,
		planCalls,
		executeStep,
		...compactionHooks(() => registered),
	});
});

/** Checks a value with a Tool's schema. Without a schema any value is good. */
const parse = <T>(schema: z.ZodType<T> | undefined, value: unknown) =>
	Effect.promise(async () => (schema ? schema.safeParseAsync(value) : { success: true as const, data: value as T }));

const invalidInput = (name: string, error: unknown) => `Invalid input for ${name}: ${errorText(error)}`;

/** Why a Tool can't register, or undefined. */
const problemOf = Effect.fnUntraced(function* (tool: ServerTool) {
	if (!isToolName(tool.name)) return "its name is not valid.";
	const answers = tool.mode === "user-answer";
	if (answers && (tool.execute || tool.approval !== "none")) return "a Tool that the person answers has no execute and no approval.";
	if (!answers && !tool.execute) return "it has no execute.";
	if (tool.dynamicSchema && !tool.cacheKey) return "a Tool with a dynamicSchema needs a cacheKey, or replies keep an old schema.";
	const defaults = yield* parse(tool.admin.configSchema, tool.admin.defaultConfig ?? {});
	return defaults.success ? undefined : "its default config does not pass its own configSchema.";
});

/** A check that breaks counts as not met: it must not stop the reply, nor let the Tool run. */
const prerequisiteOf = (tool: ServerTool): Effect.Effect<PrerequisiteStatus> =>
	(tool.prerequisite ?? Effect.succeed({ met: true } as const)).pipe(
		Effect.catchDefect((defect) => Effect.as(Effect.logError(`tools: could not check what ${tool.name} needs:`, Tracing.errorType(defect)), NOT_CHECKED)),
	);

/** Runs a Tool. Its own failures become an outcome here, inside the span, so their text never reaches the trace. */
const run = (tool: ServerTool, ctx: ToolExecutionContext): Effect.Effect<BuiltinStepOutcome> =>
	Effect.suspend(() => tool.execute!(ctx)).pipe(
		Effect.map((output): BuiltinStepOutcome => ({ ok: true, output })),
		Effect.catchTags({ ToolExecutionFailed: (error) => Effect.succeed<BuiltinStepOutcome>({ ok: false, output: error.message }) }),
	);

/** The packs' and the Tools' guidance, by order. A pack's goes before a Tool's of the same order. */
function guidanceOf(active: readonly Resolved[], usable: readonly Resolved[], packs: readonly ToolPack[], turn: ToolsTurn, brandName: string): string[] {
	const ofPacks = packs.map((pack) => {
		const namesIn = (entries: readonly Resolved[]) => entries.filter((each) => each.pack === pack).map(({ tool }) => tool.name);
		const [tools, available] = [namesIn(active), namesIn(usable)];
		const text = tools.length ? pack.guidance?.({ turn, brandName, tools, available }) : pack.absentGuidance?.({ turn, brandName, available });
		return { order: pack.order, pack: 0, name: pack.id, text };
	});
	const ofTools = active.map(({ tool, order, config }) => ({ order, pack: 1, name: tool.name, text: tool.guidance?.({ turn, brandName, config }) }));
	return [...ofPacks, ...ofTools].sort((a, b) => a.order - b.order || a.pack - b.pack || compare(a.name, b.name)).flatMap(({ text }) => text || []);
}

/** The app's registry, empty until builtins.ts registers the built-in Tools in it. */
export const live = Layer.effect(ToolRegistry, make);

/** An empty registry of its own, for a test. Its policies and limits are the ones the test provides. */
export const memory = () => Layer.effect(ToolRegistry, make);
