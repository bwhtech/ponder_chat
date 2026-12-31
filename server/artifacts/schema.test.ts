/**
 * write_artifact (schema.ts): the input the model must give, the guidance it reads, and
 * the receipt the tool hands back. Writing needs nothing on the server, so it runs here.
 */
import type { UIMessage } from "ai";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";
import { compactionHooks } from "../tools/compaction-hooks.ts";
import { ARTIFACT_GUIDANCE, WRITE_ARTIFACT, writeArtifactInput } from "./schema.ts";
import { writeArtifactTool } from "./tool.ts";

const valid = { id: "q3-report", kind: "document", title: "Q3 sales report", content: "# Q3" } as const;

describe("writeArtifactInput", () => {
	it("takes a kebab-case id, a known kind, a title and the content", () => {
		expect(writeArtifactInput.parse(valid)).toEqual(valid);
		for (const kind of ["document", "slides", "html"]) expect(writeArtifactInput.safeParse({ ...valid, kind }).success).toBe(true);
	});

	it("refuses an id that is not short kebab-case, an unknown kind, and a missing or overlong title", () => {
		for (const id of ["Q3", "q3 report", "", "a".repeat(49), "q3_report"]) expect(writeArtifactInput.safeParse({ ...valid, id }).success, id).toBe(false);
		expect(writeArtifactInput.safeParse({ ...valid, id: "a".repeat(48) }).success).toBe(true);
		expect(writeArtifactInput.safeParse({ ...valid, kind: "pdf" }).success).toBe(false);
		expect(writeArtifactInput.safeParse({ ...valid, title: "" }).success).toBe(false);
		expect(writeArtifactInput.safeParse({ ...valid, title: "t".repeat(121) }).success).toBe(false);
		expect(writeArtifactInput.safeParse({ id: "x", kind: "html", title: "T" }).success).toBe(false);
	});
});

describe("writeArtifactTool", () => {
	it("gives a receipt that names the artifact but not its content", async () => {
		const receipt = await Effect.runPromise(writeArtifactTool.execute!({ input: valid, config: {}, approved: false, owner: "o1", threadId: "t1", toolCallId: "c1" }));
		expect(receipt).toEqual({ ok: true, id: "q3-report", kind: "document", title: "Q3 sales report", shown: "The person sees it in the side panel." });
	});

	it("tells the summarizer what was written, and keeps only the latest version word for word", () => {
		const { compactTranscript, compactSummaryBlocks } = compactionHooks(() => [{ tool: writeArtifactTool }]);
		const text = compactTranscript(WRITE_ARTIFACT, { input: valid, state: "output-available", output: { ok: true }, errorText: undefined }, 2_000);
		expect(text).toBe("Wrote artifact q3-report (document): Q3 sales report");
		const wrote = (content: string): UIMessage => ({
			id: content,
			role: "assistant",
			parts: [{ type: "tool-write_artifact", toolCallId: content, state: "output-available", input: { ...valid, content }, output: { ok: true } }],
		});
		const [block, ...others] = compactSummaryBlocks([wrote("FIRST"), wrote("SECOND")], []);
		expect(others).toEqual([]);
		expect(block).toContain("SECOND");
		expect(block).not.toContain("FIRST");
		// The tail holds a newer version already.
		expect(compactSummaryBlocks([wrote("FIRST")], [wrote("SECOND")])).toEqual([]);
	});

	it("tells the model how each kind is written", () => {
		expect(ARTIFACT_GUIDANCE).toContain(WRITE_ARTIFACT);
		for (const words of ["Markdown", "<section>", "sandboxed frame", "run_python"]) expect(ARTIFACT_GUIDANCE).toContain(words);
	});
});
