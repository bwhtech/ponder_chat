import type { UIMessage } from "ai";
import { describe, expect, it, vi } from "vitest";

// The library's own function, without the components beside it, which need a page.
vi.mock("frappe-ui-ai-elements", () => import("../node_modules/frappe-ui-ai-elements/dist/inline-citation/collect.js" as string));

import { replySources, sourceCount } from "./reply-sources";

const reply = (...parts: object[]): UIMessage => ({ id: "m1", role: "assistant", parts: parts as UIMessage["parts"] });
const tool = (name: string, output: object) => ({ type: `tool-${name}`, toolCallId: name, state: "output-available", input: {}, output });
const citation = (page: number, quote: string) => ({ sourceId: "s1", sourceName: "Handbook.pdf", page, quote, valid: true, evidence: "text" });

describe("replySources", () => {
	it("lists the pages the reply links to in its order, then the ones it only found", () => {
		const message = reply(
			tool("web_search", {
				results: [
					{ url: "https://a.example.com/", title: "A" },
					{ url: "https://b.example.com/", title: "B" },
					{ url: "https://c.example.com/", title: "C" },
				],
			}),
			{ type: "text", text: "First [C](https://c.example.com/), then [A](https://a.example.com/)." },
		);
		const sources = replySources(message);
		expect(sources.cited.map(({ title }) => title)).toEqual(["C", "A"]);
		expect(sources.found.map(({ title }) => title)).toEqual(["B"]);
		expect(sourceCount(sources)).toBe(3);
	});

	it("leaves out a page that only the reply's text names", () => {
		expect(sourceCount(replySources(reply({ type: "text", text: "See [this](https://made-up.example.com/)." })))).toBe(0);
	});

	it("lists a document once, with each page of its answers once", () => {
		const { documents } = replySources(
			reply(
				tool("ask_sources", { found: true, claims: [{ citations: [citation(2, "Doors open at 8.")] }] }),
				tool("read_pages", { sourceId: "s1", sourceName: "Handbook.pdf", pages: [{ page: 2 }, { page: 5 }] }),
				{ type: "text", text: "Doors open at 8 (Handbook.pdf, p. 2) and close at 6 (Handbook.pdf, p. 5)." },
			),
		);
		expect(documents.map(({ sourceName }) => sourceName)).toEqual(["Handbook.pdf"]);
		expect(documents[0]!.places.map(({ page, quotes }) => [page, quotes])).toEqual([
			[2, ["Doors open at 8."]],
			[5, []],
		]);
	});
});
