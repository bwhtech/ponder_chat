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
	launchPage,
	routeScript,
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
			"content-type": "text/html; charset=utf-8",
			"x-page-name": "home",
		});
		const headers = downstreamHeaders(upstream);
		assert.deepStrictEqual([...headers.keys()].sort(), ["content-type", "x-page-name"]);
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
	it("takes the frame's own requests and the person's own, and refuses those another site started", () => {
		assert.isTrue(fromEmbedHost(new Headers({ "sec-fetch-site": "same-origin" })));
		assert.isTrue(fromEmbedHost(new Headers({ "sec-fetch-site": "none" })));
		assert.isTrue(fromEmbedHost(new Headers()));
		assert.isFalse(fromEmbedHost(new Headers({ "sec-fetch-site": "cross-site" })));
		assert.isFalse(fromEmbedHost(new Headers({ "sec-fetch-site": "same-site" })));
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
