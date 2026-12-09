/**
 * Runs several named commands in parallel and reports every failure at the end.
 *
 *   tsx scripts/run-parallel.ts "web=npm run build:web" "server=npm run build:server"
 *
 * Output from each task is buffered and printed together as it finishes, so concurrent
 * tasks do not interleave lines. Never short-circuits on the first failure: every task
 * runs to completion and all failures are listed together.
 */
import { spawn } from "node:child_process";

type Task = { name: string; command: string };
type Result = { name: string; code: number; ms: number; output: string };

const tasks: Task[] = process.argv.slice(2).map((arg) => {
	const eq = arg.indexOf("=");
	if (eq <= 0) {
		console.error(`run-parallel: expected "name=command", got ${JSON.stringify(arg)}`);
		process.exit(2);
	}
	return { name: arg.slice(0, eq), command: arg.slice(eq + 1) };
});

if (tasks.length === 0) {
	console.error("run-parallel: pass at least one name=command argument.");
	process.exit(2);
}

const startedAll = performance.now();
const results = await Promise.all(tasks.map(runTask));
const totalMs = performance.now() - startedAll;

const failed = results.filter((result) => result.code !== 0);
console.log("");
for (const result of results) {
	const status = result.code === 0 ? "PASS" : `FAIL (exit ${result.code})`;
	console.log(`  [${status}] ${result.name} (${(result.ms / 1000).toFixed(2)}s)`);
}
console.log(`Total wall time: ${(totalMs / 1000).toFixed(2)}s (${results.length - failed.length}/${results.length} passed)`);

if (failed.length > 0) {
	console.error(`\n${failed.length} task(s) failed: ${failed.map((item) => item.name).join(", ")}`);
	process.exit(1);
}

function runTask(task: Task): Promise<Result> {
	return new Promise((resolve) => {
		const started = performance.now();
		const child = spawn(task.command, { shell: true, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
		const chunks: Buffer[] = [];
		child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
		child.stderr.on("data", (chunk: Buffer) => chunks.push(chunk));
		child.on("close", (code) => {
			const ms = performance.now() - started;
			const output = Buffer.concat(chunks).toString("utf8");
			const exitCode = code ?? 1;
			if (exitCode !== 0 || output.trim() !== "") {
				const header = `=== ${task.name} (${exitCode === 0 ? "ok" : `exit ${exitCode}`}, ${(ms / 1000).toFixed(2)}s) ===`;
				if (exitCode === 0) {
					console.log(header);
					if (output.trim() !== "") process.stdout.write(output.endsWith("\n") ? output : `${output}\n`);
				} else {
					console.error(header);
					if (output.trim() !== "") process.stderr.write(output.endsWith("\n") ? output : `${output}\n`);
				}
			}
			resolve({ name: task.name, code: exitCode, ms, output });
		});
	});
}
