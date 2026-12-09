// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { artifactSteps, currentStepText } from "./steps";

describe("web/artifacts/steps", () => {
	it("returns no steps for html artifacts", () => {
		expect(artifactSteps("html", "<h1>App</h1>", false)).toEqual([]);
		expect(artifactSteps("html", "<h1>App</h1>", true)).toEqual([]);
	});

	it("tracks look setup and slides while streaming and when finished", () => {
		const partialStyle = "<style>body { color: #111; }";
		expect(artifactSteps("slides", partialStyle, false)).toEqual([
			{ key: "look", label: "Set up the look", done: false },
		]);

		const streaming = [
			"<style>h1{color:red}</style>",
			"<section><h1>Q1 &amp; <em>Growth</em></h1></section>",
			"<section><h2>Revenue *Plan* `2026`</h2",
		].join("");
		expect(artifactSteps("slides", streaming, false)).toEqual([
			{ key: "look", label: "Set up the look", done: true },
			{ key: "slide-1", label: "Slide 1 · Q1 & Growth", done: true },
			{ key: "slide-2", label: "Slide 2 · Revenue Plan 2026", done: false },
		]);

		expect(artifactSteps("slides", streaming, true)).toEqual([
			{ key: "look", label: "Set up the look", done: true },
			{ key: "slide-1", label: "Slide 1 · Q1 & Growth", done: true },
			{ key: "slide-2", label: "Slide 2 · Revenue Plan 2026", done: true },
		]);
	});

	it("omits the look step when style appears after the first slide and handles slides without headings", () => {
		const html = "<section><p>No heading here</p></section><style>p{}</style><section><h3>  Sub\nHeading  </h3>";
		expect(artifactSteps("slides", html, false)).toEqual([
			{ key: "slide-1", label: "Slide 1", done: true },
			{ key: "slide-2", label: "Slide 2 · Sub Heading", done: false },
		]);
	});

	it("extracts document steps from level 1-3 markdown headings", () => {
		const md = [
			"# *Intro* Section",
			"Body text",
			"## `Details` & _Notes_",
			"#### Ignored deeper heading",
			"#NotAHeading",
			"###\tFinal Summary",
		].join("\n");

		expect(artifactSteps("document", md, false)).toEqual([
			{ key: "section-0", label: "Intro Section", done: true },
			{ key: "section-1", label: "Details & Notes", done: true },
			{ key: "section-2", label: "Final Summary", done: false },
		]);

		expect(artifactSteps("document", md, true)).toEqual([
			{ key: "section-0", label: "Intro Section", done: true },
			{ key: "section-1", label: "Details & Notes", done: true },
			{ key: "section-2", label: "Final Summary", done: true },
		]);
	});

	it("formats currentStepText for each artifact kind and state", () => {
		expect(currentStepText("document", [])).toBe("Writing document…");
		expect(currentStepText("slides", [])).toBe("Writing slides…");
		expect(currentStepText("html", [])).toBe("Writing page…");

		expect(currentStepText("slides", [{ key: "look", label: "Set up the look", done: true }])).toBe("Writing slides…");
		expect(currentStepText("slides", [{ key: "look", label: "Set up the look", done: false }])).toBe("Setting up the look…");
		expect(currentStepText("slides", [{ key: "slide-4", label: "Slide 4 · Metrics", done: false }])).toBe("Writing slide 4…");
		expect(currentStepText("slides", [{ key: "slide-2", label: "Slide 2", done: false }])).toBe("Writing slide 2…");
		expect(currentStepText("document", [{ key: "section-0", label: "Overview", done: false }])).toBe("Writing “Overview”…");
	});
});
