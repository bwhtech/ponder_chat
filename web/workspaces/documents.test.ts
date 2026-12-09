import { describe, expect, it } from "vitest";
import { failureCause, failureReason, progressPercent, progressText, statusLabel } from "./documents";

describe("a failed document's words", () => {
	it("its row says it could not be read, and Details give the server's own words", () => {
		const error = "handbook.pdf cannot be opened as a PDF.";
		expect(failureReason(error)).toBe("Could not read it");
		expect(failureCause(error)).toBe(error);
		expect(failureCause("  ")).toBeNull();
		expect(failureCause(null)).toBeNull();
	});
});

describe("an Indexing document's progress", () => {
	it("is a percent of what RAG Max reports, kept between 0 and 100", () => {
		expect(progressText({ fraction: 0.456, stage: "Read 12/40 pages" })).toBe("45%");
		expect(progressPercent({ fraction: 1.4, stage: null })).toBe(100);
		expect(progressPercent({ fraction: -1, stage: null })).toBe(0);
		expect(progressText(null)).toBeNull();
	});

	it("goes with the status while it is Indexing, and not after", () => {
		expect(statusLabel({ status: "reading", progress: { fraction: 0.8, stage: "Building the index" } })).toBe("Indexing… 80%");
		expect(statusLabel({ status: "reading", progress: null })).toBe("Indexing…");
		expect(statusLabel({ status: "ready", progress: null })).toBe("Ready");
	});
});
