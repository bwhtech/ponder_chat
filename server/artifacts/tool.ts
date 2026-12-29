import type { UIMessage } from "ai";
import * as Effect from "effect/Effect";
import { estimateTokens } from "../compaction/tokens.ts";
import { toolOf } from "../compaction/transcript.ts";
import type { ServerTool, ToolCallPayload } from "../tools/ToolRegistry.ts";
import { ARTIFACT_GUIDANCE, WRITE_ARTIFACT, WRITE_ARTIFACT_DESCRIPTION, writeArtifactInput, type WriteArtifactInput } from "./schema.ts";

/**
 * write_artifact as a built-in Tool. Writing needs nothing on the server, so it runs in
 * the planning step. The summarizer reads only that an artifact was written; its latest
 * version goes beside the summary word for word, since a new version must be written whole.
 */
export type WriteArtifactReceipt = { ok: true; id: string; kind: WriteArtifactInput["kind"]; title: string; shown: string };

export const writeArtifactTool: ServerTool<WriteArtifactInput, WriteArtifactReceipt> = {
	name: WRITE_ARTIFACT,
	order: 20,
	admin: {
		label: "Artifacts",
		summary: "Writes documents, slide decks and web pages that open in a panel beside the chat.",
		category: "documents",
		defaultEnabled: true,
	},
	description: WRITE_ARTIFACT_DESCRIPTION,
	inputSchema: writeArtifactInput,
	guidance: () => ARTIFACT_GUIDANCE,
	mode: "inline",
	approval: "none",
	execute: ({ input: { id, kind, title } }) => Effect.succeed({ ok: true, id, kind, title, shown: "The person sees it in the side panel." }),
	compaction: {
		transcript: (part) => {
			// The usual text says why a call that wrote nothing did not.
			if (!wrote(part)) return undefined;
			const { id, kind, title } = (part.input ?? {}) as Partial<WriteArtifactInput>;
			return `Wrote artifact ${id} (${kind}): ${title}`;
		},
		carryInSummary: latestArtifacts,
	},
};

/** A refused or failed call has an error, or a text that says why, in place of the receipt. */
const wrote = ({ state, output }: Pick<ToolCallPayload, "state" | "output">) =>
	state === "output-available" && (output as Partial<WriteArtifactReceipt> | null | undefined)?.ok === true;

/** The most artifact content that a summary carries word for word. */
const ARTIFACT_TOKENS = 40_000;

type Artifact = { id: string; kind: string; title: string; content: string };

/** The latest version of each artifact last written in the covered part, newest first, within the budget. */
function latestArtifacts(covered: readonly UIMessage[], kept: readonly UIMessage[]): string | undefined {
	const rewritten = new Set(artifactsIn(kept).map((artifact) => artifact.id));
	const latest = new Map<string, Artifact>();
	for (const artifact of artifactsIn(covered)) {
		latest.delete(artifact.id);
		latest.set(artifact.id, artifact);
	}
	const blocks: string[] = [];
	let room = ARTIFACT_TOKENS;
	for (const artifact of [...latest.values()].reverse()) {
		if (rewritten.has(artifact.id)) continue;
		const open = `<artifact id="${artifact.id}" kind="${artifact.kind}" title="${artifact.title.replace(/"/g, "&quot;")}">`;
		const block = `${open}\n${artifact.content}\n</artifact>`;
		const size = estimateTokens(block);
		if (size <= room) {
			blocks.push(block);
			room -= size;
		} else {
			blocks.push(`${open}\n[Its content is not included, to make room. Before you change it, ask the person what to keep.]\n</artifact>`);
		}
	}
	return blocks.length ? `The latest version of each artifact written in the summarized messages:\n\n${blocks.join("\n\n")}` : undefined;
}

/** The versions that were written: a refused one must not take the place of the last good one. */
function artifactsIn(messages: readonly UIMessage[]): Artifact[] {
	return messages.flatMap((message) =>
		message.parts.flatMap((part) => {
			const tool = toolOf(part);
			const input = tool?.name === WRITE_ARTIFACT && wrote(tool) ? (tool.input as Partial<Artifact> | undefined) : undefined;
			return input?.id && typeof input.content === "string" ? [{ id: input.id, kind: input.kind ?? "document", title: input.title ?? input.id, content: input.content }] : [];
		}),
	);
}
