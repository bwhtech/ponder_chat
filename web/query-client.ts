import { QueryClient } from "@tanstack/vue-query";

/**
 * Shared TanStack Query client for browser server-state caching, in-flight request
 * deduplication, prefetching, and invalidation.
 */
export const queryClient = new QueryClient({
	defaultOptions: {
		queries: {
			staleTime: Number.POSITIVE_INFINITY,
			gcTime: 15 * 60_000,
			retry: false,
		},
	},
});
