/**
 * Serializes stream writes from an in-flight model attempt with an out-of-band `endStream`
 * close (`finishEndedRun` in `replies.ts`).
 *
 * `@workflow/world-postgres` allocates a ULID `chunkId` before inserting and calling `pg_notify`,
 * and its live reader drops any notification whose `chunkId <= lastChunkId`. If a still-running
 * `modelCallStep` concurrently calls `write()` while `finishEndedRun` calls `close()`, a higher
 * ULID data write can notify first and cause the reader to ignore the `eof: true` notification
 * forever. Gating writes per `runId` ensures `close()` waits for any in-flight writes to finish
 * and blocks further writes before issuing `eof: true`.
 */
const MAX_CLOSED_RUNS = 256;
const closedRuns = new Set<string>();
const inFlightWrites = new Map<string, Set<Promise<unknown>>>();

/** Runs a stream write unless `runId` was already closed out-of-band; tracks it for `closeRunStream`. */
export async function gatedWrite(runId: string, write: () => Promise<void>): Promise<void> {
	if (closedRuns.has(runId)) return;
	const pending = write();
	let set = inFlightWrites.get(runId);
	if (!set) {
		set = new Set();
		inFlightWrites.set(runId, set);
	}
	set.add(pending);
	try {
		await pending;
	} finally {
		set.delete(pending);
		if (set.size === 0) inFlightWrites.delete(runId);
	}
}

/** Marks `runId` closed, waits for any in-flight writes to settle, then runs `close`. */
export async function closeRunStream<T>(runId: string, close: () => Promise<T>): Promise<T> {
	if (closedRuns.size >= MAX_CLOSED_RUNS) {
		const oldest = closedRuns.values().next().value;
		if (oldest !== undefined) closedRuns.delete(oldest);
	}
	closedRuns.add(runId);
	for (let set = inFlightWrites.get(runId); set && set.size > 0; set = inFlightWrites.get(runId)) {
		await Promise.allSettled([...set]);
	}
	return close();
}
