import { describe, expect, it } from "vitest";
import * as Effect from "effect/Effect";
import { offersFrappeSiteSignIn } from "./probe.ts";

const site = "https://erp.example.test";
const metadata = { resource: site, authorization_servers: [site] };
const offers = (fetcher: typeof fetch, path = "/api/v2/mcp") => Effect.runPromise(offersFrappeSiteSignIn(site + path, fetcher));

describe("Frappe Dashboard sign-in", () => {
	it("accepts the site's own OAuth resource only on Frappe's MCP path", async () => {
		const fetcher = async () => Response.json({ ...metadata, resource: site + "/" });
		expect(await offers(fetcher)).toBe(true);
		expect(await offers(fetcher, "/mcp")).toBe(false);
	});

	it.each([
		{ ...metadata, resource: "https://other.example.test" },
		{ ...metadata, resource: site + "/api/v2/mcp" },
		{ ...metadata, authorization_servers: ["https://other.example.test"] },
		{ ...metadata, authorization_servers: [] },
		{ ...metadata, scopes_supported: ["mcp"] },
		{ resource: site },
	])("keeps ordinary MCP sign-in for incompatible metadata %j", async (document) => {
		expect(await offers(async () => Response.json(document))).toBe(false);
	});

	it("keeps ordinary MCP sign-in if discovery fails, redirects or returns an invalid document", async () => {
		expect(await offers(async () => Response.redirect(site + "/login"))).toBe(false);
		expect(await offers(async () => new Response("<html>"))).toBe(false);
		expect(await offers(async () => Promise.reject(new Error("offline")))).toBe(false);
	});
});
