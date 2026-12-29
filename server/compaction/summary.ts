import type { UIMessage } from "ai";
import type { CompactionHooks } from "../tools/compaction-hooks.ts";
import { SUMMARY_END, SUMMARY_PREAMBLE } from "./prompt.ts";
import { estimateTokens } from "./tokens.ts";

/**
 * Which messages a summary covers, and the message that stands in for them. No Node
 * imports, so the checks and the workflow can use it.
 *
 * A summary covers the first `covers` messages of the thread. The model reads one
 * person's message in their place: the summary, then what the covered part holds that a
 * later turn may need word for word. That is the files the person attached (still read
 * in full, file-context.ts), the skills they chose with $name, and what built-in Tools
 * keep (tools/compaction-hooks.ts), such as the latest version of each artifact.
 */
export type Summary = {
	text: string;
	/** How many of the thread's first messages it stands for. */
	covers: number;
	/** False when the covered files are named only, to make room. */
	keepFiles: boolean;
	/**
	 * How many of the thread's first messages the summarizer read: up to the current turn,
	 * so the kept tail too. A change to any of them makes the summary stale. The covered
	 * count when not given.
	 */
	reads?: number;
};

export const SUMMARY_MESSAGE_ID = "ponder-summary";

type Part = UIMessage["parts"][number];

/** The thread as the model reads it: the summary in place of the messages it covers. */
export function withSummary(thread: UIMessage[], summary: Summary | undefined, hooks: CompactionHooks): UIMessage[] {
	if (!summary || summary.covers <= 0) return thread;
	const kept = thread.slice(summary.covers);
	return [summaryMessage(thread.slice(0, summary.covers), kept, summary, hooks), ...kept];
}

export function summaryMessage(covered: UIMessage[], kept: UIMessage[], summary: Summary, hooks: CompactionHooks): UIMessage {
	const parts: Part[] = [{ type: "text", text: `${SUMMARY_PREAMBLE}\n\n${summary.text.trim()}\n${SUMMARY_END}` }];
	parts.push(...hooks.compactSummaryBlocks(covered, kept).map((text): Part => ({ type: "text", text })));
	parts.push(...chosenSkills(covered));
	parts.push(...attachedFiles(covered, summary.keepFiles));
	return { id: SUMMARY_MESSAGE_ID, role: "user", parts };
}

/** Where the current turn starts: the person's latest message, or -1. */
export function currentTurnStart(thread: UIMessage[]) {
	return thread.map((message) => message.role).lastIndexOf("user");
}

/**
 * Where the word-for-word tail starts. It holds the current turn, then whole earlier
 * turns, newest first, while they fit `tailTokens`. Turns are whole, so a tool call and
 * its result (one assistant message) are never split. Undefined when there is nothing
 * after `from` (the previous summary's end) to summarize.
 */
export function planCovers(thread: UIMessage[], from: number, tailTokens: number): number | undefined {
	const turn = currentTurnStart(thread);
	if (turn <= from) return undefined;
	let start = turn;
	let used = estimateTokens(thread.slice(turn));
	for (let at = previousUser(thread, start); at > from; at = previousUser(thread, start)) {
		const size = estimateTokens(thread.slice(at, start));
		if (used + size > tailTokens) break;
		used += size;
		start = at;
	}
	// A tail with everything since the last summary would summarize nothing new.
	return start > from ? start : turn;
}

function previousUser(thread: UIMessage[], before: number) {
	return before > 0 ? thread.map((message) => message.role).lastIndexOf("user", before - 1) : -1;
}

/** The skills the person chose with $name: one part per name, so their instructions still go in (workflow/skills.ts). */
function chosenSkills(covered: UIMessage[]): Part[] {
	const byName = new Map<string, Part>();
	for (const part of covered.filter((message) => message.role === "user").flatMap((message) => message.parts)) {
		const name = part.type === "data-skill" ? (part.data as { name?: unknown } | undefined)?.name : undefined;
		if (typeof name === "string") byName.set(name, part);
	}
	return [...byName.values()];
}

/** The files the person attached, as links that file-context.ts reads, or named only. */
function attachedFiles(covered: UIMessage[], keep: boolean): Part[] {
	const seen = new Set<string>();
	const files: Part[] = [];
	for (const part of covered.filter((message) => message.role === "user").flatMap((message) => message.parts)) {
		if (part.type !== "file" || seen.has(part.url)) continue;
		seen.add(part.url);
		files.push(
			keep
				? part
				: {
						type: "text",
						text: `[The person attached "${part.filename ?? "a file"}" (${part.mediaType}) earlier. It is not included any more, to make room. If you need it, ask them to attach it again.]`,
					},
		);
	}
	return files;
}
