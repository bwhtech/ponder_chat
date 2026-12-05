import { describe, expect, it } from "vitest";
import { plainSteps, readyAt, stepView } from "./document-log";
import type { LogEntry } from "./documents";

const AT = "2026-11-18T10:00:00.000Z";

function entry(step: LogEntry["step"], detail: LogEntry["detail"] = {}, generation = 1, costUsd: number | null = null): LogEntry {
	return { generation, step, at: AT, detail, costUsd };
}

/** An upload that failed, and a second reading that went well. */
const LOG = [
	entry("uploaded", { size: 2_400_000, mediaType: "application/pdf", pages: 40, by: "ana" }),
	entry("failed", { pages: 40, modelCalls: 3, error: "The daily spend cap is reached." }, 1, 0.01),
	entry("reindexed", { reason: "asked", by: "ana" }, 2),
	entry("ready", { pages: 40, modelCalls: 9 }, 2, 0.04),
];

describe("a document's log for editors", () => {
	it("tells what happened in plain steps, with the reason of a failure and no cost", () => {
		expect(plainSteps(LOG)).toEqual([
			{ step: "uploaded", title: "Uploaded", facts: "PDF, 40 pages", error: null, failed: false },
			{ step: "failed", title: "Could not read it", facts: "", error: "The daily spend cap is reached.", failed: true },
			{ step: "reindexed", title: "Read again", facts: "An editor asked to try again", error: null, failed: false },
			{ step: "ready", title: "Ready", facts: "", error: null, failed: false },
		]);
	});

	it("a failure that kept no words says what it was", () => {
		expect(plainSteps([entry("failed", { reason: "not-sent" })])[0].error).toBe("The document could not be sent for reading.");
		expect(plainSteps([entry("failed", { reason: "source-missing" })])[0].error).toBe("The document is no longer held for reading.");
	});

	it("Ready has a time only when the latest reading ended so", () => {
		expect(readyAt(LOG)).toBe(AT);
		expect(readyAt(LOG.slice(0, 3))).toBeNull();
	});
});

describe("a document's log for admins", () => {
	it("shows the facts of each step, and what the document's model calls cost when a reading ends", () => {
		const views = LOG.map(stepView);
		expect(views.map((view) => [view.title, view.facts, view.cost, view.tone])).toEqual([
			["Uploaded", "2.3 MB · PDF · 40 pages", null, "plain"],
			["Failed", "", "$0.01 in total", "failed"],
			["Read again", "An editor asked to try again", null, "plain"],
			["Ready", "40 pages · 9 model calls", "$0.04 in total", "done"],
		]);
		expect(views[1].error).toBe("The daily spend cap is reached.");
	});
});
