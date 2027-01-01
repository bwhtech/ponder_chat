/**
 * Deterministic architectural boundary checks (fast static harness for AI agents & CI).
 *
 * Enforces:
 * 1. Browser/Server boundary: `web/` may never import runtime code from `server/` (only
 *    type-only imports from `#server/app` are allowed). Put shared code in `shared/`.
 * 2. Shared purity: `shared/` must stay runtime-agnostic — no imports from `server/`,
 *    `web/`, `node:*`, `effect`, or `hono`.
 * 3. Server layering: `server/openrouter/` is a leaf provider layer and may never import
 *    from domain modules like `server/memory/`.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const CODE_FILE = /\.(ts|tsx|mts|cts|vue)$/;
const IMPORT_LINE = /^\s*import\s+(type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/gm;
const DYNAMIC_IMPORT = /\bimport\(\s*["']([^"']+)["']\s*\)/g;

const violations: string[] = [];

for (const file of trackedAndNewFiles()) {
	if (!CODE_FILE.test(file)) continue;
	if (!file.startsWith("web/") && !file.startsWith("shared/") && !file.startsWith("server/openrouter/")) continue;
	let source: string;
	try {
		source = readFileSync(file, "utf8");
	} catch {
		continue;
	}

	for (const match of source.matchAll(IMPORT_LINE)) {
		const isTypeOnly = Boolean(match[1]);
		const specifier = match[2] ?? "";
		checkImport(file, specifier, isTypeOnly, lineOf(source, match.index));
	}
	for (const match of source.matchAll(DYNAMIC_IMPORT)) {
		const specifier = match[1] ?? "";
		checkImport(file, specifier, false, lineOf(source, match.index));
	}
}

for (const violation of violations) console.error(violation);
if (violations.length > 0) {
	console.error(`${violations.length} architecture boundary violation(s) found.`);
	process.exit(1);
}

function checkImport(file: string, specifier: string, isTypeOnly: boolean, line: number) {
	if (file.startsWith("web/")) {
		if (specifier.includes("/server/") || specifier.startsWith("server/")) {
			violations.push(`${file}:${line}: web/ cannot import from "${specifier}". Move shared pure helpers into shared/ instead.`);
		}
		if (specifier === "#server/app" && !isTypeOnly) {
			violations.push(`${file}:${line}: "#server/app" must be imported with \`import type\` so no server code reaches the browser.`);
		}
		return;
	}

	if (file.startsWith("shared/")) {
		if (specifier.includes("/server/") || specifier.includes("/web/")) {
			violations.push(`${file}:${line}: shared/ cannot depend on server/ or web/ ("${specifier}").`);
		}
		if (specifier.startsWith("node:") || specifier === "effect" || specifier.startsWith("effect/") || specifier === "hono" || specifier.startsWith("hono/")) {
			violations.push(`${file}:${line}: shared/ must stay runtime-agnostic (found "${specifier}").`);
		}
		return;
	}

	if (file.startsWith("server/openrouter/") && /(?:^|\/)memory(?:\/|$)/.test(specifier)) {
		violations.push(`${file}:${line}: server/openrouter/ is a leaf provider layer and cannot import from server/memory/ ("${specifier}").`);
	}
}

function lineOf(source: string, index: number): number {
	return source.slice(0, index).split("\n").length;
}

function trackedAndNewFiles(): string[] {
	const out = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" });
	return out.split("\n").filter((path) => path !== "");
}
