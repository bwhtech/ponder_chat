// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { rememberDashboardAfterSignIn, takeDashboardAfterSignIn } from "./sign-in-return";

const back = (workspace: string, connector: string) => ({ workspace, connector, failed: false });

afterEach(() => {
	vi.useRealTimers();
	sessionStorage.clear();
});

describe("the dashboard to open after a sign-in in this tab", () => {
	it("is given once, back from that connector's sign-in in that workspace", () => {
		rememberDashboardAfterSignIn("people", "headcount", "c1");
		expect(takeDashboardAfterSignIn(back("people", "c1"))).toEqual({ workspace: "people", dashboard: "headcount" });
		expect(takeDashboardAfterSignIn(back("people", "c1"))).toBeNull();
	});

	it("is given back from a failed sign-in, which names no connector, so its page offers the sign-in again", () => {
		rememberDashboardAfterSignIn("people", "headcount", "c1");
		expect(takeDashboardAfterSignIn({ workspace: "people", connector: null, failed: true })).toEqual({ workspace: "people", dashboard: "headcount" });
	});

	it("is given back from a sign-in the server refused before it knew the workspace", () => {
		rememberDashboardAfterSignIn("people", "headcount", "c1");
		expect(takeDashboardAfterSignIn({ workspace: null, connector: null, failed: true })).toEqual({ workspace: "people", dashboard: "headcount" });
	});

	it("is not given back from a sign-in that worked but names no workspace", () => {
		rememberDashboardAfterSignIn("people", "headcount", "c1");
		expect(takeDashboardAfterSignIn({ workspace: null, connector: "c1", failed: false })).toBeNull();
	});

	it("is not given for another connector or workspace, and is forgotten then", () => {
		rememberDashboardAfterSignIn("people", "headcount", "c1");
		expect(takeDashboardAfterSignIn(back("people", "c2"))).toBeNull();
		expect(takeDashboardAfterSignIn(back("people", "c1"))).toBeNull();
		rememberDashboardAfterSignIn("people", "headcount", "c1");
		expect(takeDashboardAfterSignIn(back("hq", "c1"))).toBeNull();
	});

	it("is not given after the sign-in could have expired", () => {
		vi.useFakeTimers({ now: new Date("2026-12-21T10:00:00Z") });
		rememberDashboardAfterSignIn("people", "headcount", "c1");
		vi.setSystemTime(new Date("2026-12-21T10:11:00Z"));
		expect(takeDashboardAfterSignIn(back("people", "c1"))).toBeNull();
	});

	it("ignores what it cannot read", () => {
		sessionStorage.setItem("ponder:dashboard-after-sign-in", "{not json");
		expect(takeDashboardAfterSignIn(back("people", "c1"))).toBeNull();
	});
});
