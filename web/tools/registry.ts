import type { UIMessage } from "ai";
import type { ToolLabel, ToolMessagePart } from "frappe-ui-ai-elements";
import { h, ref, shallowReactive, type Component, type FunctionalComponent } from "vue";
import type { ChatFileMap } from "../email/approval";
import type { OpenCall } from "../../shared/open-calls";
import { drawing } from "./drawings";

/**
 * How the page shows each built-in Tool (GLOSSARY.md): the web side of server/tools/ToolRegistry.ts.
 * The transcript, the folds, the Markdown export and the rest ask the registry about a Tool and
 * keep no list of names of their own. This module only makes registries: the app's own,
 * `webToolRegistry`, is in builtins.ts, with the built-in Tools in it.
 */

/**
 * How a Tool stands in a reply. A "folding" one is a plain line, which folds with the steps
 * around it ("Looked up 3 things"). A "standing" one keeps its own place: the person reads or
 * answers it. A "card" does too, and is a block of the reply, not a step line.
 */
export type ToolDisplay = "folding" | "standing" | "card";

/** What an approval card can use besides the call itself. */
export type ApprovalRenderContext = {
	/** The names of the chat's files by id: uploads, and what Python made. */
	readonly chatFiles: ChatFileMap | undefined;
	/**
	 * Names by id. The shell looks them up, so a spec imports neither the component library
	 * (models.ts) nor the page's address (workspaces/store.ts): the registry's readers run without them.
	 */
	readonly modelName: (id: string) => string | undefined;
	readonly workspaceName: (id: unknown) => string | undefined;
};

/** One Tool's words for the shared approval card (ApprovalCardShell.vue). */
export type ApprovalCardSpec<TInput = Record<string, unknown>, TOutput = Record<string, unknown>> = {
	readonly icon: string;
	readonly question: (input: TInput) => string;
	/** The line the card becomes once it is answered, by where the call stands. */
	readonly settledTitle: (part: ToolMessagePart) => string;
	readonly subtitle: (input: TInput, ctx: ApprovalRenderContext) => string;
	/** What else the person approves, after the subtitle. */
	readonly meta?: (input: TInput, ctx: ApprovalRenderContext) => readonly string[];
	/** Why the call cannot be approved. It takes the subtitle's place, and Approve is off. */
	readonly blockedReason?: (input: TInput) => string | undefined;
	/** Text to open on the card, such as an email's message. */
	readonly details?: (input: TInput) => { readonly showLabel: string; readonly hideLabel: string; readonly markdown: string } | undefined;
	readonly settledDetail?: (part: ToolMessagePart, ctx: ApprovalRenderContext) => string | undefined;
	/** Why a call that finished without an error still did not do its work. An error of the call shows by itself. */
	readonly settledFailure?: (part: ToolMessagePart) => string | undefined;
	readonly resultAction?: (output: TOutput) => { readonly label: string; readonly onClick: () => void } | undefined;
	/** The `data-slot` names of the card's parts, where they are not the shell's own. */
	readonly slots?: Partial<Record<"subtitle" | "meta" | "details" | "settledDetail", string>>;
};

export type WebToolLabelContext = {
	readonly messages: UIMessage[];
	/** The label of a connector's step (connectors/labels.ts), in this chat's workspace. It needs the transcript's chunk, so ToolContext.vue brings it. */
	readonly connectorLabel: (name: string, part: ToolMessagePart | undefined) => ToolLabel | undefined;
};

/** Where a failed call stands in its reply (recovered-steps.ts). */
export type RecoveredFailureContext = {
	/** The pages the person named in their message, as pageKey gives them. */
	readonly named: ReadonlySet<string | null>;
	readonly streaming: boolean;
	/** The reply ends on this call: nothing came after it. */
	readonly endsReply: boolean;
	/** The reply did not call this Tool again. */
	readonly lastCall: boolean;
};

export type WebTool = {
	readonly name: string;
	readonly display: ToolDisplay;
	/** Draws the call. Without one, it is the library's own line or card. */
	readonly renderer?: Component;
	/** Draws the call with the shared approval card, unless there is a `renderer`. */
	readonly approvalCard?: ApprovalCardSpec;
	/** The renderer asks for approval itself: it emits `approve` or `deny`. */
	readonly customApproval?: boolean;
	/** What a call with no result yet waits for (shared/open-calls.ts). */
	readonly openCall?: OpenCall;
	readonly label?: (part: ToolMessagePart | undefined, ctx: WebToolLabelContext) => ToolLabel | undefined;
	/** The call in an exported chat (export-markdown.ts). Without it, the export leaves the call out. */
	readonly toMarkdown?: (part: { readonly state?: string; readonly input?: Record<string, unknown>; readonly output?: Record<string, unknown> }) => string;
	/** True for a failed call that the reply found its way round, which is left out. */
	readonly suppressRecoveredFailure?: (part: UIMessage["parts"][number], ctx: RecoveredFailureContext) => boolean;
};

export type WebToolRegistry = ReturnType<typeof createWebToolRegistry>;

/** An empty registry. Its reads are reactive: what draws from them follows a Tool that comes or goes. */
export function createWebToolRegistry() {
	const tools = shallowReactive(new Map<string, WebTool>());
	const revision = ref(0);

	function unregister(name: string): boolean {
		const removed = tools.delete(name);
		if (removed) revision.value++;
		return removed;
	}

	/** Adds a Tool, and returns what takes it out again. Throws for a name that is taken, and changes nothing. */
	function register(tool: WebTool): () => void {
		if (tools.has(tool.name)) throw new Error(`A web tool named "${tool.name}" is already registered.`);
		const entry = withApprovalCard(tool);
		tools.set(tool.name, entry);
		revision.value++;
		// Not a later Tool that took the name.
		return () => void (tools.get(tool.name) === entry && unregister(tool.name));
	}

	return {
		register,
		unregister,
		get: (name: string) => tools.get(name),
		/** The Tools, in the order they came. */
		list: (): readonly WebTool[] => [...tools.values()],
		/** The Tools as they are now, and a number that changes with them. */
		snapshot: () => ({ revision: revision.value, tools: [...tools.values()] as readonly WebTool[] }),
	};
}

function withApprovalCard(tool: WebTool): WebTool {
	const spec = tool.approvalCard;
	if (!spec || tool.renderer) return tool;
	const shell = drawing("ApprovalCardShell");
	const card: FunctionalComponent = (props) => h(shell, { ...props, spec });
	card.inheritAttrs = false;
	card.displayName = `ApprovalCard(${tool.name})`;
	return { ...tool, renderer: card, customApproval: true };
}
