/**
 * Runs `bun lint` in a single pass with:
 * 1. All hard-error rules in `.oxlintrc.json` + `typescript/no-unsafe-type-assertion` (no casts from `any`).
 * 2. Zero-regression AI simplicity & strict-typing ratchet (`severity === "warning"` diagnostics
 *    checked per-file, per-rule against `.ai-lint-baseline.json`). Any new file must have 0
 *    ratcheted violations, and no existing file may increase its count.
 *
 * Flags:
 *   --update-baseline  Shrink `.ai-lint-baseline.json` when violations decrease (never increases).
 *   --init-baseline    Overwrite `.ai-lint-baseline.json` from a full-repo run.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

/** Narrowing assertions on non-`any` types (not casts from `any`). */
const NARROWING = [/ is more narrow than the original type\.$/, / could be instantiated with /];
const UNSAFE_ASSERTION = "typescript(no-unsafe-type-assertion)";
const BASELINE_PATH = ".ai-lint-baseline.json";

const FIX_HINTS: Readonly<Record<string, string>> = {
	"eslint(complexity)": "Flatten branching with early returns, lookup tables, or a discriminated union switch.",
	"eslint(max-depth)": "Use guard clauses / early returns to keep nesting <= 3.",
	"eslint(max-lines)": "Split this file into cohesive, single-responsibility modules (<= 350 LOC).",
	"eslint(max-lines-per-function)": "Extract focused helper functions (<= 75 LOC).",
	"eslint(max-params)": "Group parameters into a single typed options object (<= 4 params).",
	"eslint(no-nested-ternary)": "Replace nested ternaries with an explicit switch or helper function.",
	"typescript(no-non-null-assertion)": "Narrow the value explicitly or model the invariant with a discriminated union instead of `!`.",
	"typescript(no-unnecessary-condition)": "Remove dead branches or tighten the type so illegal states are unrepresentable.",
	"typescript(no-unnecessary-type-assertion)": "Remove the redundant `as` assertion; TypeScript already narrows this type.",
	"typescript(strict-boolean-expressions)": 'Check strings/numbers/booleans explicitly (e.g. `x !== ""`, `n > 0`, `flag === true`).',
	"typescript(no-base-to-string)": "Narrow or format objects explicitly before stringifying.",
	"typescript(restrict-template-expressions)": "Format non-string/number values explicitly before interpolating in template literals.",
};

type Diagnostic = {
	code?: string;
	severity?: "error" | "warning";
	message: string;
	filename: string;
	labels?: { span: { line: number; column: number } }[];
};

type Baseline = Record<string, Record<string, number>>;

const rawArgs = process.argv.slice(2);
const initBaseline = rawArgs.includes("--init-baseline");
const updateBaseline = rawArgs.includes("--update-baseline");
const targets = rawArgs.filter((arg) => arg !== "--init-baseline" && arg !== "--update-baseline");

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

const errors = diagnostics.filter((d) => d.severity !== "warning");
const warnings = diagnostics.filter((d) => d.severity === "warning");

for (const diagnostic of errors) printDiagnostic(diagnostic);

const counts = countByFileAndRule(warnings);
const baseline = loadBaseline();

if (initBaseline) {
	if (targets.length > 0) {
		console.error("--init-baseline must be run on the full repo (no file arguments).");
		process.exit(1);
	}
	writeBaseline(counts);
	console.log(`Wrote ${BASELINE_PATH} (${totalCount(counts)} ratcheted diagnostics across ${Object.keys(counts).length} files).`);
	if (errors.length > 0) process.exit(1);
	process.exit(0);
}

const regressions: { filename: string; code: string; actual: number; allowed: number }[] = [];
for (const [filename, ruleCounts] of Object.entries(counts)) {
	for (const [code, actual] of Object.entries(ruleCounts)) {
		const allowed = baseline[filename]?.[code] ?? 0;
		if (actual > allowed) regressions.push({ filename, code, actual, allowed });
	}
}

if (regressions.length > 0) {
	const regressedKeys = new Set(regressions.map((r) => `${r.filename}\0${r.code}`));
	for (const diagnostic of warnings) {
		const code = diagnostic.code ?? "unknown";
		if (regressedKeys.has(`${diagnostic.filename}\0${code}`)) {
			printDiagnostic(diagnostic);
		}
	}
	console.error("\nAI lint ratchet exceeded (zero-regression policy):");
	for (const { filename, code, actual, allowed } of regressions) {
		const hint = FIX_HINTS[code] ? ` — ${FIX_HINTS[code]}` : "";
		console.error(`  ${filename} [${code}]: ${actual} > baseline ${allowed}${hint}`);
	}
}

if (updateBaseline && regressions.length === 0) {
	const next = tightenBaseline(baseline, counts, targets);
	const before = totalCount(baseline);
	const after = totalCount(next);
	writeBaseline(next);
	console.log(`Tightened ${BASELINE_PATH}: ${before} -> ${after} ratcheted diagnostics.`);
}

if (errors.length > 0 || regressions.length > 0) {
	console.error(`${errors.length} lint error(s), ${regressions.length} ratchet regression(s) found.`);
	process.exit(1);
}

function printDiagnostic({ filename, labels, code, message }: Diagnostic) {
	const { line, column } = labels?.[0]?.span ?? { line: 0, column: 0 };
	console.error(`${filename}:${line}:${column}: ${code ? `[${code}] ` : ""}${message}`);
}

function countByFileAndRule(items: Diagnostic[]): Baseline {
	const result: Baseline = {};
	for (const item of items) {
		const code = item.code ?? "unknown";
		const perFile = (result[item.filename] ??= {});
		perFile[code] = (perFile[code] ?? 0) + 1;
	}
	return result;
}

function loadBaseline(): Baseline {
	if (!existsSync(BASELINE_PATH)) return {};
	const parsed: unknown = JSON.parse(readFileSync(BASELINE_PATH, "utf8"));
	if (typeof parsed !== "object" || parsed === null) return {};
	return parsed as Baseline;
}

function writeBaseline(data: Baseline) {
	const sorted: Baseline = {};
	for (const file of Object.keys(data).sort()) {
		const rules = data[file];
		if (!rules) continue;
		const sortedRules: Record<string, number> = {};
		for (const rule of Object.keys(rules).sort()) {
			const count = rules[rule];
			if (count && count > 0) sortedRules[rule] = count;
		}
		if (Object.keys(sortedRules).length > 0) sorted[file] = sortedRules;
	}
	writeFileSync(BASELINE_PATH, `${JSON.stringify(sorted, null, "\t")}\n`, "utf8");
}

function tightenBaseline(current: Baseline, actual: Baseline, scopedTargets: string[]): Baseline {
	if (scopedTargets.length === 0) return actual;
	const targetSet = new Set(scopedTargets);
	const merged: Baseline = { ...current };
	for (const file of targetSet) {
		const updated = actual[file];
		if (!updated || Object.keys(updated).length === 0) delete merged[file];
		else merged[file] = updated;
	}
	return merged;
}

function totalCount(data: Baseline): number {
	let sum = 0;
	for (const rules of Object.values(data)) {
		for (const count of Object.values(rules)) sum += count;
	}
	return sum;
}

function diagnosticsIn(json: string): Diagnostic[] {
	const output: unknown = JSON.parse(json);
	if (typeof output !== "object" || output === null || !("diagnostics" in output) || !Array.isArray(output.diagnostics)) {
		throw new Error("bun lint JSON output has no diagnostics.");
	}
	return output.diagnostics as Diagnostic[];
}
