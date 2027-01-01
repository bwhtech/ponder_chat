// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	buildSignedOAuthQuery,
	disconnectApp,
	extractConsentQuery,
	hasOAuthSignInQuery,
	isConsentPage,
	listConnectedApps,
	loadConsentInfo,
	oauthQueryClientPlugin,
	submitConsent,
} from "./oauth";

function setLocation(pathname: string, search: string) {
	Object.defineProperty(window, "location", {
		configurable: true,
		value: { pathname, search, origin: "https://chat.acme.test", href: `https://chat.acme.test${pathname}${search}` },
	});
}

describe("web/oauth.ts", () => {
	const originalFetch = globalThis.fetch;

	beforeEach(() => {
		setLocation("/consent", "?client_id=c1&scope=mcp%3Aread&exp=9999&ba_param=client_id&ba_param=scope&ba_param=exp&sig=s1&extra=ignored");
	});

	afterEach(() => {
		globalThis.fetch = originalFetch;
		vi.restoreAllMocks();
	});

	it("detects OAuth sign-in queries, consent route, and strips unsigned parameters", () => {
		expect(hasOAuthSignInQuery("?client_id=c1&sig=s1&exp=123")).toBe(true);
		expect(hasOAuthSignInQuery("?client_id=c1")).toBe(false);
		expect(isConsentPage("/consent")).toBe(true);
		expect(isConsentPage("/")).toBe(false);

		const signed = buildSignedOAuthQuery();
		expect(signed).toContain("client_id=c1");
		expect(signed).toContain("sig=s1");
		expect(signed).not.toContain("extra=ignored");

		expect(buildSignedOAuthQuery("?client_id=c1")).toBeUndefined();
		expect(buildSignedOAuthQuery("?sig=s1")).toBeUndefined();
		expect(extractConsentQuery("?foo=bar")).toBe("foo=bar");
		expect(extractConsentQuery("foo=bar")).toBe("foo=bar");
		expect(extractConsentQuery()).toBe(signed);
	});

	it("forwards signed oauth_query on JSON and form sign-in requests without clobbering existing values", async () => {
		const plugin = oauthQueryClientPlugin();
		const onRequest = plugin.fetchPlugins[0].hooks.onRequest;

		// JSON body attaches oauth_query and sets content-type if missing.
		const jsonCtx: { method: string; headers: Headers; body?: unknown } = {
			method: "POST",
			headers: new Headers(),
			body: JSON.stringify({ email: "a@acme.test" }),
		};
		await onRequest(jsonCtx);
		expect(jsonCtx.headers.get("content-type")).toBe("application/json");
		const rawJson: unknown = JSON.parse(String(jsonCtx.body));
		expect(rawJson).toEqual({ email: "a@acme.test", oauth_query: buildSignedOAuthQuery() });

		// Existing oauth_query in JSON is preserved unchanged.
		const existingJson = { method: "POST", headers: new Headers({ "content-type": "application/json" }), body: JSON.stringify({ oauth_query: "keep" }) };
		await onRequest(existingJson);
		expect(JSON.parse(existingJson.body)).toEqual({ oauth_query: "keep" });

		// Non-object JSON body is ignored.
		const arrayJson = { method: "POST", headers: new Headers({ "content-type": "application/json" }), body: "[1,2]" };
		await onRequest(arrayJson);
		expect(arrayJson.body).toBe("[1,2]");

		// Form-encoded string and URLSearchParams both receive oauth_query unless already set.
		const formStr: { method: string; headers: Headers; body?: unknown } = {
			method: "POST",
			headers: new Headers({ "content-type": "application/x-www-form-urlencoded" }),
			body: "email=a%40acme.test",
		};
		await onRequest(formStr);
		expect(String(formStr.body)).toContain("oauth_query=");

		const paramsBody = new URLSearchParams({ email: "b@acme.test" });
		const formParams: { method: string; headers: Headers; body?: unknown } = { method: "POST", headers: new Headers(), body: paramsBody };
		await onRequest(formParams);
		expect((formParams.body as URLSearchParams).get("oauth_query")).toContain("sig=s1");
		const keptParams = new URLSearchParams({ oauth_query: "existing" });
		await onRequest({ method: "POST", headers: new Headers(), body: keptParams });
		expect(keptParams.get("oauth_query")).toBe("existing");

		// GET, DELETE, binary body, unsupported media type, and unsigned pages are no-ops.
		const getCtx: { method: string; headers: Headers; body?: unknown } = { method: "GET", headers: new Headers(), body: "{}" };
		await onRequest(getCtx);
		expect(getCtx.body).toBe("{}");

		const plainCtx: { method: string; headers: Headers; body?: unknown } = { method: "POST", headers: new Headers({ "content-type": "text/plain" }), body: "hi" };
		await onRequest(plainCtx);
		expect(plainCtx.body).toBe("hi");

		const objCtx: { method: string; headers: Headers; body?: unknown } = { method: "POST", headers: new Headers(), body: new Uint8Array([1]) };
		await onRequest(objCtx);
		expect(objCtx.body).toBeInstanceOf(Uint8Array);

		setLocation("/sign-in", "");
		const unsignedCtx: { method: string; headers: Headers; body?: unknown } = { method: "POST", headers: new Headers(), body: "{}" };
		await onRequest(unsignedCtx);
		expect(unsignedCtx.body).toBe("{}");
	});

	it("submits consent decisions and surfaces server errors clearly", async () => {
		const fetchMock = vi.fn<typeof fetch>();
		globalThis.fetch = fetchMock;

		fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ url: "http://127.0.0.1:4321/cb?code=1" }), { status: 200 }));
		const redirect = await submitConsent({ accept: true, scope: "mcp:read", oauthQuery: "client_id=c1" });
		expect(redirect).toBe("http://127.0.0.1:4321/cb?code=1");

		fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 200 }));
		await expect(submitConsent({ accept: false, oauthQuery: "client_id=c1" })).rejects.toThrow("redirect address");

		fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error_description: "Consent expired." }), { status: 400 }));
		await expect(submitConsent({ accept: true, oauthQuery: "client_id=c1" })).rejects.toThrow("Consent expired.");

		fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ message: "Admins only." }), { status: 403 }));
		await expect(submitConsent({ accept: true, oauthQuery: "client_id=c1" })).rejects.toThrow("Admins only.");

		fetchMock.mockResolvedValueOnce(new Response("not-json", { status: 500 }));
		await expect(submitConsent({ accept: true, oauthQuery: "client_id=c1" })).rejects.toThrow("Authorization failed (500).");
	});

	it("loads consent info, lists connected apps, and disconnects apps via the API client", async () => {
		const fetchMock = vi.fn<typeof fetch>();
		globalThis.fetch = fetchMock;

		fetchMock.mockResolvedValueOnce(
			new Response(
				JSON.stringify({
					client: { id: "c1", name: "Claude", uri: null, redirectUri: null },
					requestedScopes: ["mcp:read"],
					appName: "Acme",
					mcpUrl: "https://chat.acme.test/mcp",
					principal: { email: "a@acme.test", name: "A", role: "admin", adminScope: "org" },
					canApprove: true,
					reason: null,
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			),
		);
		const info = await loadConsentInfo("client_id=c1");
		expect(info.client.name).toBe("Claude");

		fetchMock.mockResolvedValueOnce(
			new Response(
				JSON.stringify({
					consents: [
						{ id: "g1", clientId: "c1", clientName: "Claude", clientUri: null, scopes: ["mcp:read"], createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
					],
				}),
				{
					status: 200,
					headers: { "content-type": "application/json" },
				},
			),
		);
		const apps = await listConnectedApps();
		expect(apps).toHaveLength(1);
		expect(apps[0]?.id).toBe("g1");

		fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } }));
		await disconnectApp("g1");
	});
});
