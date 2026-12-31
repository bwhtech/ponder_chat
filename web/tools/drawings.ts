import { h, shallowRef, type Component, type FunctionalComponent } from "vue";
import { once } from "../once";

type Drawings = typeof import("./renderers");

/**
 * The components that draw tool calls (renderers.ts), by name. The registry names them from the
 * page's first chunk, but they stay in the transcript's: they bring the replies' Markdown with
 * them, and a new chat needs none of it. ToolContext.vue hands them over before the first call
 * draws, so a call draws at once. Drawn anywhere else, a component loads them itself.
 */
const loaded = shallowRef<Drawings>();
const load = once(() => import("./renderers").then(drawWith));

export function drawWith(drawings: Drawings) {
	loaded.value = drawings;
}

export function drawing(name: keyof Drawings): Component {
	const drawn: FunctionalComponent = (props) => {
		if (!loaded.value) {
			void load().catch(() => undefined);
			return null;
		}
		const component: Component = loaded.value[name];
		return h(component, props);
	};
	// The props are all attributes here: handed on above, and not put on the root again.
	drawn.inheritAttrs = false;
	drawn.displayName = `Drawing(${name})`;
	return drawn;
}
