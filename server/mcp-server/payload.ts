/**
 * Response compaction and hard byte-size capping for MCP tool outputs.
 * Strips null/undefined boilerplate and serializes compact JSON so a single
 * tool call cannot blow up an agent's context window.
 */

/** Hard UTF-8 byte cap for a single MCP text tool result (~8k tokens). */
export const MAX_MCP_RESPONSE_BYTES = 32_768;

const MIN_STRING_CLIP = 64;

/** Recursively drops undefined/null object properties while keeping arrays intact. */
export function compactValue(value: unknown): unknown {
	if (value === null || value === undefined) return undefined;
	if (Array.isArray(value)) return value.map((item) => compactValue(item)).filter((item) => item !== undefined);
	if (value instanceof Date) return value.toISOString();
	if (typeof value !== "object") return value;
	const output: Record<string, unknown> = {};
	for (const [key, entry] of Object.entries(value)) {
		const cleaned = compactValue(entry);
		if (cleaned !== undefined) output[key] = cleaned;
	}
	return output;
}

function byteLength(text: string): number {
	return Buffer.byteLength(text, "utf8");
}

function cloneJson(value: unknown): unknown {
	return JSON.parse(JSON.stringify(value));
}

function trimLargestContainer(node: unknown): boolean {
	const candidate = findLargestTrimmable(node);
	if (candidate === null) return false;
	if (candidate.kind === "array") {
		const nextLen = Math.max(0, Math.floor(candidate.target.length / 2));
		candidate.target.length = nextLen;
		return true;
	}
	const clipped = `${candidate.value.slice(0, Math.max(MIN_STRING_CLIP, Math.floor(candidate.value.length / 2)))}…`;
	if (Array.isArray(candidate.parent)) {
		candidate.parent[candidate.key as number] = clipped;
	} else {
		candidate.parent[candidate.key as string] = clipped;
	}
	return true;
}

type Trimmable =
	| { readonly kind: "array"; readonly size: number; readonly target: unknown[] }
	| { readonly kind: "string"; readonly size: number; readonly parent: Record<string, unknown> | unknown[]; readonly key: string | number; readonly value: string };

function visitArray(arr: unknown[], best: Trimmable | null): Trimmable | null {
	let current = best;
	if (arr.length > 1) {
		const size = byteLength(JSON.stringify(arr));
		if (current === null || size > current.size) current = { kind: "array", size, target: arr };
	}
	for (let i = 0; i < arr.length; i += 1) {
		current = visitEntry(arr, i, arr[i], current);
	}
	return current;
}

function visitEntry(parent: Record<string, unknown> | unknown[], key: string | number, entry: unknown, best: Trimmable | null): Trimmable | null {
	if (typeof entry === "string" && entry.length > MIN_STRING_CLIP * 2) {
		const size = byteLength(entry);
		return best === null || size > best.size ? { kind: "string", size, parent, key, value: entry } : best;
	}
	if (Array.isArray(entry)) return visitArray(entry, best);
	if (typeof entry === "object" && entry !== null) return visitObject(entry as Record<string, unknown>, best);
	return best;
}

function visitObject(obj: Record<string, unknown>, best: Trimmable | null): Trimmable | null {
	let current = best;
	for (const [key, entry] of Object.entries(obj)) {
		current = visitEntry(obj, key, entry, current);
	}
	return current;
}

function findLargestTrimmable(root: unknown): Trimmable | null {
	if (Array.isArray(root)) return visitArray(root, null);
	if (typeof root === "object" && root !== null) return visitObject(root as Record<string, unknown>, null);
	return null;
}

function wrapTruncated(value: unknown, maxBytes: number): Record<string, unknown> {
	if (typeof value === "object" && value !== null && !Array.isArray(value)) {
		return { ...(value as Record<string, unknown>), truncated: true, maxBytes };
	}
	return { data: value, truncated: true, maxBytes };
}

/** Compacts a tool output to tight JSON and caps UTF-8 size to `maxBytes` while keeping valid JSON. */
export function serializeToolOutput(value: unknown, maxBytes = MAX_MCP_RESPONSE_BYTES): string {
	const compacted = compactValue(value) ?? {};
	const initial = JSON.stringify(compacted);
	if (byteLength(initial) <= maxBytes) return initial;

	const working = wrapTruncated(cloneJson(compacted), maxBytes);
	for (let step = 0; step < 32; step += 1) {
		const serialized = JSON.stringify(working);
		if (byteLength(serialized) <= maxBytes) return serialized;
		if (!trimLargestContainer(working)) break;
	}
	return JSON.stringify({ truncated: true, maxBytes, message: "Response exceeded size limit; narrow your query or pagination." });
}
