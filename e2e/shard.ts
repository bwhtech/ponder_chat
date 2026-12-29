/**
 * Splits the end-to-end tests into time-balanced CI shards using measured per-test durations
 * (E2E_DURATIONS_FILE or e2e/durations.json), proves completeness across all shards, and
 * records updated durations from Playwright JSON reports.
 *
 *   tsx e2e/shard.ts <index> <total>             prints the test targets for shard <index> of <total>
 *   tsx e2e/shard.ts --verify <total>            proves shards 1..total cover every test once
 *   tsx e2e/shard.ts --update <out> <r1.json> …  writes merged durations from Playwright JSON reports
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";

const DEFAULT_DURATIONS = join(import.meta.dirname, "durations.json");
const CACHED_DURATIONS = process.env.E2E_DURATIONS_FILE && existsSync(process.env.E2E_DURATIONS_FILE) ? process.env.E2E_DURATIONS_FILE : undefined;
const TESTS_DIR = join(import.meta.dirname, "tests");
const WORKERS = Number(process.env.E2E_WORKERS ?? Math.max(2, availableParallelism()));
/** Extra time for a durability file's own database bootstrap + Ponder start, measured in CI. */
const SERVER_START_MS = 8_000;
const serialCache = new Map<string, "none" | "serial" | "durability">();

type Spec = { title: string; file: string; line: number };
type ResultSpec = Spec & { tests?: { results?: { duration?: number }[] }[] };
type Suite = { specs?: ResultSpec[]; suites?: Suite[] };
type Unit = { id: string; args: string[]; specs: Spec[]; ms: number; serial: boolean };

const [first, ...rest] = process.argv.slice(2);
if (first === "--update") {
	const [outPath, ...reports] = rest;
	if (!outPath || reports.length === 0) {
		console.error("Usage: tsx e2e/shard.ts --update <out.json> <report1.json> ...");
		process.exit(2);
	}
	update(outPath, reports);
} else if (first === "--verify") {
	verify(Number(rest[0]));
} else {
	const index = Number(first);
	const total = Number(rest[0]);
	const plan = buildPlan(total);
	const shard = plan.shards[index - 1];
	if (!shard) {
		console.error(`Shard ${index} of ${total} does not exist.`);
		process.exit(2);
	}
	if (shard.args.length === 0) {
		console.error(`Shard ${index} of ${total} has no tests: use fewer shards.`);
		process.exit(1);
	}
	const workerTimes = shard.workerMs.map((ms) => `${(ms / 1000).toFixed(1)}s`).join(" + ");
	console.error(
		`Shard ${index}/${total}: ${shard.specCount} tests (${shard.args.length} targets), est max ${(shard.maxMs / 1000).toFixed(1)}s across ${WORKERS} workers [${workerTimes}]`,
	);
	console.log(shard.args.join(" "));
}

function buildPlan(total: number) {
	if (!Number.isInteger(total) || total < 1) {
		throw new Error(`Invalid shard total: ${total}`);
	}
	const durations = readDurations();
	const known = Object.values(durations).sort((a, b) => a - b);
	const median = known[Math.floor(known.length / 2)] ?? 4_000;
	const allSpecs = listedSpecs();
	const serialFiles = new Map<string, Unit>();
	const parallelLines = new Map<string, Unit>();

	for (const spec of allSpecs) {
		const ms = durations[specKey(spec)] ?? median;
		const serialKind = classifySerial(spec.file);
		if (serialKind !== "none") {
			const existing = serialFiles.get(spec.file);
			if (existing) {
				existing.ms += ms;
				existing.specs.push(spec);
			} else {
				serialFiles.set(spec.file, {
					id: spec.file,
					args: [`e2e/tests/${spec.file}`],
					specs: [spec],
					ms: ms + (serialKind === "durability" ? SERVER_START_MS : 0),
					serial: true,
				});
			}
		} else {
			// Parameterized tests declared in a loop share `file:line`; Playwright runs every test
			// on that line whenever `file:line` is targeted, so group them into one unit so no two
			// shards run the same tests or collide on coverage artifact filenames.
			const lineKey = `${spec.file}:${spec.line}`;
			const existing = parallelLines.get(lineKey);
			if (existing) {
				existing.ms += ms;
				existing.specs.push(spec);
			} else {
				parallelLines.set(lineKey, {
					id: lineKey,
					args: [`e2e/tests/${lineKey}`],
					specs: [spec],
					ms,
					serial: false,
				});
			}
		}
	}

	// Longest-processing-time-first across all (shard, worker) slots, placing serial files first
	// so no shard gets two heavy serial files on the same worker.
	const slots = Array.from({ length: total * WORKERS }, (_, idx) => ({
		shard: Math.floor(idx / WORKERS),
		ms: 0,
		args: [] as string[],
		specs: [] as Spec[],
	}));
	const durabilityMs = Array.from({ length: total }, () => 0);
	const serialMs = Array.from({ length: total }, () => 0);

	const orderedUnits = [
		...[...serialFiles.values()].sort((a, b) => b.ms - a.ms || a.id.localeCompare(b.id)),
		...[...parallelLines.values()].sort((a, b) => b.ms - a.ms || a.id.localeCompare(b.id)),
	];

	for (const unit of orderedUnits) {
		const isDurability = unit.serial && classifySerial(unit.id) === "durability";
		// Durability servers share a Postgres advisory lock. Pair the shorter files together
		// and account for the worker waiting on the lock before giving this shard more work.
		// Spread other serial files by total shard serial time so they never pile onto Shard 1.
		let best = slots[0];
		for (const candidate of slots) {
			if (isDurability) {
				const dDiff = durabilityMs[candidate.shard] - durabilityMs[best.shard];
				if (dDiff < 0 || (dDiff === 0 && candidate.ms < best.ms)) best = candidate;
			} else if (unit.serial) {
				const sDiff = serialMs[candidate.shard] - serialMs[best.shard];
				if (sDiff < 0 || (sDiff === 0 && candidate.ms < best.ms)) best = candidate;
			} else if (candidate.ms < best.ms) {
				best = candidate;
			}
		}
		if (isDurability) {
			best.ms = Math.max(best.ms, durabilityMs[best.shard]);
			durabilityMs[best.shard] += unit.ms;
		}
		if (unit.serial) serialMs[best.shard] += unit.ms;
		best.ms += unit.ms;
		best.args.push(...unit.args);
		best.specs.push(...unit.specs);
	}

	const shards = Array.from({ length: total }, (_, s) => {
		const mine = slots.slice(s * WORKERS, (s + 1) * WORKERS);
		const args = mine.flatMap((slot) => slot.args).sort();
		const specs = mine.flatMap((slot) => slot.specs);
		const workerMs = mine.map((slot) => slot.ms);
		return { index: s + 1, args, specs, specCount: specs.length, workerMs, maxMs: Math.max(...workerMs, 0) };
	});

	return { allSpecs, shards };
}

function verify(total: number) {
	const { allSpecs, shards } = buildPlan(total);
	const expected = new Map<string, Spec>();
	for (const spec of allSpecs) expected.set(specId(spec), spec);

	const seen = new Map<string, number[]>();
	const seenArgs = new Map<string, number[]>();
	for (const shard of shards) {
		if (shard.specCount === 0) {
			console.error(`FAIL: Shard ${shard.index}/${total} is empty.`);
			process.exit(1);
		}
		for (const arg of shard.args) {
			const list = seenArgs.get(arg) ?? [];
			list.push(shard.index);
			seenArgs.set(arg, list);
		}
		for (const spec of shard.specs) {
			const id = specId(spec);
			const list = seen.get(id) ?? [];
			list.push(shard.index);
			seen.set(id, list);
		}
	}

	const missing = [...expected.keys()].filter((id) => !seen.has(id));
	const duplicates = [...seen.entries()].filter(([, list]) => list.length > 1);
	const duplicateArgs = [...seenArgs.entries()].filter(([, list]) => list.length > 1);
	if (missing.length > 0 || duplicates.length > 0 || duplicateArgs.length > 0) {
		for (const id of missing) console.error(`MISSING: ${id}`);
		for (const [id, list] of duplicates) console.error(`DUPLICATE: ${id} in shards ${list.join(", ")}`);
		for (const [arg, list] of duplicateArgs) console.error(`DUPLICATE TARGET: ${arg} in shards ${list.join(", ")}`);
		process.exit(1);
	}

	const maxEst = Math.max(...shards.map((s) => s.maxMs)) / 1000;
	const minEst = Math.min(...shards.map((s) => s.maxMs)) / 1000;
	console.log(
		`Shard verification passed: ${allSpecs.length} tests partitioned across ${total} shards (${WORKERS} workers/shard), 0 missing, 0 duplicates (est ${minEst.toFixed(1)}s–${maxEst.toFixed(1)}s per shard).`,
	);
}

function update(outPath: string, reportPaths: string[]) {
	const existing = existsSync(outPath) ? parseDurations(readFileSync(outPath, "utf8")) : readDurations();
	let updated = 0;
	for (const reportPath of reportPaths) {
		if (!existsSync(reportPath)) continue;
		const parsed: unknown = JSON.parse(readFileSync(reportPath, "utf8"));
		if (!isRecord(parsed)) continue;
		const specs: ResultSpec[] = [];
		walkSuite(parsed as Suite, specs);
		for (const spec of specs) {
			const duration = spec.tests?.[0]?.results?.[0]?.duration;
			if (typeof duration === "number" && duration > 0) {
				existing[specKey(spec)] = Math.round(duration);
				updated++;
			}
		}
	}
	const sorted = Object.fromEntries(Object.entries(existing).sort(([a], [b]) => a.localeCompare(b)));
	writeFileSync(outPath, `${JSON.stringify(sorted, null, "\t")}\n`);
	console.log(`Updated ${updated} test durations in ${outPath} (${Object.keys(sorted).length} total entries).`);
}

function listedSpecs(): Spec[] {
	const bin = join(process.cwd(), "node_modules", ".bin", "playwright");
	const out = execFileSync(bin, ["test", "--list", "--reporter=json"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
	const parsed: unknown = JSON.parse(out);
	if (!isRecord(parsed)) throw new Error("Playwright --list did not return an object.");
	const specs: ResultSpec[] = [];
	walkSuite(parsed as Suite, specs);
	return specs;
}

function walkSuite(suite: Suite, out: ResultSpec[]) {
	if (Array.isArray(suite.specs)) out.push(...suite.specs);
	if (Array.isArray(suite.suites)) {
		for (const child of suite.suites) walkSuite(child, out);
	}
}

function classifySerial(file: string): "none" | "serial" | "durability" {
	const cached = serialCache.get(file);
	if (cached) return cached;
	const text = readFileSync(join(TESTS_DIR, file), "utf8");
	const kind = text.includes("durableServer(") ? "durability" : text.includes('mode: "serial"') ? "serial" : "none";
	serialCache.set(file, kind);
	return kind;
}

function readDurations(): Record<string, number> {
	const defaults = existsSync(DEFAULT_DURATIONS) ? parseDurations(readFileSync(DEFAULT_DURATIONS, "utf8")) : {};
	const cached = CACHED_DURATIONS ? parseDurations(readFileSync(CACHED_DURATIONS, "utf8")) : {};
	return { ...defaults, ...cached };
}

function parseDurations(raw: string): Record<string, number> {
	const parsed: unknown = JSON.parse(raw);
	if (!isRecord(parsed)) return {};
	const out: Record<string, number> = {};
	for (const [k, v] of Object.entries(parsed)) {
		if (typeof v === "number") out[k] = v;
	}
	return out;
}

function specKey(spec: Spec): string {
	return `${spec.file} › ${spec.title}`;
}

function specId(spec: Spec): string {
	return `${spec.file}:${spec.line} › ${spec.title}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}
