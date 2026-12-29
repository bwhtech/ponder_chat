/**
 * Writes a brotli (.br) and a gzip (.gz) copy beside each text file of the web build, at the
 * highest levels, for the server to send as they are (serveStatic's `precompressed` in
 * server/app.ts). Cloudflare compresses on the fly at a low level: the chat's stylesheet was
 * 68 KB that way, and is 48 KB at brotli's level 11. `npm run build` runs it after Vite.
 */
import { readdirSync, statSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";

const brotliAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

const ROOT = "dist";
const TEXT = /\.(m?js|css|svg|json|webmanifest|txt|html)$/;

const paths = [...walk(ROOT)].filter((file) => TEXT.test(file));
const stats = await Promise.all(
	paths.map(async (file) => {
		const data = await readFile(file);
		// Too small to gain from it.
		if (data.length < 1024) return { files: 0, before: 0, after: 0 };
		const [br, gz] = await Promise.all([
			brotliAsync(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: data.length } }),
			gzipAsync(data, { level: 9 }),
		]);
		await Promise.all([writeFile(`${file}.br`, br), writeFile(`${file}.gz`, gz)]);
		return { files: 1, before: data.length, after: br.length };
	}),
);

let files = 0;
let before = 0;
let after = 0;
for (const entry of stats) {
	files += entry.files;
	before += entry.before;
	after += entry.after;
}
console.log(`compress-web: ${files} files, ${Math.round(before / 1024)} KB, ${Math.round(after / 1024)} KB with brotli`);

function* walk(dir: string): Generator<string> {
	for (const name of readdirSync(dir)) {
		const file = join(dir, name);
		if (statSync(file).isDirectory()) yield* walk(file);
		else yield file;
	}
}
