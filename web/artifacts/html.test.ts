import { describe, expect, it } from "vitest";
import { ARTIFACT_CDNS } from "../../shared/cdns";
import { framedPage, HTML_SANDBOX } from "./html";

describe("web/artifacts/html", () => {
	it("exposes a sandbox allowing scripts and forms without same-origin", () => {
		expect(HTML_SANDBOX).toBe("allow-scripts allow-forms");
	});

	it("prepends doctype and CSP meta when input has no doctype", () => {
		const result = framedPage("<div>Hello</div>");
		expect(result.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy" content="')).toBe(true);
		expect(result.endsWith("<div>Hello</div>")).toBe(true);
		for (const cdn of ARTIFACT_CDNS) {
			expect(result).toContain(cdn);
		}
		expect(result).toContain("default-src 'none'");
		expect(result).toContain("https://cdn.tailwindcss.com");
		expect(result).toContain("https://fonts.googleapis.com");
		expect(result).toContain("https://fonts.gstatic.com");
		expect(result).toContain("form-action 'none'");
		expect(result).toContain("base-uri 'none'");
		expect(result).toContain("worker-src blob:");
		expect(result).toContain("media-src data: blob:");
	});

	it("inserts CSP meta immediately after an existing doctype with optional leading whitespace", () => {
		const html = '  <!DOCTYPE html>\n<html><body><p>App</p></body></html>';
		const result = framedPage(html);
		expect(result.startsWith('  <!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="')).toBe(true);
		expect(result.endsWith("\n<html><body><p>App</p></body></html>")).toBe(true);
		expect(result.match(/<!doctype/gi)).toHaveLength(1);
	});
});
