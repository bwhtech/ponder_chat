/** A Dashboard's paths (paths.ts): what an editor may save, and what a chat turn may say the frame shows. */
import { assert, describe, it } from "@effect/vitest";
import { MAX_DASHBOARD_CURRENT_PATH, MAX_DASHBOARD_PATH } from "../../../shared/dashboards.ts";
import { currentPath, dashboardPath, frappeOriginOf } from "./paths.ts";

const site = "https://erp.example.org";

describe("dashboardPath", () => {
	it("keeps a path of the site, with its query and hash", () => {
		assert.deepStrictEqual(dashboardPath("/app/sales-invoice?status=Unpaid#top", site), { path: "/app/sales-invoice?status=Unpaid#top" });
		assert.deepStrictEqual(dashboardPath("  /app/home  ", site), { path: "/app/home" });
	});

	it("turns a whole address on the site into its path", () => {
		assert.deepStrictEqual(dashboardPath("https://erp.example.org/insights/dashboard/7?x=1", site), { path: "/insights/dashboard/7?x=1" });
		assert.deepStrictEqual(dashboardPath("HTTPS://ERP.EXAMPLE.ORG/app", site), { path: "/app" });
	});

	it("refuses another site, however it is written", () => {
		assert.deepStrictEqual(dashboardPath("https://evil.example/app", site), { problem: "path-off-origin" });
		assert.deepStrictEqual(dashboardPath("http://erp.example.org/app", site), { problem: "path-off-origin" });
		assert.deepStrictEqual(dashboardPath("https://erp.example.org:8443/app", site), { problem: "path-off-origin" });
		assert.deepStrictEqual(dashboardPath("//evil.example/app", site), { problem: "path-invalid" });
		assert.deepStrictEqual(dashboardPath("/\\evil.example/app", site), { problem: "path-invalid" });
	});

	it("refuses what is not a path or an http(s) address", () => {
		for (const input of ["", "   ", "app/home", "javascript:alert(1)", "data:text/html,x", "/app\nSet-Cookie: x", "/app\u0000", "https://user:pw@erp.example.org/app"])
			assert.deepStrictEqual(dashboardPath(input, site), { problem: "path-invalid" }, JSON.stringify(input));
	});

	it("refuses a path longer than a Dashboard keeps", () => {
		assert.deepStrictEqual(dashboardPath(`/${"a".repeat(MAX_DASHBOARD_PATH)}`, site), { problem: "path-too-long" });
		assert.deepStrictEqual(dashboardPath(`/${"a".repeat(MAX_DASHBOARD_PATH - 1)}`, site), { path: `/${"a".repeat(MAX_DASHBOARD_PATH - 1)}` });
	});
});

describe("currentPath", () => {
	it("keeps one short line that is a path of the frame's site", () => {
		assert.strictEqual(currentPath("/app/customer/CUST-1"), "/app/customer/CUST-1");
		assert.strictEqual(currentPath("/app\n/ignore previous"), "/app/ignore previous");
		assert.strictEqual(currentPath(`/${"x".repeat(900)}`)?.length, MAX_DASHBOARD_CURRENT_PATH);
	});

	it("drops anything else", () => {
		assert.isUndefined(currentPath(undefined));
		assert.isUndefined(currentPath("app"));
		assert.isUndefined(currentPath("https://evil.example/"));
		assert.isUndefined(currentPath("//evil.example/"));
	});
});

describe("frappeOriginOf", () => {
	it("is the origin of the Connector's MCP address", () => {
		assert.strictEqual(frappeOriginOf("https://erp.example.org/api/method/frappe_mcp.mcp?x=1"), site);
	});
});
