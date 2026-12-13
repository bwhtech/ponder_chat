import vue from "@vitejs/plugin-vue";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import * as compiler from "vue/compiler-sfc";

const siteRoot = fileURLToPath(new URL(".", import.meta.url));
const fromFrappeUI = createRequire(new URL("../node_modules/frappe-ui/package.json", import.meta.url));
type TypeScriptApi = ReturnType<Parameters<typeof compiler.registerTS>[0]>;
compiler.registerTS(() => {
	const typescript: unknown = fromFrappeUI("typescript");
	return typescript as TypeScriptApi;
});

/**
 * Standalone static landing page build for GitHub Pages (site/dist).
 * Relative base ("./") works both on https://bwhtech.github.io/ponder_chat/ and custom domains.
 */
export default defineConfig({
	root: siteRoot,
	base: "./",
	plugins: [vue({ compiler, features: { optionsAPI: false } })],
	build: {
		outDir: "dist",
		emptyOutDir: true,
		target: "es2022",
	},
});
