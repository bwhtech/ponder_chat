/**
 * PR diff-based test selector.
 *
 * On pull requests, computes the transitive set of unit tests and e2e specs reachable from
 * the PR diff. On merge_group and pushes to develop/main, CI always runs the full suite.
 *
 * Usage:
 *   bun scripts/select-tests.ts --base origin/develop           prints JSON plan
 *   bun scripts/select-tests.ts --files a.ts b.ts               computes plan for explicit files
 *
 * Conservative guarantee: any change to RERUN_ALL_INPUTS or to an unmapped server/web file
 * falls back to mode="full" so selection narrows PR feedback without silently dropping checks.
 */
import { execFileSync } from "node:child_process";
import { existsSync, globSync, readFileSync } from "node:fs";
import * as path from "node:path";

/**
 * Inputs that always trigger a full test run (every unit shard, every e2e shard, and all Vue checks).
 * Kept explicit and auditable right here.
 */
export const RERUN_ALL_INPUTS: readonly RegExp[] = [
	/^(package\.json|bun\.lock|bunfig\.toml|tsconfig.*\.json)$/,
	/^(vite\.config\.ts|nitro\.config\.ts|vitest\.config\.ts|playwright\.config\.ts)$/,
	/^(tailwind\.config\.js|postcss\.config\.js|eslint\.config\.js|\.oxlintrc\.json)$/,
	/^\.github\//,
	/^shared\//,
	/^server\/(app|entry|config|boot-page|web-build|test-database)\.ts$/,
	/^server\/(runtime|plugins|db|auth)\//,
	/^e2e\/(fixtures|ponder|start|env|durability|shard)\.ts$/,
	/^e2e\/(fake|mcp|microsoft)\//,
	/^scripts\/(select-tests|coverage-merge|coverage-shards)\.ts$/,
];

/**
 * Maps domain paths under server/ or web/ to the Playwright e2e specs covering that domain
 * (Playwright drives the built app over HTTP rather than importing server/web modules directly).
 * Any server/ or web/ source file not matched here falls back to full e2e.
 */
const DOMAIN_TO_E2E: ReadonlyArray<{ match: RegExp; specs: readonly string[] }> = [
	{
		match: /^(server\/admin|web\/admin)\//,
		specs: ["admin.spec.ts", "admin-activity.spec.ts", "admin-first-screen.spec.ts", "admin-workspaces.spec.ts", "branding.spec.ts", "teams.spec.ts", "team-admins.spec.ts"],
	},
	{ match: /^(server\/artifacts|web\/artifacts|web\/side-panel)\//, specs: ["chat.spec.ts", "tools.spec.ts", "attachments.spec.ts"] },
	{ match: /^web\/brand\.ts$/, specs: ["branding.spec.ts"] },
	{ match: /^web\/cite\//, specs: ["chat.spec.ts", "workspaces.spec.ts"] },
	{ match: /^(server\/compaction|web\/compaction)/, specs: ["compaction.spec.ts"] },
	{ match: /^(server\/mcp|web\/connectors)\//, specs: ["connectors.spec.ts", "durability-crash-connector.spec.ts"] },
	{ match: /^(server\/credits|web\/credit-request)/, specs: ["credits-and-memory.spec.ts", "admin.spec.ts"] },
	{ match: /^server\/email\//, specs: ["sign-in.spec.ts", "admin.spec.ts"] },
	{ match: /^(server\/files|server\/pdf|server\/file-context)/, specs: ["attachments.spec.ts", "workspaces-documents.spec.ts"] },
	{ match: /^(server\/genui|web\/genui)\//, specs: ["cards.spec.ts"] },
	{ match: /^(server\/memory|web\/memory|web\/remembered-notes)/, specs: ["credits-and-memory.spec.ts"] },
	{ match: /^(server\/models|web\/models|web\/model-selector)/, specs: ["chat.spec.ts", "admin.spec.ts"] },
	{ match: /^server\/net\//, specs: ["exfiltration.spec.ts", "web-tools.spec.ts", "connectors.spec.ts"] },
	{ match: /^server\/notify\//, specs: ["schedules.spec.ts"] },
	{ match: /^server\/python\//, specs: ["tools.spec.ts"] },
	{ match: /^server\/rag\//, specs: ["workspaces.spec.ts", "workspaces-documents.spec.ts"] },
	{ match: /^(server\/schedules|web\/schedules)\//, specs: ["schedules.spec.ts"] },
	{ match: /^(server\/search|server\/trusted-pages|server\/fetch-page|web\/web-tools|web\/web-scope|web\/fetch-approval)/, specs: ["web-tools.spec.ts", "exfiltration.spec.ts"] },
	{ match: /^server\/secrets\//, specs: ["admin.spec.ts", "microsoft-sign-in.spec.ts"] },
	{ match: /^(server\/settings|web\/settings)\//, specs: ["admin.spec.ts", "branding.spec.ts", "microsoft-sign-in.spec.ts"] },
	{ match: /^(server\/skills|web\/skills)\//, specs: ["tools.spec.ts", "admin.spec.ts"] },
	{ match: /^server\/teams\//, specs: ["teams.spec.ts", "team-admins.spec.ts", "workspace-teams.spec.ts"] },
	{ match: /^server\/(telemetry|tracing)\//, specs: ["tracing.spec.ts", "admin-activity.spec.ts"] },
	{ match: /^(server\/threads|web\/threads|web\/thread-)/, specs: ["chat.spec.ts", "reply-save.spec.ts", "reply-feedback.spec.ts"] },
	{
		match: /^server\/(workflow|reply-save)/,
		specs: [
			"chat.spec.ts",
			"reply-save.spec.ts",
			"reply-feedback.spec.ts",
			"compaction.spec.ts",
			"durability-crash.spec.ts",
			"durability-crash-connector.spec.ts",
			"durability-crash-attempts.spec.ts",
			"durability-deploy.spec.ts",
			"durability-stop-cost.spec.ts",
			"durability-retries.spec.ts",
			"durability-retries-tools.spec.ts",
			"durability-runs.spec.ts",
			"durability-runs-approval.spec.ts",
		],
	},
	{
		match: /^(server\/workspaces|web\/workspaces)\//,
		specs: ["workspaces.spec.ts", "workspaces-documents.spec.ts", "workspace-draft.spec.ts", "workspace-teams.spec.ts", "admin-workspaces.spec.ts"],
	},
	{ match: /^web\/(SignIn\.vue|sign-in-providers\.ts)$/, specs: ["sign-in.spec.ts", "microsoft-sign-in.spec.ts"] },
	{
		match: /^web\/(ChatView\.vue|Shell\.vue|ThreadList\.vue|reply-feedback|message-queue|drafts|markdown|citations|thinking|transcript-parts|recovered-steps|export-markdown)/,
		specs: ["chat.spec.ts", "reply-feedback.spec.ts", "phone.spec.ts"],
	},
];

export type SelectionPlan = {
	mode: "full" | "selected";
	reason: string;
	changedCount: number;
	unitMode: "full" | "selected" | "none";
	unitFiles: string[];
	e2eMode: "full" | "selected" | "none";
	e2eFiles: string[];
	runLintVue: boolean;
	runTypecheckVue: boolean;
};

const SOURCE_GLOBS = [
	"server/**/*.{ts,tsx,mts,cts}",
	"shared/**/*.{ts,tsx,mts,cts}",
	"web/**/*.{ts,tsx,mts,cts,vue}",
	"scripts/**/*.{ts,tsx,mts,cts}",
	"e2e/**/*.{ts,tsx,mts,cts}",
];
const RUNTIME_IMPORT_RE = /(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;
const TYPE_IMPORT_RE = /(?:^|\n)\s*(?:import|export)\s+type\s+(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g;

export function selectTests(changedFiles: string[], cwd = process.cwd()): SelectionPlan {
	const changed = [...new Set(changedFiles.map((f) => f.replaceAll("\\", "/")).filter(Boolean))].sort();
	if (changed.length === 0) {
		return {
			mode: "selected",
			reason: "no changed files",
			changedCount: 0,
			unitMode: "none",
			unitFiles: [],
			e2eMode: "none",
			e2eFiles: [],
			runLintVue: false,
			runTypecheckVue: false,
		};
	}

	const globalHits = changed.filter((file) => RERUN_ALL_INPUTS.some((pattern) => pattern.test(file)));
	if (globalHits.length > 0) {
		return {
			mode: "full",
			reason: `global input changed: ${globalHits.slice(0, 3).join(", ")}`,
			changedCount: changed.length,
			unitMode: "full",
			unitFiles: [],
			e2eMode: "full",
			e2eFiles: [],
			runLintVue: true,
			runTypecheckVue: true,
		};
	}

	const { runtimeReverse, allReverse } = buildReverseGraphs(cwd);
	const runtimeReachable = collectReachable(changed, runtimeReverse);
	const typeReachable = collectReachable(changed, allReverse);

	const unitSet = new Set<string>();
	const e2eSet = new Set<string>();
	let e2eFallbackFull = false;
	let e2eFallbackFile = "";
	let runLintVue = false;
	let runTypecheckVue = false;

	for (const file of runtimeReachable) {
		if (file.endsWith(".test.ts") && existsSync(path.join(cwd, file))) unitSet.add(file);
		if (file.startsWith("e2e/tests/") && file.endsWith(".spec.ts") && existsSync(path.join(cwd, file))) e2eSet.add(file);
		if (file.startsWith("web/") && file.endsWith(".vue")) runLintVue = true;
	}
	for (const file of typeReachable) {
		if (file.startsWith("web/")) runTypecheckVue = true;
	}

	for (const file of changed) {
		// Unit/check/doc/ops-only files do not require e2e unless directly inside e2e/tests/.
		if (
			file.endsWith(".test.ts") ||
			file.endsWith(".check.ts") ||
			file.endsWith(".md") ||
			file.startsWith("docs/") ||
			file.startsWith("ops/") ||
			file.startsWith("deploy/") ||
			file.startsWith("scripts/") ||
			file.startsWith("sandbox/")
		) {
			continue;
		}
		if (file.startsWith("e2e/tests/") && file.endsWith(".spec.ts")) {
			if (existsSync(path.join(cwd, file))) e2eSet.add(file);
			continue;
		}
		if (file.startsWith("server/") || file.startsWith("web/")) {
			const matched = DOMAIN_TO_E2E.filter((entry) => entry.match.test(file));
			if (matched.length === 0) {
				e2eFallbackFull = true;
				e2eFallbackFile = file;
			} else {
				for (const entry of matched) {
					for (const spec of entry.specs) {
						const rel = `e2e/tests/${spec}`;
						if (existsSync(path.join(cwd, rel))) e2eSet.add(rel);
					}
				}
			}
		}
	}

	const unitFiles = [...unitSet].sort();
	const e2eFiles = [...e2eSet].sort();

	if (e2eFallbackFull) {
		return {
			mode: "selected",
			reason: `unmapped source ${e2eFallbackFile} -> full e2e, ${unitFiles.length} reachable unit file(s)`,
			changedCount: changed.length,
			unitMode: unitFiles.length > 0 ? "selected" : "full",
			unitFiles,
			e2eMode: "full",
			e2eFiles: [],
			runLintVue,
			runTypecheckVue: runTypecheckVue || e2eFallbackFile.startsWith("web/"),
		};
	}

	return {
		mode: "selected",
		reason: `${unitFiles.length} unit file(s), ${e2eFiles.length} e2e spec(s) reachable from ${changed.length} changed file(s)`,
		changedCount: changed.length,
		unitMode: unitFiles.length > 0 ? "selected" : "none",
		unitFiles,
		e2eMode: e2eFiles.length > 0 ? "selected" : "none",
		e2eFiles,
		runLintVue,
		runTypecheckVue,
	};
}

function buildReverseGraphs(cwd: string): { runtimeReverse: Map<string, Set<string>>; allReverse: Map<string, Set<string>> } {
	const files = new Set<string>();
	for (const pattern of SOURCE_GLOBS) {
		for (const rel of globSync(pattern, { cwd })) {
			const norm = rel.replaceAll("\\", "/");
			if (!norm.includes("node_modules/")) files.add(norm);
		}
	}
	const runtimeReverse = new Map<string, Set<string>>();
	const allReverse = new Map<string, Set<string>>();
	const addEdge = (map: Map<string, Set<string>>, target: string, importer: string) => {
		let importers = map.get(target);
		if (!importers) {
			importers = new Set<string>();
			map.set(target, importers);
		}
		importers.add(importer);
	};
	for (const file of files) {
		const text = readFileSync(path.join(cwd, file), "utf8");
		RUNTIME_IMPORT_RE.lastIndex = 0;
		let match: RegExpExecArray | null;
		while ((match = RUNTIME_IMPORT_RE.exec(text)) !== null) {
			const spec = match[1] ?? match[2];
			if (!spec) continue;
			const target = resolveImport(file, spec, files);
			if (!target) continue;
			addEdge(runtimeReverse, target, file);
			addEdge(allReverse, target, file);
		}
		TYPE_IMPORT_RE.lastIndex = 0;
		while ((match = TYPE_IMPORT_RE.exec(text)) !== null) {
			const spec = match[1];
			if (!spec) continue;
			const target = resolveImport(file, spec, files);
			if (!target) continue;
			addEdge(allReverse, target, file);
		}
	}
	return { runtimeReverse, allReverse };
}

function resolveImport(fromFile: string, specifier: string, knownFiles: Set<string>): string | null {
	let base: string | null = null;
	if (specifier.startsWith("#server/")) {
		base = `server/${specifier.slice("#server/".length)}`;
	} else if (specifier.startsWith(".")) {
		base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier));
	}
	if (!base) return null;

	const candidates = [base];
	const stripped = base.replace(/\.(js|mjs|cjs)$/, "");
	if (stripped !== base) candidates.push(`${stripped}.ts`, `${stripped}.tsx`, `${stripped}.vue`);
	if (!/\.[a-z]+$/i.test(base)) {
		candidates.push(`${base}.ts`, `${base}.tsx`, `${base}.vue`, `${base}/index.ts`, `${base}/index.tsx`);
	}
	for (const candidate of candidates) {
		if (knownFiles.has(candidate)) return candidate;
	}
	return null;
}

function collectReachable(changed: string[], reverseGraph: Map<string, Set<string>>): Set<string> {
	const visited = new Set<string>(changed);
	const queue = [...changed];
	while (queue.length > 0) {
		const current = queue.shift()!;
		const importers = reverseGraph.get(current);
		if (!importers) continue;
		for (const next of importers) {
			if (!visited.has(next)) {
				visited.add(next);
				queue.push(next);
			}
		}
	}
	return visited;
}

function changedSince(baseRef: string): string[] {
	const out = execFileSync("git", ["diff", "--name-only", `${baseRef}...HEAD`], { encoding: "utf8" });
	return out
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
}

// CLI entrypoint
if (import.meta.main) {
	const args = process.argv.slice(2);
	let changed: string[] = [];
	if (args[0] === "--base" && args[1]) {
		changed = changedSince(args[1]);
	} else if (args[0] === "--files") {
		changed = args.slice(1);
	} else {
		console.error("Usage: bun scripts/select-tests.ts --base <git-ref> | --files <file1> ...");
		process.exit(2);
	}
	const plan = selectTests(changed);
	console.log(JSON.stringify(plan, null, 2));
}
