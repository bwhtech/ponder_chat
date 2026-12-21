import { describe, expect, it } from "vitest";
import { selectTests } from "./select-tests.ts";

describe("scripts/select-tests", () => {
	it("triggers a full run when a global rerun-all input changes", () => {
		for (const file of [
			"package.json",
			"bun.lock",
			".github/workflows/ci.yml",
			"shared/genui.ts",
			"scripts/coverage-shards.ts",
			"server/app.ts",
			"server/auth/microsoft.ts",
			"e2e/fixtures.ts",
		]) {
			const plan = selectTests([file]);
			expect(plan.mode, file).toBe("full");
			expect(plan.unitMode, file).toBe("full");
			expect(plan.e2eMode, file).toBe("full");
		}
	});

	it("selects transitive unit tests and matching e2e specs for a domain change", () => {
		const plan = selectTests(["server/schedules/rule.ts"]);
		expect(plan.mode).toBe("selected");
		expect(plan.unitMode).toBe("selected");
		expect(plan.unitFiles).toContain("server/schedules/rule.test.ts");
		expect(plan.unitFiles).toContain("server/schedules/tools.test.ts");
		expect(plan.unitFiles.every((f) => !f.startsWith("web/"))).toBe(true);
		expect(plan.e2eMode).toBe("selected");
		expect(plan.e2eFiles).toEqual(["e2e/tests/schedules.spec.ts"]);
		expect(plan.runLintVue).toBe(false);
	});

	it("follows transitive imports from a helper with no same-named test file", () => {
		const plan = selectTests(["server/compaction/tokens.ts"]);
		expect(plan.mode).toBe("selected");
		expect(plan.unitMode).toBe("selected");
		expect(plan.unitFiles).toContain("server/compaction/compaction.test.ts");
		expect(plan.e2eFiles).toContain("e2e/tests/compaction.spec.ts");
	});

	it("falls back to full e2e for an unmapped server file instead of silently skipping", () => {
		const plan = selectTests(["server/unmapped-feature.ts"]);
		expect(plan.e2eMode).toBe("full");
	});

	it("runs no ponder unit/e2e tests for docs-only changes", () => {
		const plan = selectTests(["README.md"]);
		expect(plan.mode).toBe("selected");
		expect(plan.unitMode).toBe("none");
		expect(plan.e2eMode).toBe("none");
		expect(plan.runLintVue).toBe(false);
		expect(plan.runTypecheckVue).toBe(false);
	});
});
