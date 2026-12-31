import type { UIMessage } from "ai";
import { pageKey } from "../../server/search/trusted-pages";
import { ASK_USER } from "../../shared/ask-user";
import { CONNECTOR_CALL, CONNECTOR_SEARCH, CONNECTOR_SKILL } from "../../shared/connectors";
import { OFFER_WEB_SEARCH, WEB_FETCH, WEB_SEARCH } from "../../shared/web-tools";
import { sendEmailTool } from "../email/card";
import { fetchApprovalQuestion } from "../fetch-approval";
import { scheduleTools } from "../schedules/card";
import { drawing } from "./drawings";
import { createWebToolRegistry, type RecoveredFailureContext, type WebTool } from "./registry";

type WebStep = { state?: string; input?: { url?: unknown }; output?: { error?: unknown } };

/** A search or a page read that failed, with more of the reply after it. */
function wentOnPast(part: UIMessage["parts"][number], { endsReply }: RecoveredFailureContext) {
	const { state, output } = part as WebStep;
	return !endsReply && (state === "output-error" || (state === "output-available" && Boolean(output?.error)));
}

const webTools: WebTool[] = [
	{
		name: WEB_SEARCH,
		display: "folding",
		renderer: drawing("WebToolPart"),
		toMarkdown: ({ input }) => `> Searched the web for “${String(input?.query ?? "")}”`,
		suppressRecoveredFailure: wentOnPast,
	},
	{
		name: WEB_FETCH,
		display: "folding",
		renderer: drawing("WebToolPart"),
		label: (_part, { messages }) => ({ title: "Read a page", question: fetchApprovalQuestion(messages) }),
		toMarkdown: ({ input, output }) => `> Read ${String(output?.url ?? input?.url ?? "a page")}`,
		// A page the person named stays, so they see it was not read when the answer comes from elsewhere.
		suppressRecoveredFailure: (part, context) => {
			const url = (part as WebStep).input?.url;
			return wentOnPast(part, context) && (typeof url !== "string" || !context.named.has(pageKey(url)));
		},
	},
	{ name: OFFER_WEB_SEARCH, display: "standing", renderer: drawing("OfferWebSearchPart") },
];

const sourceTools: WebTool[] = [
	{
		name: "ask_sources",
		display: "standing",
		renderer: drawing("AskSourcesPart"),
		// An answer can take several attempts with different wording: only a last one that failed shows, once the reply is done.
		suppressRecoveredFailure: (part, { streaming, lastCall }) => (part as WebStep).state === "output-error" && (streaming || !lastCall),
	},
	{ name: "search_sources", display: "folding", renderer: drawing("SourceToolPart") },
	{ name: "read_pages", display: "folding", renderer: drawing("SourceToolPart") },
	{ name: "list_sources", display: "folding", renderer: drawing("SourceToolPart") },
];

/** Connector tools run through these. Each is a line that names the tool it ran (connectors/labels.ts). */
const connectorTools = [CONNECTOR_SEARCH, CONNECTOR_CALL, CONNECTOR_SKILL].map((name): WebTool => ({
	name,
	display: "folding",
	label: (part, { connectorLabel }) => connectorLabel(name, part),
}));

const runPython: WebTool = {
	name: "run_python",
	display: "standing",
	renderer: drawing("RunPythonPart"),
	toMarkdown: ({ input, output }) => {
		const code = String(input?.code ?? "").trim();
		const files = (output?.files as { name: string }[] | undefined) ?? [];
		return ["> Ran Python", code && "```python\n" + code + "\n```", files.map((file) => `📎 ${file.name}`).join("\n")].filter(Boolean).join("\n\n");
	},
};

const BUILTINS: readonly WebTool[] = [
	...webTools,
	...sourceTools,
	runPython,
	{ name: "use_skill", display: "standing", renderer: drawing("UseSkillPart") },
	{ name: "write_artifact", display: "card", renderer: drawing("ArtifactPart") },
	// By its name: shared/genui.ts has the constant, and would bring Zod and the card language into the page's first load.
	{ name: "show_ui", display: "card", renderer: drawing("ShowUiPart") },
	// The library draws the questions as a card of its own.
	{ name: ASK_USER, display: "standing", openCall: "question" },
	...scheduleTools,
	sendEmailTool,
	...connectorTools,
];

/**
 * The app's registry, with every built-in Tool the page knows. It is made and filled here,
 * as this module loads, so nothing can import an empty one.
 */
export const webToolRegistry = createWebToolRegistry();
for (const tool of BUILTINS) webToolRegistry.register(tool);
