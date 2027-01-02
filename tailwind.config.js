import { fileURLToPath } from "node:url";
import preset from "frappe-ui/tailwind";
import { content as aiElements } from "frappe-ui-ai-elements/tailwind";
import plugin from "tailwindcss/plugin";

const here = new URL(".", import.meta.url).pathname;
const frappeUI = fileURLToPath(new URL("node_modules/frappe-ui/", import.meta.url));

/**
 * The classes Tailwind writes come from the files it reads: frappe-ui's main entry, charts,
 * and list molecules (excluding stories and docs), the AI elements, and the single SPA under web/.
 */
const appContent = [
	...["components", "composables", "utils", "data-fetching", "resources", "directives"].map((dir) => `${frappeUI}src/${dir}/**/*.{vue,js,ts}`),
	`${frappeUI}icons/**/*.{vue,js,ts}`,
	`${frappeUI}src/charts/**/*.{vue,ts}`,
	`${frappeUI}src/molecules/list/**/*.{vue,ts}`,
	`!${frappeUI}**/stories/**`,
	`!${frappeUI}**/docs/**`,
	...aiElements,
	`${here}web/**/*.{html,vue,ts}`,
	`!${here}web/**/*.test.ts`,
];

/**
 * `pose:` moves the illustration on hover (fine pointers only, so a tap cannot stick).
 * Setup cards also respond to keyboard focus and presses. Both respect reduced motion.
 */
const pose = plugin(({ addVariant }) =>
	addVariant("pose", [
		"@media (hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference) { .group:hover & }",
		"@media (prefers-reduced-motion: no-preference) { [data-slot=workspace-setup-step]:has(button:is(:focus-visible, :active)) & }",
	]),
);

/**
 * `can-hover:`, for a hover style frappe-ui's `hover:` cannot write, such as an arbitrary
 * `has-[…:hover]:`: only where a fine pointer can hover, so a tap does not leave it stuck.
 */
const canHover = plugin(({ addVariant }) => addVariant("can-hover", "@media (hover: hover) and (pointer: fine)"));

/** `keyboard-focus:`, for a button that gets focus back from a menu: no ring after a click (web/last-input.ts). */
const keyboardFocus = plugin(({ addVariant }) => addVariant("keyboard-focus", ":root:not([data-last-input=pointer]) &:focus-visible"));

/** @type {import('tailwindcss').Config} */
export default {
	presets: [preset],
	content: appContent,
	plugins: [pose, canHover, keyboardFocus],
};
