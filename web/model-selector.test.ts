import { describe, expect, it, vi } from "vitest";
import { createSSRApp, defineComponent, h, type Component } from "vue";
import { renderToString } from "vue/server-renderer";

const seen = vi.hoisted(() => ({ props: [] as Record<string, unknown>[] }));
vi.mock("frappe-ui-ai-elements", async () => {
	const { defineComponent, h } = await import("vue");
	return {
		ModelSelector: defineComponent({
			inheritAttrs: false,
			setup(_, { attrs }) {
				return () => {
					seen.props.push({ ...attrs });
					return h("div", { class: "selector", "data-open": String(attrs.open) });
				};
			},
		}),
	};
});
vi.mock("./models", async () => {
	const { ref } = await import("vue");
	return { modelMenuAsked: ref(false) };
});

const { ModelSelector } = await import("./model-selector");
const { modelMenuAsked } = await import("./models");

const render = () => renderToString(createSSRApp(defineComponent({ render: () => h(ModelSelector as Component, { modelValue: "auto" }) })));

describe("ModelSelector", () => {
	it("passes its attributes through, closed", async () => {
		expect(await render()).toBe('<div class="selector" data-open="false"></div>');
		expect(seen.props.at(-1)).toMatchObject({ modelValue: "auto", open: false });
	});

	it("opens at once when its button was tapped before the code came, once", async () => {
		modelMenuAsked.value = true;
		expect(await render()).toContain('data-open="true"');
		expect(modelMenuAsked.value).toBe(false);
		expect(await render()).toContain('data-open="false"');
	});

	it("follows the menu's own open and close", async () => {
		await render();
		const onUpdate = seen.props.at(-1)?.["onUpdate:open"] as ((open: boolean) => void) | undefined;
		expect(onUpdate).toBeTypeOf("function");
		expect(() => onUpdate?.(true)).not.toThrow();
	});
});
