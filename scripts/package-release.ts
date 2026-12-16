/**
 * Packs a built checkout into content-addressed, zstd-compressed release layers for ponder-ops.
 * Run after `bun install --frozen-lockfile` and `bun run build` (which also runs `build:cli`);
 * `.github/workflows/release.yml` does that on every `v*` tag:
 *
 *   bun scripts/package-release.ts --version v1.2.3 [--commit <sha>] [--out-dir release]
 *     [--source-dir .] [--breaking-workflow-steps]
 *
 * Writes to `--out-dir`:
 *   - `release-manifest.json` (metadata + layer hashes/names for preflight diffing)
 *   - `ponder-chat-server-<version>-<platform>-<arch>.tar.zst` (Nitro server JS, bundled CLIs, deploy, pyodide descriptors)
 *   - `ponder-chat-web-<webHash>.tar.zst` (raw `dist/` without `.br`/`.gz`; VM precompresses only new files)
 *   - `ponder-chat-native-<nativeHash>-<platform>-<arch>.tar.zst` (glibc `.output/server/node_modules`, if present)
 *   - `checksums.txt` (sha256 for every file above)
 *
 * Each layer unpacks straight into the release root so ponder-ops can extract only changed layers
 * and hardlink/copy unchanged layers from the previous release on disk.
 */
import { execFileSync } from "node:child_process";
import { createHash, type Hash } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";
import { CLI_SCRIPTS } from "./build-cli.ts";

/** Files that must exist before packaging, or the checkout was not built right. */
const REQUIRED = [
	".output/server/index.mjs",
	".output/server/cli/bootstrap/dist/cli.mjs",
	".output/server/cli/bootstrap/src/drizzle/migrations",
	".output/server/cli/world-postgres/index.mjs",
	...CLI_SCRIPTS.map((name) => `.output/server/cli/scripts/${name}.js`),
	"dist/index.html",
	"deploy",
	"sandbox/pyodide/package-lock.json",
	"sandbox/pyodide/packages.ts",
	"sandbox/pyodide/setup.sh",
	"package.json",
];

/** Entries archived from the checkout into the server layer. */
const SERVER_ENTRIES = [".output", "deploy", "sandbox/pyodide", "package.json"];

/** Paths left out of the server layer (native addons go in their own layer; pyodide cache is reused on VM). */
const SERVER_EXCLUDED = [".output/server/node_modules", "sandbox/pyodide/vendor", "sandbox/pyodide/.deno", "sandbox/pyodide/node_modules", "sandbox/pyodide/.hash"];

/** The files deploy/release.sh hashes, in its order. */
const SANDBOX_FILES = ["sandbox/pyodide/package-lock.json", "sandbox/pyodide/packages.ts", "sandbox/pyodide/setup.sh"];

const VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/;

export const ReleaseLayer = z.object({
	asset: z.string(),
	hash: z.string(),
});
export type ReleaseLayer = z.infer<typeof ReleaseLayer>;

export const ReleaseLayers = z.object({
	server: ReleaseLayer,
	web: ReleaseLayer,
	native: ReleaseLayer.optional(),
});
export type ReleaseLayers = z.infer<typeof ReleaseLayers>;

export const ReleaseManifest = z.object({
	version: z.string(),
	commit: z.string(),
	builtAt: z.string(),
	/** process.versions.modules: ponder-ops refuses a release built for another ABI. */
	nodeAbi: z.string(),
	nodeVersion: z.string(),
	arch: z.string(),
	platform: z.string(),
	pyodideHash: z.string(),
	breakingWorkflowSteps: z.boolean(),
	layers: ReleaseLayers.optional(),
});
export type ReleaseManifest = z.infer<typeof ReleaseManifest>;

export type ManifestInput = {
	version: string;
	commit: string;
	pyodideHash: string;
	breakingWorkflowSteps?: boolean;
	builtAt?: Date;
	layers?: ReleaseLayers;
	nodeAbi?: string;
	nodeVersion?: string;
};

export type PackageOptions = {
	sourceDir: string;
	outDir: string;
	version: string;
	commit: string;
	breakingWorkflowSteps?: boolean;
};

export type PackageResult = {
	manifestPath: string;
	serverTarball: string;
	webTarball: string;
	nativeTarball?: string;
	checksums: string;
	sha256s: Record<string, string>;
	manifest: ReleaseManifest;
};

export function packageRelease(options: PackageOptions): PackageResult {
	const sourceDir = resolve(options.sourceDir);
	const outDir = resolve(options.outDir);
	assertBuilt(sourceDir);

	const version = normalizeVersion(options.version);
	const { platform, arch } = process;
	const { nodeAbi, nodeVersion } = readNodeRuntime();

	mkdirSync(outDir, { recursive: true });
	const stage = mkdtempSync(join(outDir, ".stage-"));

	try {
		writeCliShims(stage);

		const webHash = computeWebHash(sourceDir);
		const nativeHash = computeNativeHash(sourceDir, platform, arch, nodeAbi);
		const serverHash = computeServerHash(sourceDir, stage);

		const serverAsset = serverTarballName(version, platform, arch);
		const webAsset = webTarballName(webHash);
		const nativeAsset = nativeHash ? nativeTarballName(nativeHash, platform, arch) : undefined;

		const layers: ReleaseLayers = {
			server: { asset: serverAsset, hash: serverHash },
			web: { asset: webAsset, hash: webHash },
			...(nativeHash && nativeAsset ? { native: { asset: nativeAsset, hash: nativeHash } } : {}),
		};

		const manifest = buildReleaseManifest({
			version,
			commit: options.commit,
			pyodideHash: computePyodideHash(sourceDir),
			breakingWorkflowSteps: options.breakingWorkflowSteps,
			layers,
			nodeAbi,
			nodeVersion,
		});

		const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
		writeFileSync(join(stage, "release-manifest.json"), manifestJson);
		const manifestPath = join(outDir, "release-manifest.json");
		writeFileSync(manifestPath, manifestJson);

		const serverTarball = join(outDir, serverAsset);
		archiveZst(serverTarball, [
			...SERVER_EXCLUDED.map((path) => `--exclude=${path}`),
			"-C",
			sourceDir,
			...SERVER_ENTRIES,
			"-C",
			stage,
			"node_modules",
			"scripts",
			"release-manifest.json",
		]);

		const webTarball = join(outDir, webAsset);
		archiveZst(webTarball, ["--exclude=*.br", "--exclude=*.gz", "-C", sourceDir, "dist"]);

		let nativeTarball: string | undefined;
		if (nativeAsset) {
			nativeTarball = join(outDir, nativeAsset);
			archiveZst(nativeTarball, ["--exclude=*linuxmusl*", "-C", sourceDir, ".output/server/node_modules"]);
		}

		const files: [string, string][] = [
			["release-manifest.json", manifestPath],
			[serverAsset, serverTarball],
			[webAsset, webTarball],
		];
		if (nativeAsset && nativeTarball) files.push([nativeAsset, nativeTarball]);
		files.sort(([a], [b]) => a.localeCompare(b));

		const sha256s: Record<string, string> = {};
		const lines: string[] = [];
		for (const [name, filePath] of files) {
			const sum = computeSha256(filePath);
			sha256s[name] = sum;
			lines.push(`${sum}  ${name}\n`);
		}
		const checksums = join(outDir, "checksums.txt");
		writeFileSync(checksums, lines.join(""));

		return { manifestPath, serverTarball, webTarball, nativeTarball, checksums, sha256s, manifest };
	} finally {
		rmSync(stage, { recursive: true, force: true });
	}
}

export function buildReleaseManifest(input: ManifestInput): ReleaseManifest {
	const runtime = input.nodeAbi && input.nodeVersion ? { nodeAbi: input.nodeAbi, nodeVersion: input.nodeVersion } : readNodeRuntime();
	return {
		version: normalizeVersion(input.version),
		commit: input.commit,
		builtAt: (input.builtAt ?? new Date()).toISOString(),
		nodeAbi: runtime.nodeAbi,
		nodeVersion: runtime.nodeVersion,
		arch: process.arch,
		platform: process.platform,
		pyodideHash: input.pyodideHash,
		breakingWorkflowSteps: input.breakingWorkflowSteps ?? false,
		...(input.layers ? { layers: input.layers } : {}),
	};
}

const NodeRuntime = z.object({ nodeAbi: z.string(), nodeVersion: z.string() });
let cachedNodeRuntime: { nodeAbi: string; nodeVersion: string } | undefined;

/**
 * Returns the host `node` binary's ABI and version. When this script is executed under Bun,
 * `process.versions.modules` reports Bun's own ABI rather than Node's, which would mismatch the VM.
 */
export function readNodeRuntime(): { nodeAbi: string; nodeVersion: string } {
	if (!("bun" in process.versions)) {
		return { nodeAbi: process.versions.modules, nodeVersion: process.version };
	}
	if (!cachedNodeRuntime) {
		const raw = execFileSync("node", ["-p", "JSON.stringify({nodeAbi: process.versions.modules, nodeVersion: process.version})"], { encoding: "utf8" }).trim();
		cachedNodeRuntime = NodeRuntime.parse(JSON.parse(raw));
	}
	return cachedNodeRuntime;
}

/** The same as deploy/release.sh: `cat <files> | sha256sum | cut -c1-16`. */
export function computePyodideHash(sourceDir: string): string {
	const hash = createHash("sha256");
	for (const file of SANDBOX_FILES) hash.update(readFileSync(join(sourceDir, file)));
	return hash.digest("hex").slice(0, 16);
}

/** Content hash of raw `dist/` files (excluding `.br` and `.gz` precompressed copies). */
export function computeWebHash(sourceDir: string): string {
	const hash = createHash("sha256");
	hashTree(hash, sourceDir, "dist", (rel) => rel.endsWith(".br") || rel.endsWith(".gz"));
	return hash.digest("hex").slice(0, 16);
}

/**
 * Content hash of glibc `.output/server/node_modules/` plus platform/arch/ABI, or null when no
 * native modules exist. Excluding `*linuxmusl*` drops the unused musl copy of libvips on Ubuntu.
 */
export function computeNativeHash(sourceDir: string, platform: string, arch: string, nodeAbi: string): string | null {
	const nativeRoot = join(sourceDir, ".output", "server", "node_modules");
	if (!existsSync(nativeRoot)) return null;
	const hash = createHash("sha256");
	hash.update(`${platform}\0${arch}\0${nodeAbi}\0`);
	const count = hashTree(hash, sourceDir, ".output/server/node_modules", (rel) => rel.includes("linuxmusl"));
	if (count === 0) return null;
	return hash.digest("hex").slice(0, 16);
}

/** Content hash of the server layer (excluding `release-manifest.json` so version-only bumps stay cacheable). */
export function computeServerHash(sourceDir: string, stageDir: string): string {
	const hash = createHash("sha256");
	const skip = (rel: string): boolean => SERVER_EXCLUDED.some((ex) => rel === ex || rel.startsWith(`${ex}/`));
	for (const entry of SERVER_ENTRIES) {
		hashTree(hash, sourceDir, entry, skip);
	}
	for (const entry of ["node_modules", "scripts"]) {
		if (existsSync(join(stageDir, entry))) hashTree(hash, stageDir, entry, () => false);
	}
	return hash.digest("hex").slice(0, 16);
}

export function computeSha256(path: string): string {
	return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** Legacy monolithic tarball name (retained for backward-compatibility tests/docs). */
export function tarballName(version: string, platform: string, arch: string): string {
	return `ponder-chat-${version}-${platform}-${arch}.tar.gz`;
}

export function serverTarballName(version: string, platform: string, arch: string): string {
	return `ponder-chat-server-${version}-${platform}-${arch}.tar.zst`;
}

export function webTarballName(webHash: string): string {
	return `ponder-chat-web-${webHash}.tar.zst`;
}

export function nativeTarballName(nativeHash: string, platform: string, arch: string): string {
	return `ponder-chat-native-${nativeHash}-${platform}-${arch}.tar.zst`;
}

export function parseManifest(json: string): ReleaseManifest {
	return ReleaseManifest.parse(JSON.parse(json));
}

function main(): void {
	const { values } = parseArgs({
		options: {
			version: { type: "string" },
			commit: { type: "string" },
			"out-dir": { type: "string", default: "release" },
			"source-dir": { type: "string", default: "." },
			"breaking-workflow-steps": { type: "boolean", default: false },
		},
	});
	if (!values.version) {
		console.error("Usage: bun scripts/package-release.ts --version <v1.2.3> [--commit <sha>] [--out-dir release] [--source-dir .] [--breaking-workflow-steps]");
		process.exit(1);
	}
	const sourceDir = values["source-dir"];
	const result = packageRelease({
		sourceDir,
		outDir: values["out-dir"],
		version: values.version,
		commit: values.commit ?? execFileSync("git", ["rev-parse", "HEAD"], { cwd: sourceDir, encoding: "utf8" }).trim(),
		breakingWorkflowSteps: values["breaking-workflow-steps"],
	});
	console.log(JSON.stringify({ manifest: result.manifest, sha256s: result.sha256s }, null, 2));
	if (process.env.GITHUB_OUTPUT) {
		const lines = [
			`version=${result.manifest.version}`,
			`manifest=${result.manifestPath}`,
			`server=${result.serverTarball}`,
			`web=${result.webTarball}`,
			`native=${result.nativeTarball ?? ""}`,
			`checksums=${result.checksums}`,
		];
		appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
	}
}

/**
 * Creates tiny shims in the staging directory so existing commands (`npx --no-install bootstrap`,
 * `node_modules/.bin/tsx scripts/invite.ts`, `node scripts/invite.ts`) keep working on VMs without
 * shipping root `node_modules/` or raw `server/` source.
 */
function writeCliShims(stage: string): void {
	const binDir = join(stage, "node_modules", ".bin");
	mkdirSync(binDir, { recursive: true });

	const bootstrapBin = join(binDir, "bootstrap");
	writeFileSync(bootstrapBin, '#!/usr/bin/env node\nimport { setupDatabase } from "../../.output/server/cli/bootstrap/dist/cli.mjs";\nawait setupDatabase();\n');
	chmodSync(bootstrapBin, 0o755);

	const tsxBin = join(binDir, "tsx");
	writeFileSync(tsxBin, '#!/usr/bin/env bash\nexec node "$@"\n');
	chmodSync(tsxBin, 0o755);

	// workflow/runtime dynamically loads process.env.WORKFLOW_TARGET_WORLD ("@workflow/world-postgres")
	// from the release root; shim it to the bundled ESM build so root node_modules stays empty.
	const worldDir = join(stage, "node_modules", "@workflow", "world-postgres");
	mkdirSync(worldDir, { recursive: true });
	writeFileSync(
		join(worldDir, "package.json"),
		`${JSON.stringify({ name: "@workflow/world-postgres", type: "module", main: "./index.mjs", exports: { ".": "./index.mjs" } }, null, 2)}\n`,
	);
	writeFileSync(join(worldDir, "index.mjs"), 'export * from "../../../.output/server/cli/world-postgres/index.mjs";\n');

	const scriptsDir = join(stage, "scripts");
	mkdirSync(scriptsDir, { recursive: true });
	for (const name of CLI_SCRIPTS) {
		writeFileSync(join(scriptsDir, `${name}.ts`), `import "../.output/server/cli/scripts/${name}.js";\n`);
	}
}

function hashTree(hash: Hash, rootDir: string, relRoot: string, exclude: (rel: string) => boolean): number {
	const full = join(rootDir, relRoot);
	if (!existsSync(full) || exclude(relRoot)) return 0;
	const st = lstatSync(full);
	if (st.isSymbolicLink()) {
		hash.update(`l\0${relRoot}\0${readlinkSync(full)}\0`);
		return 1;
	}
	if (st.isFile()) {
		const execBit = (st.mode & 0o111) !== 0 ? "x" : "-";
		hash.update(`f\0${relRoot}\0${execBit}\0`);
		hash.update(readFileSync(full));
		hash.update("\0");
		return 1;
	}
	if (st.isDirectory()) {
		let count = 0;
		const names = readdirSync(full).sort();
		for (const name of names) {
			count += hashTree(hash, rootDir, posix.join(relRoot, name), exclude);
		}
		return count;
	}
	return 0;
}

/** A tag is `v1.2.3`; the release and its file name drop the `v`, as GoReleaser does for ponder-ops. */
function normalizeVersion(version: string): string {
	const bare = version.replace(/^v/, "");
	if (!VERSION.test(bare)) throw new Error(`Not a release version: "${version}". Use a tag such as v1.2.3.`);
	return bare;
}

function assertBuilt(sourceDir: string): void {
	const missing = REQUIRED.filter((path) => !existsSync(join(sourceDir, path)));
	if (missing.length > 0) throw new Error(`Missing in ${sourceDir}: ${missing.join(", ")}. Run bun install and bun run build first.`);
}

function archiveZst(tarball: string, tarArgs: string[]): void {
	execFileSync("tar", ["--create", "-I", "zstd -10", "--file", tarball, "--sort=name", "--owner=0", "--group=0", "--numeric-owner", ...tarArgs]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
