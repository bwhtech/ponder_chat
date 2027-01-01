import { MAX_DASHBOARD_CURRENT_PATH, MAX_DASHBOARD_PATH } from "../../../shared/dashboards.ts";

/**
 * A Dashboard's addresses, checked without a network or a database (Dashboards.ts).
 * A Dashboard keeps a path on its Connector's site, never a whole address: the frame can
 * only ever ask that site for it (server/embed/).
 */

export type PathProblem = "path-invalid" | "path-off-origin" | "path-too-long";

function hasControl(text: string) {
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		if (code < 0x20 || code === 0x7f) return true;
	}
	return false;
}

function stripControl(text: string) {
	let out = "";
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		if (code >= 0x20 && code !== 0x7f) out += text[i];
	}
	return out;
}

/**
 * What the person typed, as the path the Dashboard keeps: a path that starts with one `/`,
 * or a whole http(s) address on exactly the Connector's origin. Either way the result is
 * the path, its query and its hash.
 */
export function dashboardPath(input: string, connectorOrigin: string): { path: string } | { problem: PathProblem } {
	const text = input.trim();
	if (!text || hasControl(text)) return { problem: "path-invalid" };
	let url: URL;
	if (text.startsWith("/")) {
		// "//host/x" and "/\host/x" are addresses of another host, written short.
		if (/^\/[/\\]/.test(text)) return { problem: "path-invalid" };
		url = new URL(text, connectorOrigin);
	} else if (/^https?:\/\//i.test(text)) {
		try {
			url = new URL(text);
		} catch {
			return { problem: "path-invalid" };
		}
		if (url.username || url.password) return { problem: "path-invalid" };
	} else {
		return { problem: "path-invalid" };
	}
	if (url.origin !== connectorOrigin) return { problem: "path-off-origin" };
	const path = `${url.pathname}${url.search}${url.hash}`;
	return path.length > MAX_DASHBOARD_PATH ? { problem: "path-too-long" } : { path };
}

/**
 * The path that the page says the frame shows now, for a chat turn (POST /api/chat): it
 * comes from the browser, so it is only ever a path on the frame's own site, one line,
 * and short. Undefined when it is not one.
 */
export function currentPath(input: string | undefined): string | undefined {
	if (input === undefined) return undefined;
	const text = stripControl(input).trim();
	if (!text.startsWith("/") || /^\/[/\\]/.test(text)) return undefined;
	return text.slice(0, MAX_DASHBOARD_CURRENT_PATH);
}

/** The origin of a Connector's MCP address: the Frappe site that the Dashboard shows. */
export function frappeOriginOf(mcpUrl: string) {
	return new URL(mcpUrl).origin;
}
