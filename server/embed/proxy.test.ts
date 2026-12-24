/** What the embed host changes on the way to the Frappe site and back (proxy.ts), without a server. */
import { assert, describe, it } from "@effect/vitest";
import { DASHBOARD_AUTH_REQUIRED_MESSAGE, DASHBOARD_ROUTE_MESSAGE } from "../../shared/dashboards.ts";
import {
	authRequiredPage,
	downstreamHeaders,
	embedLocation,
	frameAncestors,
	fromEmbedHost,
	isDocumentRequest,
	isServiceWorkerRequest,
	isStaticAsset,
	launchPage,
	readBounded,
	readPage,
	routeScript,
	sanitizeAcceptEncoding,
	takesRouteScript,
	upstreamHeaders,
	upstreamUrl,
	withRouteScript,
} from "./proxy.ts";

const site = "https://erp.example.org";
const embed = "https://embed.example.org";
const parent = "https://chat.example.org";

describe("upstreamUrl", () => {
	it("keeps the path and query on the site", () => {
		assert.strictEqual(upstreamUrl(site, "/app/home?x=1")?.href, "https://erp.example.org/app/home?x=1");
	});

	it("never leaves the site", () => {
		// "//evil" is a path on the site, not another host.
		assert.strictEqual(upstreamUrl(site, "//evil.example/x")?.origin, site);
		assert.isNull(upstreamUrl(site, "@evil.example/x"));
		assert.isNull(upstreamUrl(site, ".evil.example/x"));
	});
});

describe("upstreamHeaders", () => {
	it("sends the person's token and the site's host, and nothing that names the embed host or the browser's cookies", () => {
		const incoming = new Headers({
			cookie: "ponder_embed=sealed; sid=stolen",
			authorization: "Bearer someone-else",
			origin: embed,
			referer: `${embed}/app`,
			"sec-fetch-site": "same-origin",
			"x-frappe-site-name": "embed.example.org",
			"x-forwarded-for": "203.0.113.9",
			"cf-connecting-ip": "203.0.113.9",
			host: "embed.example.org",
			accept: "application/json",
			"x-frappe-csrf-token": "abc",
			"content-type": "application/json",
		});
		const headers = upstreamHeaders(incoming, "at-1", "erp.example.org");
		assert.strictEqual(headers.get("authorization"), "Bearer at-1");
		assert.strictEqual(headers.get("host"), "erp.example.org");
		for (const name of ["cookie", "origin", "referer", "sec-fetch-site", "x-frappe-site-name", "x-forwarded-for", "cf-connecting-ip"]) assert.isNull(headers.get(name), name);
		assert.strictEqual(headers.get("accept"), "application/json");
		assert.strictEqual(headers.get("x-frappe-csrf-token"), "abc");
		assert.strictEqual(headers.get("content-type"), "application/json");
	});

	it("drops the hop-by-hop headers, Cloudflare's own, and Service-Worker", () => {
		const incoming = new Headers({
			upgrade: "websocket",
			te: "trailers",
			trailer: "x-checksum",
			"cf-ipcountry": "IN",
			"cf-ray": "8a1b2c3d4e5f6a7b-BOM",
			"cdn-loop": "cloudflare",
			"service-worker": "script",
			accept: "application/json",
		});
		const headers = upstreamHeaders(incoming, "at-1", "erp.example.org");
		for (const name of ["upgrade", "te", "trailer", "cf-ipcountry", "cf-ray", "cdn-loop", "service-worker"]) assert.isNull(headers.get(name), name);
		assert.strictEqual(headers.get("accept"), "application/json");
	});
});

describe("downstreamHeaders", () => {
	it("drops the site's cookies, frame rules and encoding", () => {
		const upstream = new Headers({
			"set-cookie": "sid=abc; Path=/",
			"x-frame-options": "SAMEORIGIN",
			"content-security-policy": "frame-ancestors 'self'",
			"content-encoding": "gzip",
			"content-length": "10",
			"www-authenticate": "Bearer",
			"strict-transport-security": "max-age=1",
			"service-worker-allowed": "/",
			"content-type": "text/html; charset=utf-8",
			"x-page-name": "home",
		});
		const headers = downstreamHeaders(upstream);
		assert.deepStrictEqual([...headers.keys()].sort(), ["cache-control", "content-type", "x-page-name"]);
	});

	it("prevents a browser or CDN from reusing one site's assets on another Dashboard", () => {
		const upstream = new Headers({
			"cache-control": "public, max-age=31536000, immutable",
			"cdn-cache-control": "public, max-age=86400",
			"cloudflare-cdn-cache-control": "public, max-age=86400",
			"surrogate-control": "max-age=86400",
		});
		assert.deepStrictEqual([...downstreamHeaders(upstream)], [["cache-control", "no-store"]]);
	});

	it("preserves encoding/length on passthrough and allows conditional revalidation for static assets", () => {
		const upstream = new Headers({
			"content-type": "application/javascript",
			"content-encoding": "gzip",
			"content-length": "1234",
			etag: '"v1"',
			"last-modified": "Wed, 21 Oct 2015 07:28:00 GMT",
			"cache-control": "public, max-age=31536000",
			"cdn-cache-control": "public, max-age=86400",
			"set-cookie": "sid=secret",
		});
		const headers = downstreamHeaders(upstream, { passthrough: true, staticAsset: true });
		assert.strictEqual(headers.get("content-encoding"), "gzip");
		assert.strictEqual(headers.get("content-length"), "1234");
		assert.strictEqual(headers.get("etag"), '"v1"');
		assert.strictEqual(headers.get("last-modified"), "Wed, 21 Oct 2015 07:28:00 GMT");
		assert.strictEqual(headers.get("cache-control"), "private, no-cache");
		assert.isNull(headers.get("cdn-cache-control"));
		assert.isNull(headers.get("set-cookie"));
	});
});

describe("sanitizeAcceptEncoding & isStaticAsset", () => {
	it("forwards only supported encodings (br, gzip, deflate) and respects q=0", () => {
		assert.strictEqual(sanitizeAcceptEncoding("gzip, deflate, br, zstd"), "gzip, deflate, br");
		assert.strictEqual(sanitizeAcceptEncoding("BR;q=1.0, gzip;q=0, deflate;q=0.5, identity"), "br, deflate");
		assert.isNull(sanitizeAcceptEncoding("zstd, identity"));
		assert.isNull(sanitizeAcceptEncoding(null));
		const forwarded = upstreamHeaders(new Headers({ "accept-encoding": "gzip, zstd, br" }), "at-1", "erp.example.org");
		assert.strictEqual(forwarded.get("accept-encoding"), "gzip, br");
	});

	it("classifies non-HTML /assets/ files as static assets and excludes HTML, API, and attachments", () => {
		assert.isTrue(isStaticAsset("/assets/frappe/js/desk.bundle.js", "application/javascript"));
		assert.isTrue(isStaticAsset("/assets/frappe/css/desk.bundle.css", "text/css"));
		assert.isTrue(isStaticAsset("/assets/frappe/js/desk.bundle.js", null));
		assert.isFalse(isStaticAsset("/assets/page.html", "text/html; charset=utf-8"));
		assert.isFalse(isStaticAsset("/assets/file.js", "application/javascript", 'attachment; filename="file.js"'));
		assert.isFalse(isStaticAsset("/app/home", "text/html"));
		assert.isFalse(isStaticAsset("/api/method/whoami", "application/json"));
	});
});

describe("embedLocation", () => {
	const upstream = new URL(`${site}/app/home`);

	it("keeps a redirect on the site, on the embed host", () => {
		assert.strictEqual(embedLocation("/login?redirect-to=%2Fapp#x", upstream, embed), `${embed}/login?redirect-to=%2Fapp#x`);
		assert.strictEqual(embedLocation(`${site}/app/todo`, upstream, embed), `${embed}/app/todo`);
		assert.strictEqual(embedLocation("todo", upstream, embed), `${embed}/app/todo`);
	});

	it("refuses a redirect to any other site", () => {
		assert.isNull(embedLocation("https://evil.example/", upstream, embed));
		assert.isNull(embedLocation("//evil.example/", upstream, embed));
		assert.isNull(embedLocation("http://erp.example.org/app", upstream, embed));
	});
});

describe("frameAncestors", () => {
	it("allows only the launching page, or no page", () => {
		assert.strictEqual(frameAncestors([parent]), `frame-ancestors ${parent}`);
		assert.strictEqual(frameAncestors([]), "frame-ancestors 'none'");
	});
});

describe("the route script", () => {
	it("goes into pages, never into /api/ answers", () => {
		assert.isTrue(takesRouteScript("/app/home", "text/html; charset=utf-8"));
		assert.isFalse(takesRouteScript("/api/method/frappe.www.desk", "text/html"));
		assert.isFalse(takesRouteScript("/assets/app.js", "application/javascript"));
		assert.isFalse(takesRouteScript("/app/home", null));
	});

	it("never goes into a download", () => {
		assert.isTrue(takesRouteScript("/app/home", "text/html", null));
		assert.isTrue(takesRouteScript("/app/home", "text/html", 'inline; filename="x.html"'));
		assert.isFalse(takesRouteScript("/app/report", "text/html", 'attachment; filename="report.html"'));
		assert.isFalse(takesRouteScript("/app/report", "text/html", '  ATTACHMENT; filename="report.html"'));
	});

	it("goes before </head>, else before </body>, else first", () => {
		const script = routeScript(parent);
		assert.strictEqual(withRouteScript("<html><head><title>x</title></head><body></body></html>", parent), `<html><head><title>x</title>${script}</head><body></body></html>`);
		assert.strictEqual(withRouteScript("<body>x</BODY>", parent), `<body>x${script}</BODY>`);
		assert.strictEqual(withRouteScript("plain", parent), `${script}plain`);
	});

	it("posts each new path once, only to the launching page", () => {
		const script = routeScript(parent);
		assert.include(script, JSON.stringify(parent));
		assert.include(script, JSON.stringify(DASHBOARD_ROUTE_MESSAGE));
		assert.notInclude(script, '"*"');
		assert.include(script, "if(p===last)return");
	});

	it("can't be closed early by a parent origin with a tag in it", () => {
		assert.notInclude(routeScript("https://x.example/</script><script>alert(1)"), "</script><script>alert");
	});
});

describe("isDocumentRequest", () => {
	it("is a frame's navigation, not a script's or an API call's", () => {
		assert.isTrue(isDocumentRequest(new Headers({ "sec-fetch-dest": "iframe" }), "/app"));
		assert.isTrue(isDocumentRequest(new Headers({ "sec-fetch-dest": "document" }), "/app"));
		assert.isFalse(isDocumentRequest(new Headers({ "sec-fetch-dest": "empty", accept: "text/html" }), "/app"));
		assert.isTrue(isDocumentRequest(new Headers({ accept: "text/html,*/*" }), "/app"));
		assert.isFalse(isDocumentRequest(new Headers({ accept: "text/html" }), "/api/method/x"));
	});
});

describe("authRequiredPage", () => {
	it("tells only the given pages why, in a message they know", () => {
		const page = authRequiredPage("scope_restricted", [parent]);
		assert.include(page, JSON.stringify(DASHBOARD_AUTH_REQUIRED_MESSAGE));
		assert.include(page, '"scope_restricted"');
		assert.include(page, `},${JSON.stringify(parent)})`);
		assert.notInclude(page, '"*"');
	});
});

describe("fromEmbedHost", () => {
	const from = (headers: Record<string, string>, method = "GET") => fromEmbedHost(new Headers(headers), method, embed);

	it("takes the frame's own requests and the person's own, and refuses those another site started", () => {
		for (const method of ["GET", "POST"]) {
			assert.isTrue(from({ "sec-fetch-site": "same-origin" }, method), method);
			assert.isTrue(from({ "sec-fetch-site": "none" }, method), method);
			assert.isTrue(from({ "sec-fetch-site": " Same-Origin " }, method), method);
			assert.isFalse(from({ "sec-fetch-site": "cross-site" }, method), method);
			assert.isFalse(from({ "sec-fetch-site": "same-site" }, method), method);
			// Sec-Fetch-Site decides when it is there: a matching Origin does not overrule it.
			assert.isFalse(from({ "sec-fetch-site": "cross-site", origin: embed }, method), method);
		}
	});

	it("without Sec-Fetch-Site, refuses another site's Origin for any method", () => {
		for (const method of ["GET", "HEAD", "POST", "DELETE"]) {
			assert.isFalse(from({ origin: "https://evil.example" }, method), method);
			assert.isFalse(from({ origin: "null" }, method), method);
			assert.isFalse(from({ origin: "not a url" }, method), method);
		}
	});

	it("without Sec-Fetch-Site, takes a read with no Origin or the embed host's", () => {
		assert.isTrue(from({}, "GET"));
		assert.isTrue(from({}, "head"));
		assert.isTrue(from({ origin: embed }, "GET"));
		assert.isTrue(from({ referer: "https://evil.example/x" }, "GET"));
	});

	it("without Sec-Fetch-Site, takes a change only with the embed host's Origin, or else its Referer", () => {
		assert.isTrue(from({ origin: embed }, "POST"));
		assert.isTrue(from({ referer: `${embed}/app/home?x=1` }, "PUT"));
		assert.isTrue(from({ origin: embed, referer: "https://evil.example/" }, "POST"));
		assert.isFalse(from({}, "POST"));
		assert.isFalse(from({ referer: "https://evil.example/app" }, "POST"));
		assert.isFalse(from({ referer: "::not a url" }, "DELETE"));
		assert.isFalse(from({ origin: "https://evil.example", referer: `${embed}/app` }, "POST"));
	});
});

describe("isServiceWorkerRequest", () => {
	it("finds a worker's script by Service-Worker or Sec-Fetch-Dest, in any case", () => {
		assert.isTrue(isServiceWorkerRequest(new Headers({ "service-worker": "script" })));
		assert.isTrue(isServiceWorkerRequest(new Headers({ "Service-Worker": " Script " })));
		assert.isTrue(isServiceWorkerRequest(new Headers({ "sec-fetch-dest": "serviceworker" })));
		assert.isTrue(isServiceWorkerRequest(new Headers({ "sec-fetch-dest": "ServiceWorker" })));
		assert.isFalse(isServiceWorkerRequest(new Headers({ "sec-fetch-dest": "script" })));
		assert.isFalse(isServiceWorkerRequest(new Headers({ "sec-fetch-dest": "worker" })));
		assert.isFalse(isServiceWorkerRequest(new Headers()));
	});
});

/** A stream of these chunks; `open` keeps it waiting after them. `cancelled` says whether its reader cancelled it. */
function chunked(chunks: ReadonlyArray<string>, { open = false } = {}) {
	const state = { cancelled: false };
	const encoder = new TextEncoder();
	let index = 0;
	const stream = new ReadableStream<Uint8Array>({
		pull(controller) {
			if (index < chunks.length) controller.enqueue(encoder.encode(chunks[index++]));
			else if (!open) controller.close();
			else return new Promise<void>(() => undefined);
		},
		cancel() {
			state.cancelled = true;
		},
	});
	return { stream, state };
}

describe("readBounded", () => {
	it("returns exact bytes within the limit, resumes past it, and cancels on abort", async () => {
		const small = chunked(["a=1", "&b=2"]);
		const whole = await readBounded(small.stream, 100, new AbortController().signal);
		assert.strictEqual(whole.kind, "whole");
		assert.strictEqual(new TextDecoder().decode((whole as Extract<typeof whole, { kind: "whole" }>).bytes), "a=1&b=2");

		const large = chunked(["123456", "789012"]);
		const over = await readBounded(large.stream, 5, new AbortController().signal);
		assert.strictEqual(over.kind, "too_big");
		assert.strictEqual(await new Response((over as Extract<typeof over, { kind: "too_big" }>).body).text(), "123456789012");

		const slow = chunked(["x"], { open: true });
		const controller = new AbortController();
		const reading = readBounded(slow.stream, 10, controller.signal);
		controller.abort(new Error("too slow"));
		let failed = false;
		await reading.catch(() => (failed = true));
		assert.isTrue(failed);
		assert.isTrue(slow.state.cancelled);
	});
});

describe("readPage", () => {
	it("gives a page within the limit whole, as text", async () => {
		const { stream } = chunked(["<html><head>", "</head>é</html>"]);
		assert.deepStrictEqual(await readPage(stream, 1024, new AbortController().signal), { kind: "whole", html: "<html><head></head>é</html>" });
	});

	it("passes a page past the limit through as it came, every byte, without holding the rest", async () => {
		const chunks = ["<html><head></head>", "a".repeat(40), "b".repeat(40), "</html>"];
		const { stream } = chunked(chunks);
		const page = await readPage(stream, 50, new AbortController().signal);
		assert.strictEqual(page.kind, "too_big");
		assert.strictEqual(await new Response((page as Extract<typeof page, { kind: "too_big" }>).body).text(), chunks.join(""));
	});

	it("cancels the site's body when the read is stopped, and when the passed-on page is cancelled", async () => {
		const slow = chunked(["<html>"], { open: true });
		const controller = new AbortController();
		const reading = readPage(slow.stream, 1024, controller.signal);
		controller.abort(new Error("too slow"));
		let failed = false;
		await reading.catch(() => (failed = true));
		assert.isTrue(failed);
		assert.isTrue(slow.state.cancelled);

		const big = chunked(["x".repeat(20), "y".repeat(20)], { open: true });
		const page = await readPage(big.stream, 10, new AbortController().signal);
		assert.strictEqual(page.kind, "too_big");
		await (page as Extract<typeof page, { kind: "too_big" }>).body.cancel();
		assert.isTrue(big.state.cancelled);
	});
});

describe("launchPage", () => {
	it("sends the frame on to the path, which can't close its tags", () => {
		const page = launchPage('/app/x?a=1&b="</script><b>');
		assert.include(page, 'location.replace("/app/x?a=1&b=\\"\\u003c/script>\\u003cb>")');
		assert.include(page, 'content="0;url=/app/x?a=1&amp;b=&quot;&lt;/script&gt;&lt;b&gt;"');
		assert.notInclude(page, "</script><b>");
	});
});
