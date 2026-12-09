/**
 * A connector's icon: the addresses Ponder reads, and the bytes it keeps. Nothing here
 * goes to the network.
 */
import { assert, describe, it } from "@effect/vitest";
import sharp from "sharp";
import { iconFrom, listedIcons } from "./icon.ts";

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
});
