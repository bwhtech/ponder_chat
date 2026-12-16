/**
 * Runs `bun lint` in a single pass with both `.oxlintrc.json` rules AND
 * `typescript/no-unsafe-type-assertion` (replacing both `oxlint` and the second
 * `scripts/no-any-casts.ts` pass).
 *
 * Narrowing assertions on non-`any` types are allowed (matching `scripts/no-any-casts.ts`
 * and `eslint.config.js`); every other diagnostic — including any cast from `any` and every
 * rule in `.oxlintrc.json` — fails the check.
 */
import { spawnSync } from "node:child_process";

/** Narrowing assertions on non-`any` types (not casts from `any`). */
const NARROWING = [/ is more narrow than the original type\.$/, / could be instantiated with /];
const UNSAFE_ASSERTION = "typescript(no-unsafe-type-assertion)";

type Diagnostic = {
	code?: string;
	message: string;
	filename: string;
	labels?: { span: { line: number; column: number } }[];
};

const targets = process.argv.slice(2);
const args = ["lint", "--no-script", "--type-aware", "-D", "typescript/no-unsafe-type-assertion", "--ignore-pattern", ".claude/**", "-f", "json", ...targets];

const run = spawnSync("bun", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
if (run.error || !run.stdout.trimStart().startsWith("{")) {
	console.error(run.error ?? run.stderr);
	process.exit(1);
}

const diagnostics = diagnosticsIn(run.stdout).filter((diagnostic) => {
	// sandbox/pyodide is a Deno program whose types cannot be resolved by TS7.
	if (diagnostic.code === UNSAFE_ASSERTION && diagnostic.filename.startsWith("sandbox/pyodide/")) return false;
	if (diagnostic.code === UNSAFE_ASSERTION && NARROWING.some((pattern) => pattern.test(diagnostic.message))) return false;
	return true;
});

for (const { filename, labels, code, message } of diagnostics) {
	const { line, column } = labels?.[0]?.span ?? { line: 0, column: 0 };
	console.error(`${filename}:${line}:${column}: ${code ? `[${code}] ` : ""}${message}`);
}

if (diagnostics.length > 0) {
	console.error(`${diagnostics.length} lint error(s) found.`);
	process.exit(1);
}

function diagnosticsIn(json: string): Diagnostic[] {
	const output: unknown = JSON.parse(json);
	if (typeof output !== "object" || output === null || !("diagnostics" in output) || !Array.isArray(output.diagnostics)) {
		throw new Error("bun lint JSON output has no diagnostics.");
	}
	return output.diagnostics as Diagnostic[];
}
