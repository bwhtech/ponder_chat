/**
 * write_artifact (schema.ts): the input the model must give, the guidance it reads, and
 * the receipt the tool hands back. Writing needs nothing on the server, so it runs here.
 */
import { describe, expect, it } from "vitest";
import { ARTIFACT_GUIDANCE, artifactTools, WRITE_ARTIFACT, writeArtifactInput } from "./schema.ts";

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

describe("artifactTools", () => {
	it("gives one write_artifact tool, whose receipt names the artifact but not its content", async () => {
		const tools = artifactTools();
		expect(Object.keys(tools)).toEqual([WRITE_ARTIFACT]);
		const writer = tools[WRITE_ARTIFACT];
		expect(writer.description).toMatch(/panel beside the chat/);
		const receipt: unknown = await writer.execute?.(valid, { toolCallId: "call-1", messages: [], context: {} });
		expect(receipt).toEqual({ ok: true, id: "q3-report", kind: "document", title: "Q3 sales report", shown: "The person sees it in the side panel." });
	});

	it("tells the model how each kind is written", () => {
		expect(ARTIFACT_GUIDANCE).toContain(WRITE_ARTIFACT);
		for (const words of ["Markdown", "<section>", "sandboxed frame", "run_python"]) expect(ARTIFACT_GUIDANCE).toContain(words);
	});
});
