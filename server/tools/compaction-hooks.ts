import type { UIMessage } from "ai";
import type { ServerTool, ToolCallPayload, ToolPack } from "./ToolRegistry.ts";

/**
 * What a summary of the chat keeps of the built-in Tools' calls, asked by
 * compaction/transcript.ts and compaction/summary.ts. Plain functions, not Effects: they
 * are asked for each part of a thread. The registry gives them for the Tools it holds.
 */
export type CompactionHooks = {
	/** A Tool's call as the summarizer reads it, or undefined for the usual text. */
	readonly compactTranscript: (toolName: string, part: ToolCallPayload, maxChars: number) => string | undefined;
	/** What the Tools keep word for word beside a summary, in the Tools' order. */
	readonly compactSummaryBlocks: (covered: readonly UIMessage[], kept: readonly UIMessage[]) => string[];
};

/** The hooks of the Tools that `entries` gives when a hook is asked. */
export function compactionHooks(entries: () => readonly { readonly tool: ServerTool; readonly pack?: ToolPack }[]): CompactionHooks {
	return {
		compactTranscript: (toolName, part, maxChars) => {
			const entry = entries().find(({ tool }) => tool.name === toolName);
			const transcript = entry?.tool.compaction?.transcript ?? entry?.pack?.compaction?.transcript;
			return transcript?.({ ...part, toolName }, maxChars);
		},
		compactSummaryBlocks: (covered, kept) => {
			// A Set: a pack's hook runs once for all its Tools.
			const hooks = new Set(entries().flatMap(({ tool, pack }) => [pack?.compaction?.carryInSummary, tool.compaction?.carryInSummary]));
			return [...hooks].flatMap((carry) => carry?.(covered, kept) || []);
		},
	};
}
