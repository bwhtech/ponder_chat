/**
 * Server listen options for Nitro's Node HTTP server (nitro.config.ts).
 *
 * Node's default keepAliveTimeout is 5 seconds, which races HTTP clients (Playwright's
 * APIRequestContext, Caddy, reverse proxies) that reuse pooled connections right around
 * the 5s mark and fail with ECONNRESET. Raising keepAliveTimeout to 65s (with
 * headersTimeout strictly higher, as Node requires) eliminates the race.
 */
export default {
	node: {
		keepAliveTimeout: 65_000,
		headersTimeout: 66_000,
	},
};
