/**
 * The release tarball (scripts/package-release.ts): the sandbox hash is the one deploy/release.sh
 * computes, the manifest names this Node and machine, and a package of a small fixture holds the
 * right files, leaves out the sandbox's installed packages, and matches its checksums.txt.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildReleaseManifest, computePyodideHash, computeSha256, packageRelease, parseManifest, tarballName } from "./package-release.ts";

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

/** A checkout after `npm run build`, small: the files a release needs and the ones it leaves out. */
function fixture(): string {
	const root = tempDir();
	write(root, ".output/server/index.mjs", "export {};\n");
	write(root, "dist/index.html", "<!doctype html>\n");
	write(root, "dist/assets/main-abc123.js", "console.log(1);\n");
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
	write(root, "scripts/invite.ts", "// invite\n");
	write(root, "package.json", '{"name":"ponder-chat"}\n');
	write(root, "package-lock.json", '{"lockfileVersion":3}\n');
	write(root, "node_modules/@workflow/world-postgres/bin/bootstrap.js", "#!/usr/bin/env node\n");
	mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
	symlinkSync("../@workflow/world-postgres/bin/bootstrap.js", join(root, "node_modules/.bin/bootstrap"));
	write(root, "node_modules/.cache/junk", "junk\n");
	// The scripts import the server's source.
	write(root, "server/app.ts", "// source\n");
	write(root, "shared/replies.ts", "// source\n");
	// Not part of a release.
	write(root, "server/people/Invites.test.ts", "// test\n");
	write(root, "server/workflow/loop.check.ts", "// check\n");
	write(root, "shared/replies.test.ts", "// test\n");
	write(root, "scripts/package-release.test.ts", "// test\n");
	write(root, "web/main.ts", "// source\n");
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
	it("makes the tarball and checksums.txt, with the release's files and without the sandbox's installed packages", () => {
		const root = fixture();
		const out = join(tempDir(), "out");
		const result = packageRelease({ sourceDir: root, outDir: out, version: "v0.4.0", commit: "abc123", breakingWorkflowSteps: true });

		const name = tarballName("0.4.0", process.platform, process.arch);
		expect(name).toBe(`ponder-chat-0.4.0-${process.platform}-${process.arch}.tar.gz`);
		expect(result.tarball).toBe(join(out, name));
		expect(result.checksums).toBe(join(out, "checksums.txt"));
		expect(result.sha256).toBe(computeSha256(result.tarball));
		expect(readFileSync(result.checksums, "utf8")).toBe(`${result.sha256}  ${name}\n`);
		// sha256sum -c agrees.
		expect(execFileSync("sha256sum", ["-c", "checksums.txt"], { cwd: out, encoding: "utf8" })).toContain(`${name}: OK`);

		const entries = execFileSync("tar", ["-tzf", result.tarball], { encoding: "utf8" })
			.split("\n")
			.filter(Boolean)
			.map((entry) => entry.replace(/^\.\//, "").replace(/\/$/, ""));
		for (const expected of [
			"release-manifest.json",
			".output/server/index.mjs",
			"dist/index.html",
			"dist/assets/main-abc123.js",
			"deploy/release.sh",
			"deploy/Caddyfile",
			"sandbox/pyodide/package-lock.json",
			"sandbox/pyodide/packages.ts",
			"sandbox/pyodide/setup.sh",
			"sandbox/pyodide/runner.ts",
			"sandbox/pyodide/deno.json",
			"scripts/invite.ts",
			"server/app.ts",
			"shared/replies.ts",
			"package.json",
			"package-lock.json",
			"node_modules/@workflow/world-postgres/bin/bootstrap.js",
			"node_modules/.bin/bootstrap",
		]) {
			expect(entries).toContain(expected);
		}
		for (const left of ["sandbox/pyodide/vendor", "sandbox/pyodide/.deno", "sandbox/pyodide/node_modules", "sandbox/pyodide/.hash", "node_modules/.cache", "web"]) {
			expect(entries.filter((entry) => entry === left || entry.startsWith(`${left}/`))).toEqual([]);
		}
		expect(entries.filter((entry) => /\.(test|check)\.ts$/.test(entry))).toEqual([]);

		// Unpacked: the manifest is the one returned, and node_modules/.bin keeps its link.
		const unpacked = tempDir();
		execFileSync("tar", ["-xzf", result.tarball, "-C", unpacked]);
		const manifest = parseManifest(readFileSync(join(unpacked, "release-manifest.json"), "utf8"));
		expect(manifest).toEqual(result.manifest);
		expect(manifest.version).toBe("0.4.0");
		expect(manifest.commit).toBe("abc123");
		expect(manifest.pyodideHash).toBe(shellHash(root));
		expect(manifest.breakingWorkflowSteps).toBe(true);
		expect(readFileSync(join(unpacked, "node_modules/.bin/bootstrap"), "utf8")).toBe("#!/usr/bin/env node\n");
	});

	it("refuses a checkout that was not built", () => {
		const root = fixture();
		rmSync(join(root, ".output"), { recursive: true });
		expect(() => packageRelease({ sourceDir: root, outDir: join(tempDir(), "out"), version: "0.4.0", commit: "abc" })).toThrow(/\.output/);
	});
});
