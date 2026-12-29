import type { ModelCallStreamPart } from "@ai-sdk/workflow";
import type { CompactionState, CompactRequest, CompactResult } from "../compaction/compaction.ts";
import type { SendEmailInput } from "../email/tool.ts";
import type { RunPythonInput } from "../python/schema.ts";
import type { CreateScheduleInput } from "../schedules/tools.ts";
import type { WebFetchInput, WebSearchInput } from "../search/schema.ts";
import type { ActiveSkill } from "../skills.ts";
import type { ModelMessage, UIMessage } from "ai";
import type { CatalogData } from "../mcp/catalog.ts";
import type { ChatTurn } from "./chat.ts";
import { gatherContext } from "./context-step.ts";
import type { ModelToolCall } from "./model-call.ts";
import type { ToolSetup, ToolsTurn } from "./reply-tools.ts";
import type { PlannedCall, StepCall } from "./tool-outcomes.ts";
import { COMPACTION_MARKER, SOURCE_ANSWER_MARKER } from "./stream-parts.ts";
import type { Continued } from "./runs.ts";
import type { ThreadContext } from "./thread-messages.ts";
import type { WorkspaceTurn } from "../workspaces/prompt.ts";
import type { SourceToolOutcome } from "../workspaces/documents/source-tools.ts";

/**
 * The chat workflow's steps. Each is recorded in Postgres when it finishes; after a
 * restart the workflow replays and skips the steps that have a result. Steps load their
 * modules inside the step, because the workflow imports this file and workflow code
 * cannot load Node modules (the database, files, the sandbox).
 */

/** Everything a reply reads before its first model call (turnContextStep). */
export type TurnContext = {
	/** Memory's guidance for the instructions, and what it recalls for the person's latest message. */
	memory: { guidance: string; recalled: string };
	/** The tools of the apps the person connected (server/mcp/), as plain data. */
	catalog: CatalogData;
	/** The skills admins turned on (server/skills.ts). */
	skills: ActiveSkill[];
	/** The pages web_fetch may read in this thread without asking the person (search/trusted-pages.ts). */
	trustedPages: string[];
	/** The workspace's part of the turn; null without a workspace, or when it could not be read. */
	workspace: WorkspaceTurn | null;
	/** The thread as the model reads it (thread-messages.ts). */
	context: ThreadContext;
	/** The reply's system prompt (reply-tools.ts). */
	system: string;
	/** The <connectors> note (mcp/catalog-note.ts) and the <dashboard> note (workspaces/prompt.ts), which go with the latest message. */
	connectors: string;
	/** What decides the reply's tools, for the steps that check and run its calls (planToolCallsStep). */
	toolsTurn: ToolsTurn;
	/** The tools as the workflow keeps them: plain data (reply-tools.ts). */
	tools: ToolSetup;
};

/**
 * What a reply reads before its first model call, in one step: memory, connectors, skills,
 * trusted pages and the workspace at once, then the thread as the model reads it, which
 * needs them.
 *
 * One step, not six: the workflow resumes after each step, and each resume evaluates its
 * whole bundle again, so six steps in a row held up the first word of every reply. It
 * also makes the reply's system prompt and tools (reply-tools.ts), which the workflow
 * code must not load. Each read but the thread's has its own retries and
 * falls back to a reply without it (gatherContext). The thread is read once for memory
 * and trusted pages. A failure to read it fails the step, which Workflow runs again.
 *
 * The thread has its saved summary in place of the messages it covers, and what compaction
 * decides from: the estimate, the thread's measured ratio and the model's window. A reply
 * that reads a saved summary says so to the page, as the reply that wrote it did, so the
 * divider stays after a Retry of that reply.
 */
export async function turnContextStep(
	writable: WritableStream<ModelCallStreamPart>,
	turn: ChatTurn,
	options: {
		/** The model the reply's messages are for (the research model under deep research). */
		modelId: string;
		/** A reply that keeps its reasoning (context.ts). */
		keepReasoningOf?: string;
	},
): Promise<TurnContext> {
	"use step";
	const { threadId, owner, workspaceId } = turn;
	const { EMPTY_CATALOG } = await import("../mcp/catalog.ts");
	const { connectorNote } = await import("../mcp/catalog-note.ts");
	const ReplyTools = await import("./reply-tools.ts");
	const { runStep } = await import("../runtime/step.ts");
	const Threads = await import("../threads/Threads.ts");
	// One read of the thread for memory and trusted pages. A failed read is not kept, so their retries read it again.
	let thread: Promise<UIMessage[]> | undefined;
	const messages = () =>
		(thread ??= runStep(Threads.Threads.use((threads) => threads.load(threadId))).catch((error: unknown) => {
			thread = undefined;
			throw error;
		}));
	const [memory, catalog, skills, trustedPages, workspace, appName, chatEmail] = await Promise.all([
		gatherContext("memory", `thread ${threadId}`, { guidance: "", recalled: "" }, async () => {
			const Memory = await import("../memory.ts");
			const loaded = await messages();
			return runStep(Memory.Memory.use((memory) => memory.forRun({ threadId, user: owner }, loaded)));
		}),
		gatherContext("connectors", `person ${owner}`, EMPTY_CATALOG, async () => {
			const WorkspaceConnectors = await import("../mcp/WorkspaceConnectors.ts");
			return runStep(WorkspaceConnectors.WorkspaceConnectors.use((connectors) => connectors.catalogFor(owner, workspaceId)));
		}),
		gatherContext("skills", "all skills", [] as ActiveSkill[], async () => {
			const Skills = await import("../skills.ts");
			return runStep(Skills.Skills.use((skills) => skills.active));
		}),
		gatherContext("trusted pages", `thread ${threadId}`, [] as string[], async () => {
			const { trustedPageKeys } = await import("../search/trusted-pages.ts");
			return trustedPageKeys(await messages());
		}),
		// Null when they can no longer ask in it: the route checked before the run started, so that is a race.
		workspaceId
			? gatherContext("workspace", `workspace ${workspaceId}`, null, async () => {
					const Option = await import("effect/Option");
					const { workspaceTurn } = await import("../workspaces/documents/turn.ts");
					const research = turn.web === "research";
					return Option.getOrNull(await runStep(workspaceTurn({ owner, workspaceId, threadId, research, ...(research && { messages: await messages() }) })));
				})
			: null,
		gatherContext("branding", "app name", "Ponder Chat", async () => {
			const Branding = await import("../branding/Branding.ts");
			return runStep(Branding.currentAppName);
		}),
		ReplyTools.isUnattended(turn)
			? false
			: gatherContext("chat email", "settings", false, async () => {
					const Effect = await import("effect/Effect");
					const Option = await import("effect/Option");
					const Settings = await import("../settings/Settings.ts");
					const EmailSettings = await import("../email/EmailSettings.ts");
					return runStep(
						Effect.gen(function* () {
							const [settingsService, emailService] = yield* Effect.all([
								Effect.serviceOption(Settings.Settings),
								Effect.serviceOption(EmailSettings.EmailSettings),
							]);
							if (Option.isNone(settingsService) || Option.isNone(emailService)) return false;
							const [{ chatEmailEnabled }, status] = yield* Effect.all(
								[settingsService.value.get, emailService.value.status],
								{ concurrency: "unbounded" },
							);
							return chatEmailEnabled && status.source !== "none";
						}),
					);
				}),
	]);
	// The Dashboard the person writes from goes with the <connectors> note: with the latest message only, never summarized.
	const { dashboardNote } = await import("../workspaces/prompt.ts");
	const connectors = [connectorNote(catalog), dashboardNote(turn.dashboard)].filter(Boolean).join("\n\n");
	const { loadThreadContext } = await import("./thread-messages.ts");
	const loaded = await messages();
	const context = await runStep(
		loadThreadContext(
			threadId,
			{
				owner,
				modelId: options.modelId,
				recalled: memory.recalled,
				skills,
				connectors,
				excerpts: workspace?.excerpts ?? "",
				keepReasoningOf: options.keepReasoningOf,
			},
			loaded,
		),
	);
	if (context.through) await writeCompactionState(writable, { state: "done", through: context.through });
	const sourcesOnly = Boolean(workspace) && turn.web === "off";
	const toolsTurn: ToolsTurn = {
		threadId,
		owner,
		python: turn.python,
		web: turn.web,
		...(workspaceId && { workspaceId }),
		catalog,
		skills,
		trustedPages,
		sources: Boolean(workspace?.sources.length),
		sourcesOnly,
		...(ReplyTools.isUnattended(turn) && { unattended: true }),
		...(chatEmail && { email: true }),
	};
	const { shortAppName } = await import("../branding/Branding.ts");
	const system = ReplyTools.systemPrompt(turn, {
		guidance: memory.guidance,
		workspace,
		sourcesOnly,
		skills,
		catalog,
		brandName: shortAppName(appName),
		...(chatEmail && { email: true }),
	});
	return { memory, catalog, skills, trustedPages, workspace, context, system, connectors, toolsTurn, tools: await ReplyTools.toolSetup(toolsTurn) };
}

/** How many times compaction runs again after it fails. On the last attempt it leaves the old messages out instead of failing. */
export const COMPACT_RETRIES = 2;

/**
 * Summarizes the older part of a long thread (server/compaction/), and tells the page
 * while it does: the marker becomes a `data-compaction` part (reply.ts). A step, so a
 * replay never runs the summarizer twice.
 */
export async function compactStep(writable: WritableStream<ModelCallStreamPart>, request: CompactRequest): Promise<CompactResult> {
	"use step";
	const { getStepMetadata } = await import("workflow");
	const { runStep } = await import("../runtime/step.ts");
	const { compact } = await import("../compaction/compact.ts");
	const { attempt } = getStepMetadata();
	return runStep(compact(request, { lastAttempt: attempt > COMPACT_RETRIES, status: (state) => writeCompactionState(writable, state) }));
}
compactStep.maxRetries = COMPACT_RETRIES;

/** The compaction status for the page (reply-chunks.ts). Called inside steps. */
async function writeCompactionState(writable: WritableStream<ModelCallStreamPart>, state: CompactionState) {
	const writer = writable.getWriter();
	try {
		await writer.write({ type: "raw", rawValue: { [COMPACTION_MARKER]: state } });
		// Each model call starts with reset-step, which drops the parts of the step it is in.
		// So the status ends a step of its own, as the agent does between its steps.
		if (state.state !== "running") for (const type of ["finish-step", "start-step"]) await writer.write({ type } as unknown as ModelCallStreamPart);
	} finally {
		writer.releaseLock();
	}
}

/**
 * A source tool (ask_sources, search_sources, read_pages, list_sources), bound by the workflow to the chat's
 * workspace: the model gives only the tool's input. RAG Max runs it (workspaces/documents/source-tools.ts).
 *
 * An answer shows while RAG Max writes it: each draft goes to the reply's stream as the call's output so far.
 * The key of an ask is this run and the call's id, so when Workflow runs this step again it follows the same
 * run in RAG Max, writes its drafts again, and pays for no second answer.
 */
export async function sourceToolStep(call: Extract<StepCall, { tool: "sources" }>, toolCallId: string, writable: WritableStream<ModelCallStreamPart>): Promise<SourceToolOutcome> {
	"use step";
	const { getWorkflowMetadata } = await import("workflow");
	const { runStep } = await import("../runtime/step.ts");
	const { runSourceTool } = await import("../workspaces/documents/source-tools.ts");
	const { workflowRunId } = getWorkflowMetadata();
	const writer = writable.getWriter();
	// Drafts come faster than the stream takes them: each waits for the one before, and a failed write stops none.
	let written = Promise.resolve();
	const onDraft = (draft: unknown) => {
		written = written.then(() => writer.write({ type: "raw", rawValue: { [SOURCE_ANSWER_MARKER]: { toolCallId, draft } } })).catch(() => undefined);
	};
	try {
		return await runStep(runSourceTool(call.scope, { name: call.name, input: call.input, toolCallId, turnKey: workflowRunId }, onDraft));
	} finally {
		await written;
		writer.releaseLock();
	}
}

export async function runPythonStep(input: RunPythonInput, threadId: string, owner: string) {
	"use step";
	const { runStep } = await import("../runtime/step.ts");
	const RunPython = await import("../python/tool.ts");
	return runStep(RunPython.RunPython.use((python) => python.execute(input, { threadId, owner })));
}

export async function webSearchStep(input: WebSearchInput, threadId: string, owner: string) {
	"use step";
	const { runStep } = await import("../runtime/step.ts");
	const { executeWebSearch } = await import("../search/tool.ts");
	return runStep(executeWebSearch(input, { threadId, owner }));
}

export async function webFetchStep(input: WebFetchInput) {
	"use step";
	const { runStep } = await import("../runtime/step.ts");
	const { executeWebFetch } = await import("../search/tool.ts");
	return runStep(executeWebFetch(input));
}

export async function saveReplyStep(threadId: string, owner: string, runId: string, model: string, failed = false, continued: Continued | null = null) {
	"use step";
	const { runStep } = await import("../runtime/step.ts");
	const { saveRunReply } = await import("./reply.ts");
	await runStep(saveRunReply(threadId, owner, runId, model, { failed, continued }));
}

/** Marks the run finished, and failed, when saving its reply failed, so the thread does not look busy forever. */
export async function finishRunStep(threadId: string, runId: string, model: string, continued: Continued | null = null) {
	"use step";
	const { runStep } = await import("../runtime/step.ts");
	const { finishFailedRun } = await import("./reply.ts");
	await runStep(finishFailedRun(threadId, runId, model, continued));
}

/**
 * Ends the reply's stream. The reply loop leaves it open (loop.ts), so that a run whose model
 * kept erroring can say so first: the page then shows the error and Retry, instead of
 * an empty reply.
 */
export async function endReplyStream(writable: WritableStream<ModelCallStreamPart>, error?: string) {
	"use step";
	const writer = writable.getWriter();
	try {
		if (error) await writer.write({ type: "error", error });
	} finally {
		writer.releaseLock();
	}
	await writable.close();
}

/**
 * Checks a model response's tool calls, and decides for each: ask the person first, run
 * its own step, or its outcome (reply-tools.ts, ToolCalls.plan). Tools with no step of
 * their own (write_artifact, show_ui, use_skill, connector_search…) run here: they are pure,
 * so a run that replays gets the same. An `approved` call is one the person approved.
 */
export async function planToolCallsStep(turn: ToolsTurn, calls: ModelToolCall[], messages: ModelMessage[], approved = false): Promise<PlannedCall[]> {
	"use step";
	const { planToolCalls } = await import("./reply-tools.ts");
	return planToolCalls(turn, calls, messages, approved);
}

/**
 * One connector tool call. It returns a failure as its result instead of throwing, and
 * it is never retried: a retried call could create the same issue or send the same
 * email twice. After a crash in the middle of the call, the workflow runtime fails the
 * step instead of running it again (a step with no retries runs once).
 */
export async function callConnectorToolStep(connectionId: string, toolName: string, input: unknown, owner: string, approved: boolean, workspaceId?: string): Promise<string> {
	"use step";
	const { runStep } = await import("../runtime/step.ts");
	const WorkspaceConnectors = await import("../mcp/WorkspaceConnectors.ts");
	return runStep(WorkspaceConnectors.WorkspaceConnectors.use((connectors) => connectors.callTool(connectionId, toolName, input, owner, approved, workspaceId)));
}
callConnectorToolStep.maxRetries = 0;

/** Lazily reads and verifies one MCP skill file from a connector (SEP-2640). Read-only. */
export async function readConnectorSkillStep(connectionId: string, uri: string, file: string | undefined, owner: string, workspaceId?: string): Promise<string> {
	"use step";
	const { runStep } = await import("../runtime/step.ts");
	const WorkspaceConnectors = await import("../mcp/WorkspaceConnectors.ts");
	return runStep(WorkspaceConnectors.WorkspaceConnectors.use((connectors) => connectors.readSkill(connectionId, uri, file, owner, workspaceId)));
}
readConnectorSkillStep.maxRetries = 1;

/** list_schedules: the person's own Schedules (server/schedules/tool-steps.ts). */
export async function listSchedulesStep(owner: string) {
	"use step";
	const { runStep } = await import("../runtime/step.ts");
	const { listSchedulesForChat } = await import("../schedules/tool-steps.ts");
	return runStep(listSchedulesForChat(owner));
}

/**
 * create_schedule, after the person approved it. Never retried, as a connector call: a
 * retry after the insert could save the Schedule twice. A failure, such as a time that
 * has passed or a workspace the person can't use, is what the model reads.
 */
export async function createScheduleStep(input: CreateScheduleInput, owner: string) {
	"use step";
	const { runStep } = await import("../runtime/step.ts");
	const { createScheduleFromChat } = await import("../schedules/tool-steps.ts");
	return runStep(createScheduleFromChat(owner, input));
}
createScheduleStep.maxRetries = 0;

/**
 * send_email, after the person approved it. Never retried: a retry after SMTP or
 * Cloudflare accepted the message would send the same email twice.
 */
export async function sendEmailStep(input: SendEmailInput, threadId: string, owner: string) {
	"use step";
	const { runStep } = await import("../runtime/step.ts");
	const { sendEmailFromChat } = await import("../email/tool-steps.ts");
	return runStep(sendEmailFromChat(owner, threadId, input));
}
sendEmailStep.maxRetries = 0;
