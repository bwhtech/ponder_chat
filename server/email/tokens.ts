/**
 * Exact sRGB hex equivalents of Frappe Espresso semantic tokens (`frappe-ui/tailwind/tokens`)
 * plus safe HTML escaping helpers shared by email layout and Markdown rendering.
 */
export const ESPRESSO = {
	light: {
		// Surfaces
		surfaceBase: "#ffffff",
		surfaceGray1: "#f8f8f8",
		surfaceGray2: "#f3f3f3",
		surfaceGray10: "#171717",
		surfaceGreen2: "#e4faeb",
		surfaceAmber2: "#fff4d3",
		surfaceRed2: "#ffe7e7",
		// Ink
		inkBase: "#ffffff",
		inkGray6: "#525252",
		inkGray7: "#383838",
		inkGray8: "#171717",
		inkGray9: "#0f0f0f",
		inkBlue7: "#0475d3",
		inkGreen8: "#085e35",
		inkAmber8: "#91400d",
		inkRed8: "#941f1f",
		// Outlines
		outlineGray1: "#ededed",
		outlineGray2: "#e2e2e2",
		outlineGreen3: "#a8e6be",
		outlineAmber3: "#f3e3b4",
		outlineRed3: "#fdc2c2",
	},
	dark: {
		surfaceBase: "#171717",
		surfaceGray1: "#1f1f1f",
		surfaceGray2: "#292929",
		surfaceGray10: "#f8f8f8",
		surfaceGreen2: "#0e3521",
		surfaceAmber2: "#452608",
		surfaceRed2: "#592222",
		inkBase: "#171717",
		inkGray6: "#999999",
		inkGray7: "#afafaf",
		inkGray8: "#d9d9d9",
		inkGray9: "#f8f8f8",
		inkBlue7: "#76bef9",
		inkGreen8: "#9be6c1",
		inkAmber8: "#f4c25f",
		inkRed8: "#ffc1c1",
		outlineGray1: "#242424",
		outlineGray2: "#383838",
		outlineGreen3: "#085934",
		outlineAmber3: "#753a08",
		outlineRed3: "#852929",
	},
	radius: {
		sm: "6px",
		control: "8px",
		inset: "10px",
		card: "12px",
		pill: "999px",
	},
	font: {
		sans: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
		mono: "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, 'Roboto Mono', 'DejaVu Sans Mono', 'Liberation Mono', monospace",
	},
} as const;

/**
 * Escapes HTML special characters for safe text nodes and double-quoted attributes.
 * Every attribute emitted uses double quotes, so leaving `'` unescaped keeps prose natural.
 */
export function escapeHtml(text: string): string {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Allows only http, https, or mailto links inside generated anchors. */
export function safeHref(url: string): string {
	const trimmed = url.trim();
	return /^(https?:|mailto:)/i.test(trimmed) ? escapeHtml(trimmed) : "#";
}
