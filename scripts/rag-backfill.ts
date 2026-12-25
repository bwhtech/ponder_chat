// Sends RAG Max every workspace document that it never took: run it once after the move to RAG Max, with the
// app's environment (DATABASE_URL, RAG_URL, RAG_API_KEY) and with the server stopped or running:
//   npx tsx scripts/rag-backfill.ts
// A PDF is read again by RAG Max and shows as Indexing until it is ready. A file of another type fails with the
// reason, as RAG Max reads PDFs only. Safe to run again: a document that RAG Max has is left alone.
import * as Effect from "effect/Effect";
import { runMain } from "../server/runtime/main.ts";
import * as Documents from "../server/workspaces/documents/Documents.ts";
import * as Workspaces from "../server/workspaces/Workspaces.ts";

await runMain(
	Effect.gen(function* () {
		// The columns and tables that the move adds, when the server has not started since.
		yield* Workspaces.Workspaces.use((workspaces) => workspaces.migrate);
		const { sent, notPdf } = yield* Documents.Documents.use((documents) => documents.sendUnsent);
		yield* Effect.log(`Sent ${sent} documents to RAG Max. ${notPdf} are of a type that it does not read, and were marked as failed.`);
	}),
);
