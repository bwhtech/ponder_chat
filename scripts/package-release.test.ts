/**
 * The layered release packager (scripts/package-release.ts): verifies sandbox, web, native, and
 * server hashes, ensures each `.tar.zst` layer holds the right entries (excluding root
 * `node_modules`, `.br`/`.gz` duplicates, musl binaries, and sandbox caches), and checks that
 * `checksums.txt` and `release-manifest.json` match the unpacked tree.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CLI_SCRIPTS } from "./build-cli.ts";
import {
	buildReleaseManifest,
	computeNativeHash,
	computePyodideHash,
	computeSha256,
	computeWebHash,
	nativeTarballName,
	packageRelease,
	parseManifest,
	serverTarballName,
	webTarballName,
} from "./package-release.ts";

const made: string[] = [];
afterEach(() => {
	for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "package-release-"));
	made.push(dir);
	return dir;
}

function write(root: string, path: string, content: string): void {
	const file = join(root, path);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, content);
}

/** The shell's own answer, as deploy/release.sh computes it. */
function shellHash(root: string): string {
	return execFileSync("bash", ["-c", "cat sandbox/pyodide/package-lock.json sandbox/pyodide/packages.ts sandbox/pyodide/setup.sh | sha256sum | cut -c1-16"], {
		cwd: root,
		encoding: "utf8",
	}).trim();
}

function tarListZst(tarball: string): string[] {
	return execFileSync("tar", ["-I", "zstd -d", "-tf", tarball], { encoding: "utf8" })
		.split("\n")
		.filter(Boolean)
		.map((entry) => entry.replace(/^\.\//, "").replace(/\/$/, ""));
}

/** A checkout after `bun run build`, small: the files a release needs and the ones it leaves out. */
function fixture(): string {
	const root = tempDir();
	write(root, ".output/server/index.mjs", "export {};\n");
	write(root, ".output/server/package.json", '{"name":"traced-node-modules","type":"module"}\n');
	write(root, ".output/server/cli/bootstrap/dist/cli.mjs", "export async function setupDatabase() {}\n");
	write(root, ".output/server/cli/bootstrap/src/drizzle/migrations/0000_init.sql", "select 1;\n");
	write(root, ".output/server/cli/world-postgres/index.mjs", "export function createWorld() { return { ok: true }; }\n");
	for (const name of CLI_SCRIPTS) {
		write(root, `.output/server/cli/scripts/${name}.js`, `console.log("${name}");\n`);
	}
	write(root, ".output/server/node_modules/sharp/index.js", "module.exports = {};\n");
	write(root, ".output/server/node_modules/@img/sharp-linux-x64/sharp.node", "glibc-bin");
	write(root, ".output/server/node_modules/@img/sharp-linuxmusl-x64/sharp.node", "musl-bin");
	write(root, "dist/index.html", "<!doctype html>\n");
	write(root, "dist/index.html.br", "fake-br");
	write(root, "dist/index.html.gz", "fake-gz");
	write(root, "dist/assets/main-abc123.js", "console.log(1);\n");
	write(root, "dist/assets/main-abc123.js.br", "fake-br");
	write(root, "dist/assets/main-abc123.js.gz", "fake-gz");
	write(root, "deploy/release.sh", "#!/usr/bin/env bash\n");
	write(root, "deploy/Caddyfile", "{$DOMAIN} {}\n");
	write(root, "sandbox/pyodide/package-lock.json", '{"lockfileVersion":3}\n');
	write(root, "sandbox/pyodide/packages.ts", "export const PACKAGES = [];\n");
	write(root, "sandbox/pyodide/setup.sh", "#!/usr/bin/env bash\n");
	write(root, "sandbox/pyodide/runner.ts", "// runner\n");
	write(root, "sandbox/pyodide/deno.json", "{}\n");
	write(root, "sandbox/pyodide/vendor/pyodide.wasm", "big\n");
	write(root, "sandbox/pyodide/.deno/cache", "cache\n");
	write(root, "sandbox/pyodide/node_modules/pyodide/index.js", "module\n");
	write(root, "sandbox/pyodide/.hash", "0123456789abcdef\n");
	write(root, "scripts/invite.ts", "// raw source\n");
	write(root, "package.json", '{"name":"ponder-chat","type":"module"}\n');
	write(root, "bun.lock", "{}\n");
	write(root, "node_modules/huge-pkg/index.js", "// should never be packaged\n");
	write(root, "server/app.ts", "// raw server source\n");
	write(root, "shared/replies.ts", "// raw shared source\n");
	write(root, "web/main.ts", "// web source\n");
	return root;
}

describe("computePyodideHash", () => {
	it("is the first 16 hex characters of the sha256 of the three sandbox files, like deploy/release.sh", () => {
		const root = fixture();
		const hash = computePyodideHash(root);
		expect(hash).toMatch(/^[0-9a-f]{16}$/);
		expect(hash).toBe(shellHash(root));
	});

	it("matches the shell on this repo's own sandbox", () => {
		expect(computePyodideHash(process.cwd())).toBe(shellHash(process.cwd()));
	});

	it("changes when one of the files changes", () => {
		const root = fixture();
		const before = computePyodideHash(root);
		write(root, "sandbox/pyodide/packages.ts", "export const PACKAGES = ['numpy'];\n");
		expect(computePyodideHash(root)).not.toBe(before);
	});
});

describe("layer hashes", () => {
	it("computeWebHash ignores .br/.gz files and changes when raw dist changes", () => {
		const root = fixture();
		const before = computeWebHash(root);
		expect(before).toMatch(/^[0-9a-f]{16}$/);
		write(root, "dist/assets/main-abc123.js.br", "changed-br");
		expect(computeWebHash(root)).toBe(before);
		write(root, "dist/assets/main-abc123.js", "console.log(2);\n");
		expect(computeWebHash(root)).not.toBe(before);
	});

	it("computeNativeHash ignores linuxmusl files and reflects ABI and native file changes", () => {
		const root = fixture();
		const before = computeNativeHash(root, "linux", "x64", "137");
		expect(before).toMatch(/^[0-9a-f]{16}$/);
		write(root, ".output/server/node_modules/@img/sharp-linuxmusl-x64/sharp.node", "changed-musl");
		expect(computeNativeHash(root, "linux", "x64", "137")).toBe(before);
		expect(computeNativeHash(root, "linux", "x64", "141")).not.toBe(before);
		write(root, ".output/server/node_modules/@img/sharp-linux-x64/sharp.node", "new-glibc-bin");
		expect(computeNativeHash(root, "linux", "x64", "137")).not.toBe(before);
	});

	it("computeNativeHash returns null when .output/server/node_modules is absent", () => {
		const root = fixture();
		rmSync(join(root, ".output/server/node_modules"), { recursive: true });
		expect(computeNativeHash(root, "linux", "x64", "137")).toBeNull();
	});
});

describe("computeSha256", () => {
	it("is sha256sum's answer", () => {
		const root = tempDir();
		write(root, "file.txt", "hello\n");
		const expected = execFileSync("sha256sum", ["file.txt"], { cwd: root, encoding: "utf8" }).split(" ")[0];
		expect(computeSha256(join(root, "file.txt"))).toBe(expected);
	});
});

describe("buildReleaseManifest", () => {
	it("names the version, commit, sandbox hash and this Node's ABI and machine", () => {
		const builtAt = new Date("2026-12-07T10:00:00Z");
		const manifest = buildReleaseManifest({ version: "v0.4.0", commit: "abc123", pyodideHash: "0123456789abcdef", builtAt });
		expect(manifest).toEqual({
			version: "0.4.0",
			commit: "abc123",
			builtAt: "2026-12-07T10:00:00.000Z",
			nodeAbi: process.versions.modules,
			nodeVersion: process.version,
			arch: process.arch,
			platform: process.platform,
			pyodideHash: "0123456789abcdef",
			breakingWorkflowSteps: false,
		});
	});

	it("keeps a version without a leading v, and the breaking-steps flag", () => {
		const manifest = buildReleaseManifest({ version: "1.2.3-rc.1", commit: "def", pyodideHash: "x", breakingWorkflowSteps: true });
		expect(manifest.version).toBe("1.2.3-rc.1");
		expect(manifest.breakingWorkflowSteps).toBe(true);
	});

	it("refuses a version that is not a release version", () => {
		expect(() => buildReleaseManifest({ version: "../evil", commit: "abc", pyodideHash: "x" })).toThrow(/version/);
		expect(() => buildReleaseManifest({ version: "", commit: "abc", pyodideHash: "x" })).toThrow(/version/);
	});
});

describe("packageRelease", () => {
	it("packs split zstd layers, manifest, and checksums.txt without root node_modules, .br/.gz, or musl binaries", () => {
		const root = fixture();
		const out = join(tempDir(), "out");
		const result = packageRelease({ sourceDir: root, outDir: out, version: "v0.4.0", commit: "abc123", breakingWorkflowSteps: true });

		expect(result.manifest.layers).toBeDefined();
		const layers = result.manifest.layers!;
		const wantServer = serverTarballName("0.4.0", process.platform, process.arch);
		const wantWeb = webTarballName(layers.web.hash);
		const wantNative = nativeTarballName(layers.native!.hash, process.platform, process.arch);

		expect(layers.server.asset).toBe(wantServer);
		expect(layers.web.asset).toBe(wantWeb);
		expect(layers.native?.asset).toBe(wantNative);
		expect(result.serverTarball).toBe(join(out, wantServer));
		expect(result.webTarball).toBe(join(out, wantWeb));
		expect(result.nativeTarball).toBe(join(out, wantNative));

		// sha256sum -c agrees on every published file.
		const verifyOut = execFileSync("sha256sum", ["-c", "checksums.txt"], { cwd: out, encoding: "utf8" });
		for (const file of ["release-manifest.json", wantServer, wantWeb, wantNative]) {
			expect(verifyOut).toContain(`${file}: OK`);
			expect(result.sha256s[file]).toBe(computeSha256(join(out, file)));
		}

		// Server layer contents: bundled server + CLIs + shims, no root node_modules packages, no dist, no native.
		const serverEntries = tarListZst(result.serverTarball);
		for (const expected of [
			"release-manifest.json",
			".output/server/index.mjs",
			".output/server/cli/bootstrap/dist/cli.mjs",
			".output/server/cli/bootstrap/src/drizzle/migrations/0000_init.sql",
			".output/server/cli/world-postgres/index.mjs",
			".output/server/cli/scripts/invite.js",
			"deploy/release.sh",
			"deploy/Caddyfile",
			"sandbox/pyodide/package-lock.json",
			"sandbox/pyodide/packages.ts",
			"sandbox/pyodide/setup.sh",
			"sandbox/pyodide/runner.ts",
			"sandbox/pyodide/deno.json",
			"node_modules/.bin/bootstrap",
			"node_modules/.bin/tsx",
			"node_modules/@workflow/world-postgres/package.json",
			"node_modules/@workflow/world-postgres/index.mjs",
			"scripts/invite.ts",
			"scripts/admin.ts",
			"scripts/credits.ts",
			"scripts/rag-backfill.ts",
			"package.json",
		]) {
			expect(serverEntries).toContain(expected);
		}
		for (const left of [
			".output/server/node_modules",
			"dist",
			"node_modules/huge-pkg",
			"server",
			"shared",
			"bun.lock",
			"web",
			"sandbox/pyodide/vendor",
			"sandbox/pyodide/.deno",
			"sandbox/pyodide/node_modules",
			"sandbox/pyodide/.hash",
		]) {
			expect(serverEntries.filter((entry) => entry === left || entry.startsWith(`${left}/`))).toEqual([]);
		}

		// Web layer contents: raw dist/ only, no .br/.gz.
		const webEntries = tarListZst(result.webTarball);
		expect(webEntries).toContain("dist/index.html");
		expect(webEntries).toContain("dist/assets/main-abc123.js");
		expect(webEntries.filter((entry) => entry.endsWith(".br") || entry.endsWith(".gz"))).toEqual([]);

		// Native layer contents: glibc only, no linuxmusl.
		const nativeEntries = tarListZst(result.nativeTarball!);
		expect(nativeEntries).toContain(".output/server/node_modules/sharp/index.js");
		expect(nativeEntries).toContain(".output/server/node_modules/@img/sharp-linux-x64/sharp.node");
		expect(nativeEntries.filter((entry) => entry.includes("linuxmusl"))).toEqual([]);

		// Unpacking all 3 layers produces a complete release with runnable CLI shims.
		const unpacked = tempDir();
		for (const archive of [result.serverTarball, result.webTarball, result.nativeTarball!]) {
			execFileSync("tar", ["-I", "zstd -d", "-xf", archive, "-C", unpacked]);
		}
		const manifest = parseManifest(readFileSync(join(unpacked, "release-manifest.json"), "utf8"));
		expect(manifest).toEqual(result.manifest);
		expect(manifest.pyodideHash).toBe(shellHash(root));
		expect(readFileSync(join(unpacked, "scripts/invite.ts"), "utf8")).toContain("../.output/server/cli/scripts/invite.js");
		expect(execFileSync(join(unpacked, "node_modules/.bin/tsx"), [join(unpacked, "scripts/invite.ts")], { encoding: "utf8" }).trim()).toBe("invite");
		execFileSync(join(unpacked, "node_modules/.bin/bootstrap"), [], { cwd: unpacked, encoding: "utf8" });
		expect(
			execFileSync("node", ["-e", 'import("@workflow/world-postgres").then((m) => console.log(typeof m.createWorld))'], {
				cwd: unpacked,
				encoding: "utf8",
			}).trim(),
		).toBe("function");
	});

	it("keeps unchanged layer hashes stable across frontend-only and backend-only edits", () => {
		const root = fixture();
		const first = packageRelease({ sourceDir: root, outDir: join(tempDir(), "out1"), version: "v1.0.0", commit: "aaa" });

		// Frontend-only change: server and native hashes stay identical.
		write(root, "dist/assets/main-abc123.js", "console.log('frontend-edit');\n");
		const webOnly = packageRelease({ sourceDir: root, outDir: join(tempDir(), "out2"), version: "v1.0.1", commit: "bbb" });
		expect(webOnly.manifest.layers!.web.hash).not.toBe(first.manifest.layers!.web.hash);
		expect(webOnly.manifest.layers!.server.hash).toBe(first.manifest.layers!.server.hash);
		expect(webOnly.manifest.layers!.native!.hash).toBe(first.manifest.layers!.native!.hash);

		// Backend-only change: web and native hashes stay identical.
		write(root, ".output/server/index.mjs", "export const v = 2;\n");
		const serverOnly = packageRelease({ sourceDir: root, outDir: join(tempDir(), "out3"), version: "v1.0.2", commit: "ccc" });
		expect(serverOnly.manifest.layers!.server.hash).not.toBe(webOnly.manifest.layers!.server.hash);
		expect(serverOnly.manifest.layers!.web.hash).toBe(webOnly.manifest.layers!.web.hash);
		expect(serverOnly.manifest.layers!.native!.hash).toBe(webOnly.manifest.layers!.native!.hash);
	});

	it("refuses a checkout that was not built", () => {
		const root = fixture();
		rmSync(join(root, ".output"), { recursive: true });
		expect(() => packageRelease({ sourceDir: root, outDir: join(tempDir(), "out"), version: "0.4.0", commit: "abc" })).toThrow(/\.output/);
	});
});
