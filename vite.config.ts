import vue from "@vitejs/plugin-vue";
import frappeui from "frappe-ui/vite";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin, type UserConfig } from "vite";
import * as compiler from "vue/compiler-sfc";
import { adminRedirectUrl } from "./shared/admin-redirect.ts";

const here = fileURLToPath(new URL(".", import.meta.url));

// frappe-ui ships .vue sources whose props import types from other files. The SFC
// compiler resolves those with the TypeScript JS API, which TypeScript 7 (this
// project's tsc) no longer has, so hand it the 5.x copy frappe-ui depends on.
const fromFrappeUI = createRequire(new URL("node_modules/frappe-ui/package.json", import.meta.url));
// `require` answers `any`: the module is the TypeScript API that the compiler asks for.
type TypeScriptApi = ReturnType<Parameters<typeof compiler.registerTS>[0]>;
compiler.registerTS(() => {
	const typescript: unknown = fromFrappeUI("typescript");
	return typescript as TypeScriptApi;
});

/**
 * Single SPA build (web/index.html) with admin panels lazy-loaded inside the unified
 * Settings dialog (web/settings/AdminPanelHost.vue). `vue-router` resolves to the lightweight
 * in-memory adapter in web/no-router.ts so frappe-ui components work without the full router.
 */
export default defineConfig(({ command }): UserConfig => ({
	root: "web",
	plugins: [
		frappeui({ frappeProxy: false, jinjaBootData: false, buildConfig: false }),
		// Nothing the app draws uses Vue's Options API (data, methods, mixins): the production build leaves it out.
		vue({ compiler, features: { optionsAPI: command !== "build" } }),
		adminRedirect(),
		lazyTooltipBubble(),
	],
	css: { postcss: here },
	server: devServer(),
	// frappe-ui's code editor imports CodeMirror from its .vue and .ts sources, which Vite serves
	// unbundled. Pre-bundled here, they share the one copy that MarkdownEditor.vue gets.
	optimizeDeps: {
		include: ["@codemirror/state", "@codemirror/view", "@codemirror/language", "@codemirror/commands", "@codemirror/search", "@codemirror/autocomplete", "@lezer/highlight"],
	},
	resolve: { alias: { "vue-router": `${here}web/no-router.ts` } },
	build: {
		outDir: "../dist",
		emptyOutDir: true,
		target: "es2022",
		// frappe-ui's colours are lab(). For an older target the CSS carried each one twice, as a hex
		// fallback and again under @supports (lab): 85 KB of the chat's first stylesheet. These are
		// the first versions with lab(); the JS target (es2022 with class static blocks) already needs Safari 16.4.
		cssTarget: ["chrome111", "edge111", "firefox113", "safari16.4"],
		rollupOptions: { input: { main: `${here}web/index.html` } },
		// Chunk manifest read by server/web-build.ts to prefetch later and admin chunks.
		manifest: true,
		// A coverage build (npm run build:coverage) writes a .map beside each chunk, with no link to it in
		// the chunk: scripts/coverage-merge.ts reads them to map the e2e browser's coverage back to web/.
		sourcemap: process.env.PONDER_COVERAGE === "1" ? "hidden" : false,
	},
}));

/**
 * `npm run dev` (scripts/dev.ts): Vite serves the pages and sends the server's paths to
 * `nitro dev` on PORT. The Host header must go through as it is (Vite's shorthand changes
 * it), because Better Auth checks it against PONDER_HOSTS. No X-Forwarded headers: Vite would
 * add ",http" to a tunnel's X-Forwarded-Proto, and sign-in links would lose https.
 * Loopback only, like the server (start.sh).
 */
function devServer() {
	const api = `http://127.0.0.1:${process.env.PORT ?? 3501}`;
	// A host in PONDER_HOSTS that is not this machine, such as a tunnel, may load the pages too.
	const hosts = (process.env.PONDER_HOSTS ?? "").split(",").map((host) => host.trim().replace(/:\d+$/, ""));
	return {
		host: "127.0.0.1",
		allowedHosts: hosts.filter(Boolean),
		// Patterns, not prefixes: the prefix "/api" also took web/api.ts (/api.ts), and the page stayed blank.
		proxy: Object.fromEntries(["^/api/", "^/health$", "^/oauth/", "^/\\.well-known/", "^/mcp$"].map((path) => [path, { target: api, changeOrigin: false }])),
	};
}

/**
 * In the chat's build, frappe-ui's Button and Tooltip get web/LazyTooltipBubble.vue in place of
 * their TooltipBubble.vue, which loads the real one the first time a tooltip opens. Should
 * frappe-ui rename the file, nothing matches and the real one is bundled as before.
 */
function lazyTooltipBubble(): Plugin {
	return {
		name: "ponder:lazy-tooltip-bubble",
		apply: "build",
		enforce: "pre",
		resolveId(source, importer) {
			if (!importer?.includes("/node_modules/frappe-ui/src/components/") || !source.endsWith("/TooltipBubble.vue")) return null;
			return `${here}web/LazyTooltipBubble.vue`;
		},
	};
}

/**
 * Redirects legacy `/admin` and `/admin/*` page loads to the unified Settings dialog in dev
 * (matching server/app.ts). Only for HTML navigations: Vite serves web/admin/* source modules
 * under `/admin/...` too.
 */
function adminRedirect(): Plugin {
	return {
		name: "ponder:admin-redirect",
		apply: "serve",
		configureServer(server) {
			server.middlewares.use((req, res, next) => {
				if (/^\/admin(?:[/?]|$)/.test(req.url ?? "") && req.headers.accept?.includes("text/html") === true) {
					res.statusCode = 302;
					res.setHeader("Location", adminRedirectUrl(req.url ?? "/admin"));
					res.end();
					return;
				}
				next();
			});
		},
	};
}
