import { e2e } from "./env.ts";
import { flushServerCoverage } from "./ponder.ts";

/**
 * Flushes the shared Ponder server's V8 coverage once, after every worker has finished
 * and before Playwright stops webServer (e2e/start.ts). Flushing per-worker sent SIGUSR2
 * (synchronous v8.takeCoverage()) into the shared server while other workers were still
 * running tests, freezing active requests past the 10s assertion timeout.
 */
export default async function globalTeardown() {
	await flushServerCoverage({ port: e2e.port });
}
