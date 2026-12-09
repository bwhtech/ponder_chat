import { describe, expect, it } from "vitest";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { RouterLink, routerKey, useLink, useRouter } from "./no-router";

describe("no-router", () => {
	it("has no router", () => {
		expect(useRouter()).toBeUndefined();
		expect(typeof routerKey).toBe("symbol");
	});

	it("links to a string path as a plain link", async () => {
		const link = useLink({ to: "/settings" });
		expect(link.href.value).toBe("/settings");
		expect(link.route.value).toEqual({ href: "/settings" });
		expect(link.isActive.value).toBe(false);
		expect(link.isExactActive.value).toBe(false);
		await expect(link.navigate()).resolves.toBeUndefined();
	});

	it("gives no address for a route object", () => {
		expect(useLink({ to: { name: "home" } }).href.value).toBe("");
	});

	it("renders RouterLink as an <a>, with its slot", async () => {
		const html = await renderToString(createSSRApp({ render: () => h(RouterLink, { to: "/people" }, () => "People") }));
		expect(html).toBe('<a href="/people">People</a>');
		const objectHtml = await renderToString(createSSRApp({ render: () => h(RouterLink, { to: { name: "x" } }) }));
		expect(objectHtml).toBe("<a></a>");
	});
});
