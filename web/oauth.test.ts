// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildSignedOAuthQuery, hasOAuthSignInQuery, isConsentPage, oauthQueryClientPlugin, submitConsent } from "./oauth";

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("web/oauth", () => {
	it("detects signed OAuth queries and the consent route", () => {
		expect(hasOAuthSignInQuery("?client_id=c1&sig=abc&exp=999")).toBe(true);
		expect(hasOAuthSignInQuery("?client_id=c1")).toBe(false);
		expect(isConsentPage("/consent")).toBe(true);
		expect(isConsentPage("/chat")).toBe(false);
	});

	it("builds signed oauth_query strictly from sig, ba_param, and declared signed parameter names", () => {
		const q = buildSignedOAuthQuery("?client_id=c1&exp=999&ba_param=client_id&ba_param=exp&sig=s1&extra=dropme");
		expect(q).toBe("client_id=c1&exp=999&ba_param=client_id&ba_param=exp&sig=s1");
		expect(buildSignedOAuthQuery("?client_id=c1&exp=999")).toBeUndefined();
		expect(buildSignedOAuthQuery("?client_id=c1&sig=s1")).toBeUndefined();
	});

	it("attaches oauth_query to JSON and form-encoded POST bodies and ignores GET/existing oauth_query", async () => {
		vi.stubGlobal("location", {
			pathname: "/",
			search: "?client_id=c1&exp=999&ba_param=client_id&ba_param=exp&sig=s1&utm=ignored",
		});
		const hook = oauthQueryClientPlugin().fetchPlugins[0].hooks.onRequest;
		const expectedQuery = "client_id=c1&exp=999&ba_param=client_id&ba_param=exp&sig=s1";

		// JSON POST
		const jsonCtx: { method: string; headers: Headers; body?: unknown } = {
			method: "POST",
			headers: new Headers({ "content-type": "application/json" }),
			body: JSON.stringify({ email: "a@b.test", otp: "123456" }),
		};
		await hook(jsonCtx);
		expect(JSON.parse(String(jsonCtx.body))).toEqual({ email: "a@b.test", otp: "123456", oauth_query: expectedQuery });

		// Form-encoded POST
		const formParams = new URLSearchParams({ accept: "true" });
		const formCtx: { method: string; headers: Headers; body?: unknown } = {
			method: "POST",
			headers: new Headers(),
			body: formParams,
		};
		await hook(formCtx);
		expect((formCtx.body as URLSearchParams).get("oauth_query")).toBe(expectedQuery);

		// GET request is untouched
		const getCtx: { method: string; headers: Headers; body?: unknown } = { method: "GET", headers: new Headers() };
		await hook(getCtx);
		expect(getCtx.body).toBeUndefined();

		// Existing oauth_query is preserved
		const presetCtx: { method: string; headers: Headers; body?: unknown } = {
			method: "POST",
			headers: new Headers({ "content-type": "application/json" }),
			body: JSON.stringify({ oauth_query: "keep=1" }),
		};
		await hook(presetCtx);
		expect(JSON.parse(String(presetCtx.body))).toEqual({ oauth_query: "keep=1" });
	});

	it("submits consent decisions and surfaces server errors cleanly", async () => {
		const fetchSpy = vi
			.fn()
			.mockResolvedValueOnce(new Response(JSON.stringify({ url: "http://127.0.0.1:4321/cb?code=abc" }), { status: 200 }))
			.mockResolvedValueOnce(new Response(JSON.stringify({ error_description: "Access denied" }), { status: 403 }));
		vi.stubGlobal("fetch", fetchSpy);

		await expect(submitConsent({ accept: true, oauthQuery: "client_id=c1&sig=s1" })).resolves.toBe("http://127.0.0.1:4321/cb?code=abc");
		await expect(submitConsent({ accept: true, oauthQuery: "client_id=c1&sig=s1" })).rejects.toThrow("Access denied");
	});
});
