import { fileURLToPath } from "node:url";
import preset, { content } from "frappe-ui/tailwind";
import { content as aiElements } from "frappe-ui-ai-elements/tailwind";
import plugin from "tailwindcss/plugin";

const here = new URL(".", import.meta.url).pathname;
const frappeUI = fileURLToPath(new URL("node_modules/frappe-ui/", import.meta.url));

/**
 * The classes Tailwind writes come from the files it reads. /admin, and `npm run dev`, which
 * serves both pages, read everything. The chat's build (vite.config.ts) reads only what the
 * chat can draw: frappe-ui's main entry (its components, composables and utils, not the
 * experimental components or its docs theme, which only /admin uses), its charts and lists
 * (a reply's cards, web/genui/), the AI elements, and web/ without web/admin/. Its
 * stylesheet is render-blocking on every first visit.
 */
const chatOnly = process.env.PONDER_PAGE === "chat";
const chatContent = [
	...["components", "composables", "utils", "data-fetching", "resources", "directives"].map((dir) => `${frappeUI}src/${dir}/**/*.{vue,js,ts}`),
	`${frappeUI}icons/**/*.{vue,js,ts}`,
	// A reply's cards (web/genui/components.ts) draw with frappe-ui's charts and lists.
	`${frappeUI}src/charts/**/*.{vue,ts}`,
	`${frappeUI}src/molecules/list/**/*.{vue,ts}`,
	`!${frappeUI}**/stories/**`,
	`!${frappeUI}**/docs/**`,
	...aiElements,
	`${here}web/**/*.{html,vue,ts}`,
	`!${here}web/**/*.test.ts`,
	`!${here}web/admin/**`,
	// admin.html draws /admin's first screen with the admin's classes, which the chat never uses.
	`!${here}web/admin.html`,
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
	content: chatOnly ? chatContent : [...content, ...aiElements, `${here}web/**/*.{html,vue,ts}`, `!${here}web/**/*.test.ts`],
	plugins: [pose, canHover, keyboardFocus],
};
