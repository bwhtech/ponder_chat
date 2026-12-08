/**
 * Packs a built checkout into a release tarball for ponder-ops (docs/ops-console-plan.md,
 * "Pre-built Ponder Chat release tarballs"). Run after `npm ci`, `npm run build` and
 * `npm prune --omit=dev`; .github/workflows/release.yml does that on every `v*` tag:
 *
 *   npx tsx scripts/package-release.ts --version v0.4.0 [--commit <sha>] [--out-dir release]
 *     [--source-dir .] [--breaking-workflow-steps]
 *
 * Writes ponder-chat-<version>-<platform>-<arch>.tar.gz and checksums.txt to the out dir.
 * The tarball's files sit at its root, so it unpacks straight into a release directory.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";

/**
 * What a release holds, from the checkout's root. The app runs from .output, but scripts/
 * (invite.ts, admin.ts, credits.ts) run with tsx and import server/ and shared/ as source.
 */
const ENTRIES = [".output", "dist", "deploy", "sandbox/pyodide", "scripts", "server", "shared", "package.json", "package-lock.json", "node_modules"];

/** Files that must be there, or the checkout was not built or pruned right. */
const REQUIRED = [".output/server/index.mjs", "dist/index.html", "node_modules/.bin/bootstrap", ...ENTRIES];

/**
 * Left out. The sandbox's installed packages are big, and the VM reuses the previous
 * release's when the hash matches (deploy/release.sh); `.hash` is written there after.
 */
const EXCLUDED = [
	"sandbox/pyodide/vendor",
	"sandbox/pyodide/.deno",
	"sandbox/pyodide/node_modules",
	"sandbox/pyodide/.hash",
	"node_modules/.cache",
	"node_modules/.nitro",
	"node_modules/.vite",
	"node_modules/.vite-temp",
	// The source's tests: tar's patterns match across slashes, so these reach every folder.
	"server/*.test.ts",
	"server/*.check.ts",
	"shared/*.test.ts",
	"scripts/*.test.ts",
];

/** The files deploy/release.sh hashes, in its order. */
const SANDBOX_FILES = ["sandbox/pyodide/package-lock.json", "sandbox/pyodide/packages.ts", "sandbox/pyodide/setup.sh"];

const VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/;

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
});
export type ReleaseManifest = z.infer<typeof ReleaseManifest>;

export type ManifestInput = {
	version: string;
	commit: string;
	pyodideHash: string;
	breakingWorkflowSteps?: boolean;
	builtAt?: Date;
};

export type PackageOptions = {
	sourceDir: string;
	outDir: string;
	version: string;
	commit: string;
	breakingWorkflowSteps?: boolean;
};

export type PackageResult = { tarball: string; checksums: string; sha256: string; manifest: ReleaseManifest };

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();

export function packageRelease(options: PackageOptions): PackageResult {
	const sourceDir = resolve(options.sourceDir);
	const outDir = resolve(options.outDir);
	assertBuilt(sourceDir);
	const manifest = buildReleaseManifest({
		version: options.version,
		commit: options.commit,
		pyodideHash: computePyodideHash(sourceDir),
		breakingWorkflowSteps: options.breakingWorkflowSteps,
	});
	mkdirSync(outDir, { recursive: true });
	const name = tarballName(manifest.version, manifest.platform, manifest.arch);
	const tarball = join(outDir, name);
	archive(sourceDir, manifest, tarball);
	const sha256 = computeSha256(tarball);
	const checksums = join(outDir, "checksums.txt");
	writeFileSync(checksums, `${sha256}  ${name}\n`);
	return { tarball, checksums, sha256, manifest };
}

export function buildReleaseManifest(input: ManifestInput): ReleaseManifest {
	return {
		version: normalizeVersion(input.version),
		commit: input.commit,
		builtAt: (input.builtAt ?? new Date()).toISOString(),
		nodeAbi: process.versions.modules,
		nodeVersion: process.version,
		arch: process.arch,
		platform: process.platform,
		pyodideHash: input.pyodideHash,
		breakingWorkflowSteps: input.breakingWorkflowSteps ?? false,
	};
}

/** The same as deploy/release.sh: `cat <files> | sha256sum | cut -c1-16`. */
export function computePyodideHash(sourceDir: string): string {
	const hash = createHash("sha256");
	for (const file of SANDBOX_FILES) hash.update(readFileSync(join(sourceDir, file)));
	return hash.digest("hex").slice(0, 16);
}

export function computeSha256(path: string): string {
	return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function tarballName(version: string, platform: string, arch: string): string {
	return `ponder-chat-${version}-${platform}-${arch}.tar.gz`;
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
		console.error("Usage: npx tsx scripts/package-release.ts --version <v1.2.3> [--commit <sha>] [--out-dir release] [--source-dir .] [--breaking-workflow-steps]");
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
	console.log(`${result.tarball}\n${result.sha256}\n${JSON.stringify(result.manifest, null, 2)}`);
	if (process.env.GITHUB_OUTPUT) {
		appendFileSync(process.env.GITHUB_OUTPUT, `version=${result.manifest.version}\ntarball=${result.tarball}\nchecksums=${result.checksums}\n`);
	}
}

/** A tag is `v1.2.3`; the release and its file name drop the `v`, as GoReleaser does for ponder-ops. */
function normalizeVersion(version: string): string {
	const bare = version.replace(/^v/, "");
	if (!VERSION.test(bare)) throw new Error(`Not a release version: "${version}". Use a tag such as v1.2.3.`);
	return bare;
}

function assertBuilt(sourceDir: string): void {
	const missing = REQUIRED.filter((path) => !existsSync(join(sourceDir, path)));
	if (missing.length > 0) throw new Error(`Missing in ${sourceDir}: ${missing.join(", ")}. Run npm ci and npm run build first.`);
}

/**
 * Tars the checkout's entries in place, and the manifest from a staging dir beside them:
 * copying node_modules to stage it would take longer than the build.
 */
function archive(sourceDir: string, manifest: ReleaseManifest, tarball: string): void {
	const stage = mkdtempSync(join(resolve(tarball, ".."), ".stage-"));
	try {
		writeFileSync(join(stage, "release-manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
		execFileSync("tar", [
			"--create",
			"--gzip",
			"--file",
			tarball,
			"--sort=name",
			"--owner=0",
			"--group=0",
			"--numeric-owner",
			...EXCLUDED.map((path) => `--exclude=${path}`),
			"-C",
			sourceDir,
			...ENTRIES,
			"-C",
			stage,
			"release-manifest.json",
		]);
	} finally {
		rmSync(stage, { recursive: true, force: true });
	}
}
