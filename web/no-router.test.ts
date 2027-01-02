import { describe, expect, it } from "vitest";
import { createSSRApp, defineComponent, h, provide } from "vue";
import { renderToString } from "vue/server-renderer";
import { createMemoryHistory, createRouter, routeLocationKey, RouterLink, routerKey, useLink, useRoute, useRouter } from "./no-router";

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

	it("renders RouterLink as an <a>, with its slot, and supports custom scoped slot props", async () => {
		const html = await renderToString(createSSRApp({ render: () => h(RouterLink, { to: "/people" }, () => "People") }));
		expect(html).toBe('<a href="/people">People</a>');
		const objectHtml = await renderToString(createSSRApp({ render: () => h(RouterLink, { to: { name: "x" } }) }));
		expect(objectHtml).toBe("<a></a>");
		const customHtml = await renderToString(
			createSSRApp({
				render: () =>
					h(
						RouterLink,
						{ to: "/people/u1", custom: true },
						{ default: ({ href, navigate }: { href: string; navigate: () => void }) => h("a", { href, "data-has-nav": String(typeof navigate === "function") }, "Row") },
					),
			}),
		);
		expect(customHtml).toContain('<a href="/people/u1" data-has-nav="true">Row</a>');
		expect(customHtml.match(/<a /g)).toHaveLength(1);
	});

	it("supports an embedded in-memory router when provided", async () => {
		const router = createRouter({ history: createMemoryHistory(), routes: [] });
		await router.push({ path: "/activity", query: { person: "u1" } });
		expect(router.currentRoute.value.path).toBe("/activity");
		expect(router.currentRoute.value.query).toEqual({ person: "u1" });
		expect(router.resolve("/people/u1").href).toBe("/people/u1");

		const Child = defineComponent({
			setup() {
				const route = useRoute();
				const r = useRouter();
				return () => h("span", `${route.path}|${r !== undefined ? "true" : "false"}`);
			},
		});
		const Host = defineComponent({
			setup() {
				provide(routerKey, router);
				provide(routeLocationKey, router.currentRoute.value);
				return () => h(Child);
			},
		});
		const html = await renderToString(createSSRApp(Host));
		expect(html).toBe("<span>/activity|true</span>");
	});
});
