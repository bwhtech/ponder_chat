/**
 * What the model reads of the source tools (source-tools.ts, sourceToolSpec): RAG Max's own
 * text, except how to write ask_sources' question, which keeps the person's words and scope.
 */
import { SOURCE_TOOL_SPECS } from "@ragmax/client";
import { assert, describe, it } from "@effect/vitest";
import { SOURCE_TOOL_NAMES, sourceToolSpec } from "./source-tools.ts";

describe("the source tools as the model reads them", () => {
	it("ask_sources asks for the person's question in their own words, with no part they did not ask", () => {
		const spec = sourceToolSpec("ask_sources");
		assert.include(spec.description, "Write `question` in the person's own words and keep its scope");
		assert.include(spec.description, "add no part they did not ask");
		assert.notInclude(spec.description, "one complete question");
		const question = (spec.inputSchema.properties as { question: { type: string; description: string } }).question;
		assert.strictEqual(question.type, "string");
		assert.include(question.description, "in their own words");
		// The rest of RAG Max's schema stays: question is required, and nothing else is allowed.
		assert.deepEqual(spec.inputSchema.required, ["question"]);
		assert.strictEqual(spec.inputSchema.additionalProperties, false);
	});

	it("the other source tools are RAG Max's as they are", () => {
		for (const name of SOURCE_TOOL_NAMES.filter((name) => name !== "ask_sources")) assert.deepEqual(sourceToolSpec(name), SOURCE_TOOL_SPECS[name]);
	});
});
