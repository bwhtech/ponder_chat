/**
 * One coverage figure for Ponder's own code, from the unit tests and the end-to-end tests together
 * (npm run coverage:merge). It reads, in .coverage/ (or PONDER_COVERAGE_DIR):
 *
 * - vitest/coverage-final.json (npm run test:coverage): Istanbul coverage of every file in
 *   vitest.config.ts's `include`, run or not. Its statements, functions and branches are the
 *   list that every figure here counts, so the files that no test runs count too.
 * - e2e-browser/*.json (npm run e2e:coverage, e2e/fixtures.ts): the V8 coverage of the chat's and
 *   admin's built scripts in Chromium. Their code is read from dist/, with the .map files that
 *   npm run build:coverage writes beside it.
 * - e2e-server/*.json (e2e/ponder.ts): the V8 coverage that Node wrote for the server, .output/server/,
 *   with the .map files of that build.
 * - checks/*.json, if there: V8 coverage that Node wrote (NODE_V8_COVERAGE) for any other run, such as
 *   `npx tsx server/x.check.ts`. Its source maps come from the file itself.
 *
 * Each V8 count is added to the Istanbul list where it belongs: for each statement, function and
 * branch, the source map gives the place in the built code that came from it, and V8's innermost
 * range there gives how often it ran. Code that the build left out has no place in the built code,
 * so it gets nothing, and is not taken as covered.
 *
 * Writes merged/summary.json (totals, each file, and the files with the most uncovered lines),
 * merged/coverage-final.json (the merged Istanbul coverage) and merged/index.html, and prints a table.
 */
import { appendFileSync, existsSync, globSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { CoverageReport } from "monocart-coverage-reports";
import { parseAst } from "vite";
import { parse as parseSfc } from "vue/compiler-sfc";

const SOURCES = ["server/**/*.ts", "shared/**/*.ts", "web/**/*.ts", "web/**/*.vue"];
const NOT_SOURCES = /\.(test|check|d)\.ts$/;
const TOP_UNCOVERED = 50;

const cwd = process.cwd();
const root = path.resolve(process.env.PONDER_COVERAGE_DIR ?? ".coverage");
const out = path.join(root, "merged");

// ---------------------------------------------------------------------------------------------
// Istanbul's format, as Vitest writes it.

type Position = { line?: number; column?: number | null };
type Location = { start: Position; end: Position };
type FileCoverage = {
	path: string;
	statementMap: Record<string, Location>;
	fnMap: Record<string, { name: string; decl: Location; loc: Location; line: number }>;
	branchMap: Record<string, { loc: Location; type: string; locations: Location[]; line: number }>;
	s: Record<string, number>;
	f: Record<string, number>;
	b: Record<string, number[]>;
};
type CoverageMap = Record<string, FileCoverage>;

// V8's format: Chromium's (page.coverage) and Node's (NODE_V8_COVERAGE).
type V8Range = { startOffset: number; endOffset: number; count: number };
type V8Script = { url: string; functions: { ranges: V8Range[] }[] };
type NodeCoverageFile = { result: V8Script[]; "source-map-cache"?: Record<string, { lineLengths?: number[]; data?: SourceMap; url?: string }> };
type SourceMap = { sources: (string | null)[]; sourcesContent?: (string | null)[]; sourceRoot?: string; mappings: string };

type Metric = { covered: number; total: number };
type Metrics = { lines: Metric; statements: Metric; branches: Metric; functions: Metric };

// ---------------------------------------------------------------------------------------------

const vitestFiles = globSync("*vitest*/coverage-final.json", { cwd: root }).sort().map((rel) => path.join(root, rel));
if (vitestFiles.length === 0) {
	console.error(`coverage-merge: no ${path.relative(cwd, path.join(root, "vitest", "coverage-final.json"))}. Run bun run test:coverage first.`);
	process.exit(1);
}
const istanbul = mergeIstanbul(vitestFiles.map((file) => readJson<CoverageMap>(file)));
const sources = globSync(SOURCES, { cwd }).filter((file) => !NOT_SOURCES.test(file)).sort();
const byFile = new Map<string, FileCoverage>();
for (const coverage of Object.values(istanbul)) byFile.set(path.relative(cwd, coverage.path), coverage);
const missing = sources.filter((file) => !byFile.has(file));
if (missing.length > 0) console.warn(`coverage-merge: ${missing.length} source file(s) not in Vitest's coverage, so not counted: ${missing.join(", ")}`);

function mergeIstanbul(maps: CoverageMap[]): CoverageMap {
	const merged: CoverageMap = {};
	for (const map of maps) {
		for (const [key, entry] of Object.entries(map)) {
			const existing = merged[key];
			if (!existing) {
				merged[key] = entry;
				continue;
			}
			for (const [id, count] of Object.entries(entry.s)) existing.s[id] = (existing.s[id] ?? 0) + count;
			for (const [id, count] of Object.entries(entry.f)) existing.f[id] = (existing.f[id] ?? 0) + count;
			for (const [id, counts] of Object.entries(entry.b)) {
				const target = existing.b[id];
				if (!target) existing.b[id] = [...counts];
				else for (let i = 0; i < counts.length; i++) target[i] = (target[i] ?? 0) + (counts[i] ?? 0);
			}
		}
	}
	return merged;
}

const probes = new Map<string, FileProbes>();
const inputs = { vitest: 1, e2eBrowser: 0, e2eServer: 0, checks: 0 };
/** For each file, which of the e2e inputs ran some of it. */
const reached = new Map<string, Set<string>>();
const skipped = new Map<string, number>();

// ---------------------------------------------------------------------------------------------
// Reading the V8 coverage.

/** A built script that a page ran: its code is in dist/ under the same path, its map beside it. */
function addBrowserScript(script: V8Script) {
	const built = path.join(cwd, "dist", new URL(script.url).pathname);
	const map = `${built}.map`;
	if (!existsSync(built)) return skip("built script not in dist/: built again since the e2e run?");
	// Vite's own helpers, such as preload-helper, have no map, and none of our code.
	if (!existsSync(map)) return;
	addScript(script, built, () => readFileSync(built, "utf8"), () => readJson<SourceMap>(map), path.dirname(map), "e2e-browser");
}

/** The scripts that Node ran: the server's build, or code that Node had a source map for. */
function addNodeCoverage(coverage: NodeCoverageFile, from: string) {
	const cache = coverage["source-map-cache"] ?? {};
	for (const script of coverage.result) {
		if (!script.url.startsWith("file:")) continue;
		const file = fileURLToPath(script.url);
		if (file.includes(`${path.sep}node_modules${path.sep}`)) continue;
		const cached = cache[script.url];
		if (cached?.data && cached.lineLengths) {
			const { data, lineLengths } = cached;
			const mapUrl = cached.url && !cached.url.startsWith("data:") ? cached.url : script.url;
			const mapDir = mapUrl.startsWith("file:") ? path.dirname(fileURLToPath(mapUrl)) : path.dirname(file);
			addScript(script, `${script.url}#${from}`, () => lineLengths.map((length) => "x".repeat(length)).join("\n"), () => data, mapDir, from);
		} else if (file.startsWith(path.join(cwd, ".output")) && existsSync(file) && existsSync(`${file}.map`)) {
			addScript(script, file, () => readFileSync(file, "utf8"), () => readJson<SourceMap>(`${file}.map`), path.dirname(file), from);
		}
	}
}

/** Adds one script's counts to the Istanbul list of each of our files in its source map. */
function addScript(script: V8Script, key: string, code: () => string, map: () => SourceMap, mapDir: string, from: string) {
	let probed = probes.get(key);
	if (!probed) {
		probed = probeScript(code(), map(), mapDir);
		probes.set(key, probed);
	}
	if (probed.size === 0) return;
	const counts = countsAt(script, probed);
	for (const [file, items] of probed) {
		const coverage = byFile.get(file)!;
		let any = false;
		for (const item of items) {
			const count = item.kind === "else" ? elseCount(counts, item) : counts.get(item.offset);
			if (count === undefined || count <= 0) continue;
			any = true;
			if (item.kind === "s") coverage.s[item.id] += count;
			else if (item.kind === "f") coverage.f[item.id] += count;
			else coverage.b[item.id]![item.arm!] += count;
		}
		if (any) (reached.get(file) ?? reached.set(file, new Set()).get(file)!).add(from);
	}
}

function elseCount(counts: Map<number, number>, item: Probe) {
	const ran = counts.get(item.offset);
	const then = counts.get(item.thenOffset!);
	if (ran === undefined || then === undefined) return undefined;
	return Math.max(0, ran - then);
}

/** How often the code at each offset ran: the count of V8's innermost range around it. */
function countsAt(script: V8Script, probed: FileProbes) {
	const offsets = new Set<number>();
	for (const items of probed.values()) {
		for (const item of items) {
			offsets.add(item.offset);
			if (item.thenOffset !== undefined) offsets.add(item.thenOffset);
		}
	}
	const sorted = [...offsets].sort((a, b) => a - b);
	const ranges = script.functions.flatMap((fn) => fn.ranges).sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);
	const counts = new Map<number, number>();
	const open: V8Range[] = [];
	let next = 0;
	for (const offset of sorted) {
		while (next < ranges.length && ranges[next]!.startOffset <= offset) {
			const range = ranges[next++]!;
			while (open.length > 0 && open.at(-1)!.endOffset <= range.startOffset) open.pop();
			open.push(range);
		}
		while (open.length > 0 && open.at(-1)!.endOffset <= offset) open.pop();
		if (open.length > 0) counts.set(offset, open.at(-1)!.count);
	}
	return counts;
}

function skip(reason: string) {
	skipped.set(reason, (skipped.get(reason) ?? 0) + 1);
}

// ---------------------------------------------------------------------------------------------
// From our files' statements, functions and branches to places in a built script.

/**
 * Where V8 counts an item, in the built code: `offset`, the first place the source map gives
 * inside the item's own text. An `if`'s missing else has two: where the `if` is, and its body.
 */
type Probe = { kind: "s" | "f" | "b" | "else"; id: string; arm?: number; offset: number; thenOffset?: number };
type FileProbes = Map<string, Probe[]>;
/** An item's text in its source file, by offset, and for a branch arm the arm. */
type Span = { kind: "s" | "f" | "b" | "else"; id: string; arm?: number; start: number; end: number; thenStart?: number; thenEnd?: number };

const spansByFile = new Map<string, Span[] | undefined>();

function probeScript(code: string, map: SourceMap, mapDir: string): FileProbes {
	const generatedLines = lineStarts(code);
	const result: FileProbes = new Map();
	const mappings = decodeMappings(map.mappings);
	map.sources.forEach((source, index) => {
		if (source === null) return;
		const file = path.relative(cwd, sourcePath(source, map.sourceRoot, mapDir));
		const coverage = byFile.get(file);
		if (!coverage) return;
		const text = readFileSync(file, "utf8");
		const content = map.sourcesContent?.[index];
		if (typeof content === "string" && content !== text) return skip(`source map's copy of ${file} differs from the file`);
		const spans = spansOf(file, coverage, text);
		if (!spans) return;
		const originalLines = lineStarts(text);
		// Each place the map gives in this file, by its offset in the file, and where it is in the built code.
		const places: [number, number][] = [];
		for (const [generatedLine, segments] of mappings.entries()) {
			for (const segment of segments) {
				if (segment[1] !== index || segment.length < 4) continue;
				const original = (originalLines[segment[2]!] ?? Infinity) + segment[3]!;
				const generated = (generatedLines[generatedLine] ?? Infinity) + segment[0];
				if (Number.isFinite(original) && Number.isFinite(generated)) places.push([original, generated]);
			}
		}
		if (places.length === 0) return;
		places.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
		const firstIn = (start: number, end: number) => {
			let low = 0;
			let high = places.length;
			while (low < high) {
				const middle = (low + high) >> 1;
				if (places[middle]![0] < start) low = middle + 1;
				else high = middle;
			}
			const place = places[low];
			return place && place[0] <= end ? place[1] : undefined;
		};
		const items: Probe[] = [];
		for (const span of spans) {
			const offset = firstIn(span.start, span.end);
			if (offset === undefined) continue;
			if (span.kind === "else") {
				const thenOffset = firstIn(span.thenStart!, span.thenEnd!);
				if (thenOffset !== undefined) items.push({ kind: "else", id: span.id, arm: span.arm, offset, thenOffset });
			} else {
				items.push({ kind: span.kind, id: span.id, arm: span.arm, offset });
			}
		}
		if (items.length > 0) result.set(file, [...(result.get(file) ?? []), ...items]);
	});
	return result;
}

/** The text of each statement, function and branch arm of a file, by offset. */
function spansOf(file: string, coverage: FileCoverage, text: string) {
	if (spansByFile.has(file)) return spansByFile.get(file);
	const lines = lineStarts(text);
	const offsetOf = (position: Position, end: boolean) => {
		if (position.line === undefined) return undefined;
		const lineStart = lines[position.line - 1];
		if (lineStart === undefined) return undefined;
		// Istanbul's end column is null for "the end of the line".
		if (position.column === null || position.column === undefined) return end ? (lines[position.line] ?? text.length + 1) - 1 : lineStart;
		return lineStart + position.column;
	};
	const span = (location: Location) => {
		const start = offsetOf(location.start, false);
		const end = offsetOf(location.end, true);
		return start === undefined || end === undefined ? undefined : { start, end: Math.max(start, end) };
	};
	const ifs = ifStatements(file, text);
	const spans: Span[] = [];
	for (const [id, location] of Object.entries(coverage.statementMap)) {
		const at = span(location);
		if (at) spans.push({ kind: "s", id, ...at });
	}
	for (const [id, fn] of Object.entries(coverage.fnMap)) {
		const at = span(fn.loc);
		if (at) spans.push({ kind: "f", id, ...at });
	}
	for (const [id, branch] of Object.entries(coverage.branchMap)) {
		if (branch.type === "if") {
			// Istanbul gives the whole `if` for both arms: V8 counts its body and its else, which the AST has.
			const at = span(branch.loc);
			const statement = at && ifs.get(at.start);
			if (!at || !statement) continue;
			spans.push({ kind: "b", id, arm: 0, start: statement.consequent.start, end: statement.consequent.end });
			if (statement.alternate) spans.push({ kind: "b", id, arm: 1, start: statement.alternate.start, end: statement.alternate.end });
			else spans.push({ kind: "else", id, arm: 1, start: at.start, end: at.end, thenStart: statement.consequent.start, thenEnd: statement.consequent.end });
			continue;
		}
		branch.locations.forEach((location, arm) => {
			const at = span(location);
			// An arm with no text of its own has no place of its own in V8's counts.
			if (at && at.end > at.start) spans.push({ kind: "b", id, arm, ...at });
		});
	}
	spansByFile.set(file, spans);
	return spans;
}

type Node = { type: string; start: number; end: number; [key: string]: unknown };
type IfStatement = { consequent: Node; alternate: Node | null };

/** Each `if` statement of the file's script, by where it starts, from its AST. A .vue file's are in its <script> blocks. */
function ifStatements(file: string, text: string) {
	const found = new Map<number, IfStatement>();
	const blocks: { content: string; offset: number; lang: string }[] = [];
	if (file.endsWith(".vue")) {
		const { descriptor } = parseSfc(text, { filename: file });
		for (const block of [descriptor.script, descriptor.scriptSetup]) {
			if (block) blocks.push({ content: block.content, offset: block.loc.start.offset, lang: block.lang ?? "js" });
		}
	} else {
		blocks.push({ content: text, offset: 0, lang: "ts" });
	}
	for (const block of blocks) {
		let program: unknown;
		try {
			program = parseAst(block.content, { lang: block.lang === "ts" ? "ts" : "js" });
		} catch {
			skip(`could not parse ${file} to find its if statements`);
			continue;
		}
		const shift = (node: Node): Node => ({ ...node, start: node.start + block.offset, end: node.end + block.offset });
		walk(program, (node) => {
			if (node.type !== "IfStatement" || !isNode(node.consequent)) return;
			found.set(node.start + block.offset, { consequent: shift(node.consequent), alternate: isNode(node.alternate) ? shift(node.alternate) : null });
		});
	}
	return found;
}

function walk(value: unknown, visit: (node: Node) => void) {
	if (Array.isArray(value)) {
		for (const item of value) walk(item, visit);
		return;
	}
	if (!isNode(value)) return;
	visit(value);
	for (const child of Object.values(value)) if (typeof child === "object" && child !== null) walk(child, visit);
}

function isNode(value: unknown): value is Node {
	return typeof value === "object" && value !== null && "type" in value && typeof value.type === "string" && "start" in value && typeof value.start === "number";
}

function sourcePath(source: string, sourceRoot: string | undefined, mapDir: string) {
	const joined = sourceRoot ? `${sourceRoot.replace(/\/$/, "")}/${source}` : source;
	if (joined.startsWith("file:")) return fileURLToPath(joined);
	return path.resolve(mapDir, joined);
}

/** Where each line starts, by offset. */
function lineStarts(text: string) {
	const starts = [0];
	for (let index = text.indexOf("\n"); index !== -1; index = text.indexOf("\n", index + 1)) starts.push(index + 1);
	return starts;
}

/** A source map's mappings: for each built line, its segments [column, source, line, column], each absolute. */
function decodeMappings(mappings: string) {
	const lines: number[][][] = [];
	let source = 0;
	let originalLine = 0;
	let originalColumn = 0;
	for (const text of mappings.split(";")) {
		const segments: number[][] = [];
		let column = 0;
		for (const encoded of text.split(",")) {
			if (!encoded) continue;
			const values = decodeVlq(encoded);
			column += values[0]!;
			if (values.length >= 4) {
				source += values[1]!;
				originalLine += values[2]!;
				originalColumn += values[3]!;
				segments.push([column, source, originalLine, originalColumn]);
			} else {
				segments.push([column]);
			}
		}
		lines.push(segments);
	}
	return lines;
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function decodeVlq(encoded: string) {
	const values: number[] = [];
	let value = 0;
	let shift = 0;
	for (const character of encoded) {
		const digit = BASE64.indexOf(character);
		value += (digit & 31) << shift;
		if (digit & 32) {
			shift += 5;
		} else {
			values.push(value & 1 ? -(value >>> 1) : value >>> 1);
			value = 0;
			shift = 0;
		}
	}
	return values;
}

// ---------------------------------------------------------------------------------------------
// The figures.

function metricsOf(coverage: FileCoverage): Metrics {
	const lines = new Map<number, number>();
	for (const [id, location] of Object.entries(coverage.statementMap)) {
		const line = location.start.line;
		if (line === undefined) continue;
		lines.set(line, Math.max(lines.get(line) ?? 0, coverage.s[id] ?? 0));
	}
	const branches = Object.values(coverage.b).flat();
	return {
		lines: metric([...lines.values()]),
		statements: metric(Object.values(coverage.s)),
		branches: metric(branches),
		functions: metric(Object.values(coverage.f)),
	};
}

function metric(counts: number[]): Metric {
	return { covered: counts.filter((count) => count > 0).length, total: counts.length };
}

function add(into: Metrics, from: Metrics) {
	for (const key of ["lines", "statements", "branches", "functions"] as const) {
		into[key].covered += from[key].covered;
		into[key].total += from[key].total;
	}
}

const empty = (): Metrics => ({ lines: { covered: 0, total: 0 }, statements: { covered: 0, total: 0 }, branches: { covered: 0, total: 0 }, functions: { covered: 0, total: 0 } });
const pct = ({ covered, total }: Metric) => (total === 0 ? 100 : Math.floor((covered / total) * 10000) / 100);
const withPct = (metrics: Metrics) => Object.fromEntries(Object.entries(metrics).map(([key, value]) => [key, { ...value, pct: pct(value) }]));

const GROUPS = [
	{ name: "server/ .ts", test: (file: string) => file.startsWith("server/") },
	{ name: "shared/ .ts", test: (file: string) => file.startsWith("shared/") },
	{ name: "web/ .ts", test: (file: string) => file.startsWith("web/") && file.endsWith(".ts") },
	{ name: "web/ .vue", test: (file: string) => file.startsWith("web/") && file.endsWith(".vue") },
];

function summarise() {
	const total = empty();
	const groups = GROUPS.map((group) => ({ name: group.name, files: 0, metrics: empty() }));
	const files: Record<string, { lines: Metric; statements: Metric; branches: Metric; functions: Metric; e2e: string[] }> = {};
	for (const file of sources) {
		const coverage = byFile.get(file);
		if (!coverage) continue;
		const metrics = metricsOf(coverage);
		add(total, metrics);
		GROUPS.forEach((group, index) => {
			if (!group.test(file)) return;
			groups[index]!.files++;
			add(groups[index]!.metrics, metrics);
		});
		files[file] = { ...metrics, e2e: [...(reached.get(file) ?? [])].sort() };
	}
	const topUncovered = Object.entries(files)
		.map(([file, metrics]) => ({ file, uncoveredLines: metrics.lines.total - metrics.lines.covered, lines: metrics.lines }))
		.filter((file) => file.uncoveredLines > 0)
		.sort((a, b) => b.uncoveredLines - a.uncoveredLines || a.file.localeCompare(b.file))
		.slice(0, TOP_UNCOVERED);
	return {
		generatedAt: new Date().toISOString(),
		inputs,
		files: { counted: Object.keys(files).length, expected: sources.length, missing, reachedByE2e: reached.size },
		total: withPct(total),
		groups: Object.fromEntries(groups.map((group) => [group.name, { files: group.files, ...withPct(group.metrics) }])),
		topUncovered,
		perFile: files,
	};
}

function printTable() {
	const cell = (value: { covered: number; total: number; pct: number } | undefined) => (value ? `${value.pct.toFixed(2).padStart(6)}% ${`${value.covered}/${value.total}`.padStart(13)}` : "");
	const columns = ["lines", "statements", "branches", "functions"];
	const header = `${"".padEnd(14)}${"files".padStart(6)}  ${columns.map((column) => column.padEnd(22)).join(" ")}`;
	const row = (name: string, files: number, metrics: Record<string, { covered: number; total: number; pct: number }>) =>
		`${name.padEnd(14)}${String(files).padStart(6)}  ${columns.map((column) => cell(metrics[column]).padEnd(22)).join(" ")}`;
	console.log(`\nCoverage: Vitest + e2e browser (${inputs.e2eBrowser} files) + e2e server (${inputs.e2eServer} files) + checks (${inputs.checks} files)`);
	console.log(header);
	console.log(row("Overall", report.files.counted, report.total));
	for (const [name, { files, ...metrics }] of Object.entries(report.groups)) console.log(row(name, files, metrics));
	console.log(`\nMost uncovered lines:`);
	for (const file of report.topUncovered.slice(0, 15)) console.log(`  ${String(file.uncoveredLines).padStart(5)}  ${file.file}`);
	console.log(`\n${path.relative(cwd, path.join(out, "summary.json"))}, ${path.relative(cwd, path.join(out, "index.html"))}`);
}

async function writeHtml() {
	const html = new CoverageReport({ name: "Ponder Chat coverage", outputDir: out, reports: [["html", { subdir: "." }]], logging: "error" });
	await html.add(istanbul);
	await html.generate();
}

// ---------------------------------------------------------------------------------------------

function jsonFiles(directory: string) {
	const full = path.join(root, directory);
	if (!existsSync(full)) return [];
	return readdirSync(full)
		.filter((name) => name.endsWith(".json"))
		.sort()
		.map((name) => path.join(full, name));
}

/** A JSON file of the given shape: these are this script's own inputs, written by the tools above. */
function readJson<T>(file: string): T {
	const value: unknown = JSON.parse(readFileSync(file, "utf8"));
	return value as T;
}

// ---------------------------------------------------------------------------------------------

for (const file of jsonFiles("e2e-browser")) {
	inputs.e2eBrowser++;
	for (const script of readJson<V8Script[]>(file)) addBrowserScript(script);
}
for (const file of jsonFiles("e2e-server")) {
	inputs.e2eServer++;
	addNodeCoverage(readJson<NodeCoverageFile>(file), "e2e-server");
}
for (const file of jsonFiles("checks")) {
	inputs.checks++;
	addNodeCoverage(readJson<NodeCoverageFile>(file), "checks");
}
for (const [reason, count] of skipped) console.warn(`coverage-merge: skipped ${count} time(s): ${reason}`);

const report = summarise();
mkdirSync(out, { recursive: true });
await writeHtml();
writeFileSync(path.join(out, "coverage-final.json"), JSON.stringify(istanbul));
writeFileSync(path.join(out, "summary.json"), `${JSON.stringify(report, null, "\t")}\n`);
printTable();
writeGitHubSummary();
checkThresholds();

function writeGitHubSummary() {
	const summaryPath = process.env.GITHUB_STEP_SUMMARY;
	if (!summaryPath) return;
	const fmt = (m: { covered: number; total: number; pct: number } | undefined) => (m ? `${m.pct.toFixed(2)}% (${m.covered}/${m.total})` : "");
	const groupRow = (name: string, files: number, metrics: Record<string, { covered: number; total: number; pct: number }>) =>
		`| \`${name}\` | ${files} | ${fmt(metrics.lines)} | ${fmt(metrics.statements)} | ${fmt(metrics.branches)} | ${fmt(metrics.functions)} |`;
	const lines = [
		"## Code Coverage",
		"",
		"| Scope | Files | Lines | Statements | Branches | Functions |",
		"| --- | ---: | ---: | ---: | ---: | ---: |",
		`| **Overall** | ${report.files.counted} | **${fmt(report.total.lines)}** | **${fmt(report.total.statements)}** | ${fmt(report.total.branches)} | ${fmt(report.total.functions)} |`,
		...Object.entries(report.groups).map(([name, { files, ...metrics }]) => groupRow(name, files, metrics)),
		"",
	];
	appendFileSync(summaryPath, `${lines.join("\n")}\n`);
}

function checkThresholds() {
	const checks: readonly [flag: string, key: keyof Metrics][] = [
		["--min-lines", "lines"],
		["--min-statements", "statements"],
		["--min-branches", "branches"],
		["--min-functions", "functions"],
	];
	const failed: string[] = [];
	for (const [flag, key] of checks) {
		const idx = process.argv.indexOf(flag);
		if (idx === -1) continue;
		const min = Number(process.argv[idx + 1]);
		if (!Number.isFinite(min)) {
			console.error(`coverage-merge: ${flag} expects a number`);
			process.exit(1);
		}
		const actual = report.total[key]?.pct ?? 0;
		if (actual < min) failed.push(`${key} ${actual.toFixed(2)}% < ${min}%`);
	}
	if (failed.length > 0) {
		console.error(`coverage-merge: coverage below threshold: ${failed.join(", ")}`);
		process.exit(1);
	}
}
