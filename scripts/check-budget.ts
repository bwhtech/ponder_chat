/**
 * Runs a command and fails if either the command exits non-zero OR its wall-clock
 * duration exceeds the specified budget in seconds.
 *
 *   bun scripts/check-budget.ts <name> <max-seconds> -- <command...>
 */
import { spawnSync } from "node:child_process";

const args = process.argv.slice(2);
const sep = args.indexOf("--");
if (sep < 2 || sep === args.length - 1) {
	console.error("Usage: bun scripts/check-budget.ts <name> <max-seconds> -- <command...>");
	process.exit(2);
}

const [name, budgetRaw] = args.slice(0, sep);
const maxSeconds = Number(budgetRaw);
if (!Number.isFinite(maxSeconds) || maxSeconds <= 0) {
	console.error(`check-budget: invalid budget "${budgetRaw}"`);
	process.exit(2);
}

const [cmd, ...cmdArgs] = args.slice(sep + 1);
const started = performance.now();
const result = spawnSync(cmd, cmdArgs, { stdio: "inherit", env: process.env });
const elapsed = (performance.now() - started) / 1000;

if (result.error) {
	console.error(`[budget] ${name}: failed to spawn "${cmd}": ${result.error.message}`);
	process.exit(1);
}
if ((result.status ?? 1) !== 0) {
	console.error(`[budget] ${name}: command failed (exit ${result.status ?? 1}) after ${elapsed.toFixed(2)}s`);
	process.exit(result.status ?? 1);
}
if (elapsed > maxSeconds) {
	console.error(`[budget] FAIL ${name}: ${elapsed.toFixed(2)}s exceeded ${maxSeconds}s budget`);
	process.exit(1);
}
console.log(`[budget] PASS ${name}: ${elapsed.toFixed(2)}s / ${maxSeconds}s`);
