import vue from "@vitejs/plugin-vue";
import { createRequire } from "node:module";
import { defineConfig } from "vitest/config";
import * as compiler from "vue/compiler-sfc";

// As in vite.config.ts: the SFC compiler resolves imported prop types with the TypeScript JS API,
// which TypeScript 7 no longer has, so it gets the 5.x copy that frappe-ui depends on.
const fromFrappeUI = createRequire(new URL("node_modules/frappe-ui/package.json", import.meta.url));
type TypeScriptApi = ReturnType<Parameters<typeof compiler.registerTS>[0]>;
compiler.registerTS(() => {
	const typescript: unknown = fromFrappeUI("typescript");
	return typescript as TypeScriptApi;
});

/**
 * The unit tests (npm run test): the server's, server/**\/*.test.ts, with @effect/vitest,
 * a few of plain web code that needs no browser, web/**\/*.test.ts, and the release packaging's,
 * scripts/**\/*.test.ts. e2e/ is Playwright's.
 * The Vue plugin lets a test mount a .vue component, and lets coverage read the components.
 *
 * Tests that need Postgres run only when TEST_DATABASE_URL is set, and skip otherwise.
 * It is its own variable, not DATABASE_URL, so a shell with Ponder's real database in its
 * environment never runs them there. They make their own rows and tables and delete them.
 * CI runs them in the e2e job, on its Postgres (.github/workflows/ci.yml).
 *
 * Coverage (npm run test:coverage) goes to .coverage/vitest/, or to vitest/ in PONDER_COVERAGE_DIR.
 * Its coverage-final.json has every source file in `include`, run or not, which
 * scripts/coverage-merge.ts takes as the list of files and adds the e2e coverage to.
 */
export default defineConfig({
	plugins: [vue({ compiler })],
	test: {
		include: ["server/**/*.test.ts", "shared/**/*.test.ts", "web/**/*.test.ts", "scripts/**/*.test.ts"],
		environment: "node",
		pool: "threads",
		sequence: { shuffle: { files: true } },
		clearMocks: true,
		restoreMocks: true,
		globalSetup: ["server/test-database.ts"],
		coverage: {
			provider: "v8",
			// Vitest empties this directory when it starts: two runs at once need their own PONDER_COVERAGE_DIR.
			reportsDirectory: `${process.env.PONDER_COVERAGE_DIR ?? ".coverage"}/${process.env.PONDER_VITEST_SUBDIR ?? "vitest"}`,
			reporter: ["json", "json-summary", "text-summary"],
			include: ["server/**/*.ts", "shared/**/*.ts", "web/**/*.ts", "web/**/*.vue"],
			exclude: ["**/*.test.ts", "**/*.check.ts", "**/*.d.ts"],
			// A failed test still writes its coverage, for the merge to read.
			reportOnFailure: true,
		},
	},
});
