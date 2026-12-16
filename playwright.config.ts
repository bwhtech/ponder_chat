import { availableParallelism } from "node:os";
import { defineConfig, devices, type ReporterDescription } from "@playwright/test";
import { e2e } from "./e2e/env.ts";

const ciWorkers = Math.max(2, availableParallelism());
const workers = process.env.E2E_WORKERS ? Number(process.env.E2E_WORKERS) : process.env.CI ? ciWorkers : undefined;

const reporters: ReporterDescription[] = process.env.CI ? [["github"], ["html", { open: "never" }]] : [["list"], ["html", { open: "never" }]];
if (process.env.E2E_JSON_REPORT) reporters.push(["json", { outputFile: process.env.E2E_JSON_REPORT }]);

/**
 * The end-to-end tests (e2e/README.md): a real browser on Ponder's build, with a real
 * Postgres and a fake OpenRouter. `npm run e2e` builds Ponder and runs them.
 */
export default defineConfig({
	testDir: "e2e/tests",
	fullyParallel: true,
	forbidOnly: Boolean(process.env.CI),
	// No retries: a test that fails once fails the run, and its trace is kept (retain-on-failure).
	// A test that needs a retry has a bug to find.
	retries: 0,
	workers,
	timeout: 30_000,
	expect: { timeout: 10_000 },
	globalTeardown: "./e2e/global-teardown.ts",
	reporter: reporters,
	use: {
		baseURL: e2e.baseUrl,
		trace: "retain-on-failure",
		screenshot: "only-on-failure",
	},
	projects: [
		{ name: "desktop", use: { ...devices["Desktop Chrome"] }, testIgnore: /phone\.spec/ },
		{ name: "phone", use: { ...devices["Pixel 7"] }, testMatch: /phone\.spec/ },
	],
	// A new database, the fake OpenRouter and Ponder (e2e/start.ts). A server started by
	// hand with `npx tsx e2e/start.ts` is used as it is.
	webServer: {
		command: "bun e2e/start.ts",
		url: `${e2e.baseUrl}/health`,
		wait: { stdout: /Ponder Chat is ready/ },
		reuseExistingServer: !process.env.CI,
		stdout: "pipe",
		timeout: 120_000,
	},
});
