import { randomUUID } from "node:crypto";
import * as PgClient from "@effect/sql-pg/PgClient";
import type { UIMessage } from "ai";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as ObjectStore from "../../files/ObjectStore.ts";
import * as Rag from "../../rag/Rag.ts";
import * as Threads from "../../threads/Threads.ts";
import { excerptsBlock, type WorkspaceTurn } from "../prompt.ts";
import * as Workspaces from "../Workspaces.ts";
import { recordSearch } from "./source-tools.ts";
import { documentStore } from "./store.ts";

/**
 * The workspace's part of one chat turn, read by the workspace step (workflow/steps.ts)
 * with the asker's access, as every read is: the instructions, and the names of the
 * documents that are ready. The reply reaches their text through the source tools
 * (source-tools.ts).
 *
 * Deep research has no tools, so its turn also gets the best passages for the person's
 * latest message, from RAG Max's search.
 */

/** A question longer than this is cut before it is searched. */
const MAX_QUERY = 4_000;
/**
 * The excerpts of a research turn may take this long; then the reply goes on without
 * them. RAG Max returns what it has at this deadline, and the timeout is a little longer,
 * for a server that does not answer at all.
 */
export const RETRIEVAL_BUDGET_MS = 5_000;

export type TurnInput = { owner: string; workspaceId: string; threadId: string; research: boolean; messages?: ReadonlyArray<UIMessage> };

/** None when the person can no longer ask in the workspace. Untraced: it runs in the reply's step, under its spans. */
export const workspaceTurn = Effect.fnUntraced(function* ({ owner, workspaceId, threadId, research, messages }: TurnInput) {
	const workspace = yield* Workspaces.Workspaces.use((workspaces) => workspaces.instructionsFor(owner, workspaceId));
	if (Option.isNone(workspace)) return Option.none<WorkspaceTurn>();
	const store = documentStore(yield* PgClient.PgClient, yield* ObjectStore.ObjectStore);
	const ready = (yield* store.rows(workspaceId)).filter((row): row is typeof row & { source_id: string } => row.status === "ready" && row.source_id !== null);
	const sources = ready.map((row) => ({ name: row.name, pages: row.page_count }));
	const readySourceIds = ready.map((row) => row.source_id).sort();
	const excerpts = research && readySourceIds.length ? yield* excerptsFor({ owner, workspaceId, threadId, messages }, readySourceIds) : "";
	return Option.some<WorkspaceTurn>({ ...workspace.value, sources, excerpts });
});

/** The <workspace_excerpts> block for the latest message. A search that fails or takes too long leaves it out, and the reply goes on. */
const excerptsFor = Effect.fnUntraced(function* ({ owner, workspaceId, threadId, messages }: Omit<TurnInput, "research">, sources: string[]) {
	const loaded = messages ?? (yield* Threads.Threads.use((threads) => threads.load(threadId)));
	const query = latestText(loaded).slice(0, MAX_QUERY);
	if (!query.trim()) return "";
	const rag = yield* Rag.Rag;
	const found = yield* Rag.attempt(() => rag.knowledgeBase(workspaceId).search(query, { sources, deadlineMs: RETRIEVAL_BUDGET_MS })).pipe(
		Effect.timeout(RETRIEVAL_BUDGET_MS + 2_000),
		Effect.catch((error) => Effect.as(Effect.logWarning(`workspace documents: search failed in workspace ${workspaceId}:`, error.message), null)),
	);
	if (!found) return "";
	yield* recordSearch({ id: `workspace-search:${randomUUID()}`, user: owner, threadId }, found.usage);
	return excerptsBlock(found.context.passages.map((passage) => ({ location: `${passage.sourceName}, page ${passage.page}`, content: passage.text })));
});

function latestText(messages: ReadonlyArray<UIMessage>) {
	const latest = [...messages].reverse().find((message) => message.role === "user");
	return (latest?.parts ?? []).flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
}
