import { computed, getCurrentScope, onScopeDispose, ref, watch, type Ref } from "vue";
import { client, unwrap, type Answer } from "./api";

/**
 * Search in the person's chats (GET /api/threads/search). Asks a moment after the person
 * stops typing, invalidates older in-flight answers immediately on any change, delays both
 * loading skeletons and refinement spinners until after the request has actually been sent
 * (so typing never flickers icons or hits), and exposes `retry()` with stable pending state.
 */
export type ThreadHit = Answer<typeof client.api.threads.search.$get>["threads"][number];

/** The server marks matched words with these (server/thread-search.ts). */
const MATCH = /(.*?)/g;
const DEBOUNCE_MS = 200;
const LOADING_DELAY_MS = 140;

export function useThreadSearch(query: Ref<string>) {
	const hits = ref<ThreadHit[]>([]);
	const resolvedQuery = ref("");
	const searching = ref(false);
	const retrying = ref(false);
	const showSkeleton = ref(false);
	const showSpinner = ref(false);
	const failed = ref(false);
	let timer: ReturnType<typeof setTimeout> | undefined;
	let loadingTimer: ReturnType<typeof setTimeout> | undefined;
	let inFlight: Promise<ThreadHit[]> | undefined;
	let inFlightQuery = "";
	let asked = 0;

	const stale = computed(() => {
		const trimmed = query.value.trim();
		return Boolean(trimmed) && resolvedQuery.value !== trimmed;
	});

	function clearTimers() {
		clearTimeout(timer);
		clearTimeout(loadingTimer);
	}

	if (getCurrentScope()) onScopeDispose(clearTimers);

	watch(query, (text) => {
		clearTimers();
		// Invalidate any in-flight answer from an earlier query right away so it cannot land during debounce.
		asked++;
		inFlight = undefined;
		inFlightQuery = "";
		failed.value = false;
		retrying.value = false;
		showSpinner.value = false;
		const trimmed = text.trim();
		if (!trimmed) {
			hits.value = [];
			resolvedQuery.value = "";
			searching.value = false;
			showSkeleton.value = false;
			return;
		}
		searching.value = true;
		timer = setTimeout(() => {
			inFlightQuery = trimmed;
			inFlight = ask(text, trimmed);
		}, DEBOUNCE_MS);
	});

	async function ask(raw: string, trimmed: string, { isRetry = false } = {}): Promise<ThreadHit[]> {
		const mine = ++asked;
		clearTimeout(loadingTimer);
		if (!isRetry) {
			loadingTimer = setTimeout(() => {
				if (mine !== asked || !searching.value) return;
				if (!hits.value.length) showSkeleton.value = true;
				else showSpinner.value = true;
			}, LOADING_DELAY_MS);
		}
		try {
			const { threads } = await unwrap(client.api.threads.search.$get({ query: { q: raw } }));
			if (mine !== asked) return [];
			hits.value = threads;
			resolvedQuery.value = trimmed;
			failed.value = false;
			return threads;
		} catch {
			if (mine === asked) {
				hits.value = [];
				resolvedQuery.value = "";
				failed.value = true;
			}
			return [];
		} finally {
			if (mine === asked) {
				clearTimeout(loadingTimer);
				inFlight = undefined;
				inFlightQuery = "";
				searching.value = false;
				retrying.value = false;
				showSkeleton.value = false;
				showSpinner.value = false;
			}
		}
	}

	/** Immediately runs or awaits the search for the current query (e.g. pressing Enter during debounce). */
	function flush(): Promise<ThreadHit[]> {
		const raw = query.value;
		const trimmed = raw.trim();
		if (!trimmed) return Promise.resolve([]);
		if (!stale.value) return Promise.resolve(hits.value);
		if (inFlight && inFlightQuery === trimmed) return inFlight;
		clearTimers();
		searching.value = true;
		inFlightQuery = trimmed;
		inFlight = ask(raw, trimmed);
		return inFlight;
	}

	async function retry(): Promise<boolean> {
		const raw = query.value;
		const trimmed = raw.trim();
		if (!trimmed || retrying.value) return false;
		clearTimers();
		retrying.value = true;
		searching.value = true;
		inFlightQuery = trimmed;
		const pending = ask(raw, trimmed, { isRetry: true });
		inFlight = pending;
		await pending;
		return !failed.value && resolvedQuery.value === trimmed;
	}

	return { hits, searching, retrying, showSkeleton, showSpinner, stale, failed, flush, retry };
}

/** An excerpt as pieces, with the matched words flagged, for the template to bold. Never HTML. */
export function excerptPieces(excerpt: string) {
	const pieces: { text: string; match: boolean }[] = [];
	let last = 0;
	for (const found of excerpt.matchAll(MATCH)) {
		if (found.index > last) pieces.push({ text: excerpt.slice(last, found.index), match: false });
		pieces.push({ text: found[1], match: true });
		last = found.index + found[0].length;
	}
	if (last < excerpt.length) pieces.push({ text: excerpt.slice(last), match: false });
	return pieces;
}
