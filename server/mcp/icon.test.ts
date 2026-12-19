/**
 * A connector's icon: the addresses Ponder reads, and the bytes it keeps. Nothing here
 * goes to the network.
 */
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import sharp from "sharp";
import { fetchIcon, htmlIcons, iconFrom, listedIcons } from "./icon.ts";

/** A 2×2 opaque PNG buffer for testing network icon loading without external fixtures. */
async function tinyPng() {
	return sharp({ create: { width: 2, height: 2, channels: 4, background: { r: 220, g: 38, b: 38, alpha: 1 } } })
		.png()
		.toBuffer();
}

/** An ICO file with one 2×2 32-bit bitmap, every pixel opaque red. */
function redIco() {
	const dib = Buffer.alloc(40 + 2 * 2 * 4);
	dib.writeUInt32LE(40, 0);
	dib.writeInt32LE(2, 4);
	dib.writeInt32LE(4, 8);
	dib.writeUInt16LE(32, 14);
	for (let at = 40; at < dib.length; at += 4) dib.set([0, 0, 255, 255], at);
	const head = Buffer.alloc(22);
	head.writeUInt16LE(1, 2);
	head.writeUInt16LE(1, 4);
	head.set([2, 2], 6);
	head.writeUInt32LE(dib.length, 14);
	head.writeUInt32LE(22, 18);
	return Buffer.concat([head, dib]);
}

describe("connector icons", () => {
	it("takes https and data: icons, rasters first", () => {
		const listed = listedIcons([
			{ src: "https://example.com/icon.svg", mimeType: "image/svg+xml" },
			{ src: "http://example.com/icon.png" },
			{ src: "file:///etc/passwd" },
			{ src: "https://example.com/icon.png", mimeType: "image/png" },
		]);
		assert.deepStrictEqual(listed, ["https://example.com/icon.png", "https://example.com/icon.svg"]);
	});

	it("draws an ICO's bitmap again as a PNG", async () => {
		const icon = await iconFrom(redIco(), "image/x-icon");
		const png = Buffer.from(icon!.replace("data:image/png;base64,", ""), "base64");
		const { data } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
		assert.deepStrictEqual([...data.subarray(0, 4)], [255, 0, 0, 255]);
	});

	it("keeps no icon for a page served in its place", async () => {
		assert.isUndefined(await iconFrom(Buffer.from("<!doctype html><title>Not found</title>"), "text/html"));
	});

	it("extracts head icon links, prefers light & larger rasters over dark/SVG, and blocks unsafe URLs", () => {
		const html = `<!doctype html><html><head>
			<!-- <link rel="icon" href="/commented.png"> -->
			<link rel="stylesheet" href="/app.css">
			<link rel="mask-icon" href="/safari.svg" color="#000">
			<link rel="icon" href="/assets/builder/images/frappe_white.png" media="(prefers-color-scheme: dark)">
			<link rel="icon" href="/assets/builder/images/frappe_black.png" media="(prefers-color-scheme: light)">
			<link rel="icon" href="/tiny.png" sizes="16x16">
			<link rel="apple-touch-icon" href="/apple.png?v=1&amp;size=lg">
			<link rel="icon" href="/vector.svg" type="image/svg+xml">
			<link rel="icon" href="http://insecure.example.com/downgrade.png">
			<link rel="icon" href="javascript:alert(1)">
		</head><body>
			<link rel="icon" href="/in-body.png">
		</body></html>`;

		assert.deepStrictEqual(htmlIcons(html, "https://hq.bwh.tech/"), [
			"https://hq.bwh.tech/apple.png?v=1&size=lg",
			"https://hq.bwh.tech/assets/builder/images/frappe_black.png",
			"https://hq.bwh.tech/tiny.png",
		]);

		// Keeps SVG when no more than two rasters precede it and handles shortcut icon.
		const shortcutHtml = `<head><link rel="shortcut icon" href="/files/bwh-favicon.png" type="image/x-icon"><link rel="icon" href="/logo.svg"></head>`;
		assert.deepStrictEqual(htmlIcons(shortcutHtml, "https://hq.bwh.tech/login"), [
			"https://hq.bwh.tech/files/bwh-favicon.png",
			"https://hq.bwh.tech/logo.svg",
		]);
	});

	it("falls back to root HTML <link rel=icon> when /favicon.ico 404s, even on large pages", async () => {
		const png = await tinyPng();
		const calls: string[] = [];
		const guardedFetch = (async (input: string | URL | Request) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			calls.push(url);
			if (url === "https://hq.bwh.tech/favicon.ico") return new Response("Not found", { status: 404, headers: { "content-type": "text/html" } });
			if (url === "https://hq.bwh.tech/") {
				const bigBody = "x".repeat(200_000);
				const html = `<!doctype html><html><head>
					<link rel="icon" href="/favicon.ico">
					<link rel="icon" href="/assets/builder/images/frappe_white.png" media="(prefers-color-scheme: dark)">
					<link rel="icon" href="/assets/builder/images/frappe_black.png" media="(prefers-color-scheme: light)">
				</head><body>${bigBody}</body></html>`;
				return new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
			}
			if (url === "https://hq.bwh.tech/assets/builder/images/frappe_black.png") {
				return new Response(new Uint8Array(png), { status: 200, headers: { "content-type": "image/png" } });
			}
			return new Response("Not found", { status: 404 });
		}) as typeof fetch;

		const icon = await Effect.runPromise(fetchIcon(guardedFetch, "https://hq.bwh.tech/api/method/mcp", []));
		assert.isTrue(icon?.startsWith("data:image/png;base64,"));
		// /favicon.ico is not retried even though the HTML re-listed it.
		assert.deepStrictEqual(calls, [
			"https://hq.bwh.tech/favicon.ico",
			"https://hq.bwh.tech/",
			"https://hq.bwh.tech/assets/builder/images/frappe_black.png",
		]);
	});

	it("does not fetch root HTML when /favicon.ico succeeds", async () => {
		const calls: string[] = [];
		const guardedFetch = (async (input: string | URL | Request) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			calls.push(url);
			if (url === "https://example.com/favicon.ico") {
				return new Response(new Uint8Array(redIco()), { status: 200, headers: { "content-type": "image/x-icon" } });
			}
			return new Response("unexpected", { status: 500 });
		}) as typeof fetch;

		const icon = await Effect.runPromise(fetchIcon(guardedFetch, "https://example.com/mcp", []));
		assert.isTrue(icon?.startsWith("data:image/png;base64,"));
		assert.deepStrictEqual(calls, ["https://example.com/favicon.ico"]);
	});

	it("handles SVG icons, PNG-inside-ICO, http/data links, and rejects oversized or corrupt images", async () => {
		const png = await tinyPng();

		// SVG icon returned as data URI; non-SVG XML rejected.
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>`;
		assert.isTrue((await iconFrom(Buffer.from(svg), "image/svg+xml"))?.startsWith("data:image/svg+xml;base64,"));
		assert.isUndefined(await iconFrom(Buffer.from("<html/>"), "image/svg+xml"));

		// ICO embedding a PNG payload decodes cleanly; truncated/corrupt buffers return undefined.
		const icoHead = Buffer.alloc(22);
		icoHead.writeUInt16LE(1, 2);
		icoHead.writeUInt16LE(1, 4);
		icoHead.set([2, 2], 6);
		icoHead.writeUInt32LE(png.length, 14);
		icoHead.writeUInt32LE(22, 18);
		const pngIco = Buffer.concat([icoHead, png]);
		assert.isTrue((await iconFrom(pngIco, "image/x-icon"))?.startsWith("data:image/png;base64,"));
		assert.isUndefined(await iconFrom(Buffer.from("tiny"), "image/x-icon"));
		assert.isUndefined(await iconFrom(Buffer.from("not-a-valid-image-buffer-123456"), "image/png"));

		// HTML icon links allow data:image/* and same-scheme http://, and ignore non-http/https base URLs.
		assert.deepStrictEqual(htmlIcons(`<head><link rel="icon" href="/a.png"></head>`, "ftp://example.com/"), []);
		assert.deepStrictEqual(
			htmlIcons(
				`<head><link rel="icon" href="data:image/png;base64,AAAA"><link rel="icon" href="http://local.test/a.png"><link rel="icon" href=""></head>`,
				"http://local.test/",
			),
			["data:image/png;base64,AAAA", "http://local.test/a.png"],
		);

		// Oversized responses (> 256 KB) are aborted cleanly without returning an icon.
		const huge = new Uint8Array(300_000);
		const guardedFetch = (async () => new Response(huge, { status: 200, headers: { "content-type": "image/png" } })) as typeof fetch;
		assert.isNull(await Effect.runPromise(fetchIcon(guardedFetch, "https://example.com/mcp", [])));
	});
});
