import { toUIMessageChunk, type ModelCallStreamPart } from "@ai-sdk/workflow";
import type { UIMessageChunk } from "ai";
import { ANSWERED_BY_MARKER, COMPACTION_MARKER, SOURCE_ANSWER_MARKER } from "./stream-parts.ts";

export { COMPACTION_MARKER } from "./stream-parts.ts";
export const COMPACTION_PART = "data-compaction";

export function toUIChunks({ uiStartIndex = 0 } = {}) {
	let index = 0;
	const enqueue = (controller: TransformStreamDefaultController<UIMessageChunk>, chunk: UIMessageChunk) => {
		if (index++ >= uiStartIndex) controller.enqueue(chunk);
	};
	return new TransformStream<ModelCallStreamPart, UIMessageChunk>({
		start: (controller) => {
			enqueue(controller, { type: "start" });
			enqueue(controller, { type: "start-step" });
		},
		flush: (controller) => {
			enqueue(controller, { type: "finish-step" });
			enqueue(controller, { type: "finish" });
		},
		transform: (part, controller) => {
			const chunk = compactionChunk(part) ?? sourceAnswerChunk(part) ?? answeredByChunk(part) ?? toUIMessageChunk(part);
			if (chunk) enqueue(controller, chunk);
		},
	});
}

/** An answer from the documents while it is written: the output so far of its ask_sources call, not final. */
function sourceAnswerChunk(part: ModelCallStreamPart): UIMessageChunk | undefined {
	if (part.type !== "raw") return undefined;
	const draft = (part.rawValue as Record<string, unknown> | null)?.[SOURCE_ANSWER_MARKER] as { toolCallId?: unknown; draft?: unknown } | undefined;
	if (!draft || typeof draft.toolCallId !== "string") return undefined;
	return { type: "tool-output-available", toolCallId: draft.toolCallId, output: { draft: draft.draft }, preliminary: true };
}

function answeredByChunk(part: ModelCallStreamPart): UIMessageChunk | undefined {
	if (part.type !== "raw") return undefined;
	const answeredBy = (part.rawValue as Record<string, unknown> | null)?.[ANSWERED_BY_MARKER];
	return typeof answeredBy === "string" ? { type: "message-metadata", messageMetadata: { answeredBy } } : undefined;
}

function compactionChunk(part: ModelCallStreamPart): UIMessageChunk | undefined {
	if (part.type !== "raw") return undefined;
	const state = (part.rawValue as Record<string, unknown> | null)?.[COMPACTION_MARKER];
	if (!state || typeof state !== "object") return undefined;
	return { type: COMPACTION_PART, id: "compaction", data: state };
}
