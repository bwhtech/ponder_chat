import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

/**
 * One FIFO lock per key with work waiting or running, dropped when the last waiter finishes
 * so the map holds only active keys.
 */
export function makeKeyedLock() {
	const locks = new Map<string, { lock: Semaphore.Semaphore; holders: number }>();
	return <A, E, R>(key: string, work: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
		Effect.acquireUseRelease(
			Effect.sync(() => {
				const entry = locks.get(key) ?? { lock: Semaphore.makeUnsafe(1), holders: 0 };
				entry.holders++;
				locks.set(key, entry);
				return entry;
			}),
			(entry) => entry.lock.withPermit(work),
			(entry) =>
				Effect.sync(() => {
					if (--entry.holders === 0) locks.delete(key);
				}),
		);
}
