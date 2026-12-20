import { isDeepStrictEqual } from "node:util";

// Istanbul's format, as Vitest writes it.
export type Position = { line?: number; column?: number | null };
export type Location = { start: Position; end: Position };
export type FileCoverage = {
	path: string;
	statementMap: Record<string, Location>;
	fnMap: Record<string, { name: string; decl: Location; loc: Location; line: number }>;
	branchMap: Record<string, { loc: Location; type: string; locations: Location[]; line: number }>;
	s: Record<string, number>;
	f: Record<string, number>;
	b: Record<string, number[]>;
};
export type CoverageMap = Record<string, FileCoverage>;

function ran(file: FileCoverage) {
	return Object.values(file.s).some(Boolean) || Object.values(file.f).some(Boolean) || Object.values(file.b).some((arms) => arms.some(Boolean));
}

/**
 * Vitest generates a zero-hit report for every file a shard never loaded. For Vue,
 * this transform can produce different locations and counter IDs than the running
 * component. Use the executed map just as a single Vitest run would. Keep files
 * missed by every shard so they still count and can receive browser coverage.
 */
export function mergeIstanbul(maps: CoverageMap[]): CoverageMap {
	const merged: CoverageMap = {};
	for (const map of maps) {
		for (const [key, entry] of Object.entries(map)) {
			const existing = merged[key];
			if (!existing || !ran(existing)) {
				// If neither shard ran this file, keep the more complete zero-hit map.
				if (!existing || ran(entry) || Object.keys(entry.s).length > Object.keys(existing.s).length) merged[key] = entry;
				continue;
			}
			if (!ran(entry)) continue;
			if (
				!isDeepStrictEqual(existing.statementMap, entry.statementMap) ||
				!isDeepStrictEqual(existing.fnMap, entry.fnMap) ||
				!isDeepStrictEqual(existing.branchMap, entry.branchMap)
			) {
				throw new Error(`Incompatible coverage maps for ${key} across executed shards`);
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
