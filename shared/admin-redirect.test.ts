import { describe, expect, it } from "vitest";
import { adminRedirectUrl } from "./admin-redirect.ts";

describe("adminRedirectUrl", () => {
	it("maps root and unknown admin paths to the overview tab", () => {
		expect(adminRedirectUrl("/admin")).toBe("/?settings=overview");
		expect(adminRedirectUrl("/admin/")).toBe("/?settings=overview");
		expect(adminRedirectUrl("/admin/unknown")).toBe("/?settings=overview");
	});

	it("maps top-level admin pages and activity person filter", () => {
		expect(adminRedirectUrl("/admin/requests")).toBe("/?settings=requests");
		expect(adminRedirectUrl("/admin/people")).toBe("/?settings=people");
		expect(adminRedirectUrl("/admin/teams")).toBe("/?settings=org-teams");
		expect(adminRedirectUrl("/admin/skills")).toBe("/?settings=skills");
		expect(adminRedirectUrl("/admin/tools")).toBe("/?settings=tools");
		expect(adminRedirectUrl("/admin/workspaces")).toBe("/?settings=workspaces");
		expect(adminRedirectUrl("/admin/settings")).toBe("/?settings=general");
		expect(adminRedirectUrl("/admin/activity")).toBe("/?settings=activity");
		expect(adminRedirectUrl("/admin/activity?person=u1")).toBe("/?settings=activity&person=u1");
		expect(adminRedirectUrl("/admin/activity?flag&&person=ada+lovelace")).toBe("/?settings=activity&person=ada%20lovelace");
		expect(adminRedirectUrl("/admin/activity?other=1")).toBe("/?settings=activity");
	});

	it("maps detail paths to tab plus item query params", () => {
		expect(adminRedirectUrl("/admin/people/u1")).toBe("/?settings=people&person=u1");
		expect(adminRedirectUrl("/admin/people/ada%40example.com")).toBe("/?settings=people&person=ada%40example.com");
		expect(adminRedirectUrl("/admin/teams/t1")).toBe("/?settings=org-teams&team=t1");
		expect(adminRedirectUrl("/admin/skills/42")).toBe("/?settings=skills&skill=42");
		expect(adminRedirectUrl("/admin/people/%ZZ")).toBe("/?settings=people&person=%25ZZ");
	});
});
