import { isRecord } from "./json";

/**
 * The id of the new thread that the history entry holds (threads.ts), while nothing is sent in
 * it. Its own file, so the sign-in page reads it without the threads' code.
 */
export function newThreadInHistory() {
	const state: unknown = history.state;
	return isRecord(state) && typeof state.newThread === "string" ? state.newThread : undefined;
}
