// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import { defineComponent, h } from "vue";
import { provideCardSend, safeUrl, useCardSend } from "./actions";

describe("web/genui/actions", () => {
	it("provides and injects the card send function, defaulting to null when absent", () => {
		const Child = defineComponent({
			setup() {
				const send = useCardSend();
				return () => h("button", { onClick: () => send?.("Hello from card") }, send ? "ready" : "none");
			},
		});

		const standalone = mount(Child);
		expect(standalone.text()).toBe("none");

		const spy = vi.fn();
		const Parent = defineComponent({
			setup() {
				provideCardSend(spy);
				return () => h(Child);
			},
		});

		const nested = mount(Parent);
		expect(nested.text()).toBe("ready");
		void nested.find("button").trigger("click");
		expect(spy).toHaveBeenCalledWith("Hello from card");
	});

	it("allows only http and https URLs in safeUrl", () => {
		expect(safeUrl("https://example.com/path?a=1")).toBe("https://example.com/path?a=1");
		expect(safeUrl("http://localhost:3000")).toBe("http://localhost:3000/");
		expect(safeUrl("javascript:alert(1)")).toBeUndefined();
		expect(safeUrl("data:text/html,<h1>x</h1>")).toBeUndefined();
		expect(safeUrl("mailto:test@example.com")).toBeUndefined();
		expect(safeUrl("not a url")).toBeUndefined();
		expect(safeUrl(null)).toBeUndefined();
		expect(safeUrl(42)).toBeUndefined();
	});
});
