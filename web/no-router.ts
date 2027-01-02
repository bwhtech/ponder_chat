import { computed, defineComponent, getCurrentInstance, h, inject, onBeforeUnmount, reactive, shallowRef, type PropType } from "vue";

/**
 * What frappe-ui's components and embedded admin views import from vue-router on the chat
 * page: the chat's build points "vue-router" here (vite.config.ts), and /admin keeps the real
 * one. When no router is provided, frappe-ui reads the router as absent (Tabs, SidebarItem).
 * When the unified Settings dialog mounts admin pages (AdminPanelHost.vue), it provides an
 * embedded in-memory router via `createRouter` + `routerKey` / `routeLocationKey`.
 */

export type RouteLocationRaw = string | { path?: string; name?: string; query?: Record<string, string | undefined> };
export type NavigationGuard = (to: RouteLocation, from: RouteLocation) => boolean | void | Promise<boolean | void>;

export interface RouteLocation {
	path: string;
	fullPath: string;
	query: Record<string, string>;
	params: Record<string, string>;
	matched: unknown[];
	name: string | symbol | undefined;
	hash: string;
	redirectedFrom: RouteLocation | undefined;
	meta: Record<string, unknown>;
}

export interface EmbeddedRouter {
	currentRoute: { value: RouteLocation };
	push: (to: RouteLocationRaw) => Promise<void>;
	replace: (to: RouteLocationRaw) => Promise<void>;
	back: () => void;
	resolve: (to: RouteLocationRaw) => { href: string; fullPath: string };
	beforeEach: (guard: NavigationGuard) => () => void;
	addLeaveGuard?: (guard: NavigationGuard) => () => void;
}

/** Provided by AdminPanelHost when admin views are embedded inside SettingsDialog. */
export const routerKey = Symbol("router");
export const routeLocationKey = Symbol("route-location");

const EMPTY_ROUTE: RouteLocation = {
	path: "/",
	fullPath: "/",
	query: {},
	params: {},
	matched: [],
	name: undefined,
	hash: "",
	redirectedFrom: undefined,
	meta: {},
};

function parseTarget(to: RouteLocationRaw): RouteLocation {
	if (typeof to === "string") {
		const [pathPart = "", queryPart = ""] = to.split("?");
		const path = pathPart === "" ? "/" : pathPart;
		const query: Record<string, string> = {};
		if (queryPart !== "") {
			new URLSearchParams(queryPart).forEach((value, key) => {
				query[key] = value;
			});
		}
		return { path, fullPath: to, query, params: {}, matched: [], name: undefined, hash: "", redirectedFrom: undefined, meta: {} };
	}
	const path = to.path ?? "/";
	const query: Record<string, string> = {};
	if (to.query !== undefined) {
		for (const [k, v] of Object.entries(to.query)) {
			if (typeof v === "string") query[k] = v;
		}
	}
	const qs = new URLSearchParams(query).toString();
	return { path, fullPath: qs === "" ? path : `${path}?${qs}`, query, params: {}, matched: [], name: to.name, hash: "", redirectedFrom: undefined, meta: {} };
}

/** Returns the embedded router when inside AdminPanelHost, or undefined outside (as vue-router does). */
export function useRouter(): EmbeddedRouter | undefined {
	return getCurrentInstance() ? inject<EmbeddedRouter | undefined>(routerKey, undefined) : undefined;
}

/** Returns the active embedded route when inside AdminPanelHost, or an empty route fallback. */
export function useRoute(): RouteLocation {
	return getCurrentInstance() ? inject<RouteLocation>(routeLocationKey, EMPTY_ROUTE) : EMPTY_ROUTE;
}

/** Registers a route-leave guard with the embedded router when present. */
export function onBeforeRouteLeave(guard: NavigationGuard) {
	const router = useRouter();
	if (!router?.addLeaveGuard) return;
	const remove = router.addLeaveGuard(guard);
	onBeforeUnmount(remove);
}

/** Minimal memory history stub matching vue-router's signature for createRouter. */
export function createMemoryHistory() {
	return { kind: "memory" as const };
}

/** Minimal in-memory router implementing push/replace/back/resolve/beforeEach for embedded admin panels. */
export function createRouter(options?: { history?: unknown; routes?: unknown[] }): EmbeddedRouter {
	void options;
	const state = reactive<RouteLocation>({
		path: "/",
		fullPath: "/",
		query: {},
		params: {},
		matched: [],
		name: undefined,
		hash: "",
		redirectedFrom: undefined,
		meta: {},
	});
	const currentRoute = shallowRef<RouteLocation>(state);
	const historyStack: string[] = ["/"];
	const beforeGuards = new Set<NavigationGuard>();
	const leaveGuards = new Set<NavigationGuard>();

	async function navigate(to: RouteLocationRaw, replace: boolean) {
		const next = parseTarget(to);
		const prev: RouteLocation = { ...state, query: { ...state.query }, params: { ...state.params } };
		for (const guard of [...leaveGuards, ...beforeGuards]) {
			const res = await guard(next, prev);
			if (res === false) return;
		}
		Object.assign(state, next);
		currentRoute.value = state;
		if (replace) historyStack[historyStack.length - 1] = next.fullPath;
		else historyStack.push(next.fullPath);
	}

	return {
		currentRoute,
		push: (to) => navigate(to, false),
		replace: (to) => navigate(to, true),
		back: () => {
			if (historyStack.length > 1) {
				historyStack.pop();
				void navigate(historyStack[historyStack.length - 1] ?? "/", true);
			}
		},
		resolve: (to) => {
			const parsed = parseTarget(to);
			const hasPath = typeof to === "string" || (to.path !== undefined && to.path !== "");
			return { href: hasPath ? parsed.fullPath : "", fullPath: parsed.fullPath };
		},
		beforeEach: (guard) => {
			beforeGuards.add(guard);
			return () => beforeGuards.delete(guard);
		},
		addLeaveGuard: (guard) => {
			leaveGuards.add(guard);
			return () => leaveGuards.delete(guard);
		},
	};
}

function isModifiedClick(event?: MouseEvent) {
	return event !== undefined && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0);
}

/** A link to a path: routes through the embedded router when present, otherwise a plain link. */
export function useLink(props: { to: unknown }) {
	const router = useRouter();
	const href = computed(() => {
		if (typeof props.to === "string") return props.to;
		if (props.to !== null && typeof props.to === "object" && "path" in props.to) return parseTarget(props.to as RouteLocationRaw).fullPath;
		return "";
	});
	return {
		href,
		route: computed(() => ({ href: href.value })),
		isActive: computed(() => false),
		isExactActive: computed(() => false),
		navigate: (event?: MouseEvent) => {
			if (!router || isModifiedClick(event)) return Promise.resolve();
			event?.preventDefault();
			return router.push(props.to as RouteLocationRaw);
		},
	};
}

/** Renders an <a> (or custom scoped slot) that navigates through the embedded router when mounted inside AdminPanelHost. */
export const RouterLink = defineComponent({
	name: "RouterLink",
	props: {
		to: { type: [String, Object] as PropType<unknown>, required: true },
		custom: { type: Boolean, default: false },
	},
	setup(props, { slots }) {
		const router = useRouter();
		const link = useLink(props);
		return () => {
			const slotProps = {
				href: link.href.value,
				route: link.route.value,
				navigate: link.navigate,
				isActive: link.isActive.value,
				isExactActive: link.isExactActive.value,
			};
			const children = slots.default?.(slotProps);
			if (props.custom) return children;
			return h("a", { href: link.href.value === "" ? undefined : link.href.value, onClick: router ? link.navigate : undefined }, children);
		};
	},
});
