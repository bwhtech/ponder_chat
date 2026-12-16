/**
 * Bundles the production CLI commands into `.output/server/cli/` so release archives do not need
 * root `node_modules/`, `tsx`, or raw `server/` source:
 *
 * - `.output/server/cli/scripts/{invite,admin,credits,rag-backfill}.js` (shared ESM chunks)
 * - `.output/server/cli/bootstrap/dist/cli.mjs` + `src/drizzle/migrations/` (`@workflow/world-postgres`)
 * - `.output/server/cli/world-postgres/index.mjs` (runtime world loaded via `WORKFLOW_TARGET_WORLD`)
 *
 * Placing them under `.output/server/cli/` lets Node resolve traced native addons (`sharp`,
 * `cbor-extract`) straight from `.output/server/node_modules/`.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";

/** Production operational scripts bundled into every release. */
export const CLI_SCRIPTS = ["invite", "admin", "credits", "rag-backfill"] as const;

const TracedPackage = z.object({
	dependencies: z.record(z.string(), z.string()).optional(),
});

const DEFAULT_EXTERNALS = ["sharp", "cbor-extract"];

// Whitespace-only minification: both --minify-identifiers and --minify-syntax rename or drop
// pg's `class BoundPool extends Pool` name, breaking drizzle-orm's `constructor.name.includes("Pool")`
// check when two copies of `pg` are bundled (sending BEGIN/queries/COMMIT to different pool connections).
const MINIFY_FLAGS = ["--minify-whitespace"];

/** Bundles `@workflow/world-postgres` into a standalone ESM entry for release archives. */
export function bundleWorldPostgres(root: string, outFile: string, externals: string[]): void {
	const worldPostgresEntry = join(root, "node_modules", "@workflow", "world-postgres", "dist", "index.js");
	if (!existsSync(worldPostgresEntry)) {
		throw new Error(`Missing ${worldPostgresEntry}. Run bun install first.`);
	}
	mkdirSync(dirname(outFile), { recursive: true });
	const externalFlags = externals.flatMap((pkg) => ["--external", pkg]);
	execFileSync("bun", ["build", "--target=node", "--format=esm", ...MINIFY_FLAGS, "--external", "typescript", ...externalFlags, "--outfile", outFile, worldPostgresEntry], {
		cwd: root,
		stdio: "inherit",
	});
}

export function buildCli(sourceDir: string): void {
	const root = resolve(sourceDir);
	const cliRoot = join(root, ".output", "server", "cli");
	const scriptsOut = join(cliRoot, "scripts");
	const bootstrapDist = join(cliRoot, "bootstrap", "dist");
	const bootstrapMigrations = join(cliRoot, "bootstrap", "src", "drizzle", "migrations");
	const worldPostgresOut = join(cliRoot, "world-postgres");

	const externals = readTracedExternals(root);
	const bootstrapEntry = join(root, "node_modules", "@workflow", "world-postgres", "dist", "cli.js");
	const worldPostgresEntry = join(root, "node_modules", "@workflow", "world-postgres", "dist", "index.js");
	const migrationsSrc = join(root, "node_modules", "@workflow", "world-postgres", "src", "drizzle", "migrations");

	if (!existsSync(bootstrapEntry)) {
		throw new Error(`Missing ${bootstrapEntry}. Run bun install first.`);
	}
	if (!existsSync(worldPostgresEntry)) {
		throw new Error(`Missing ${worldPostgresEntry}. Run bun install first.`);
	}
	if (!existsSync(migrationsSrc)) {
		throw new Error(`Missing ${migrationsSrc}. Run bun install first.`);
	}

	rmSync(cliRoot, { recursive: true, force: true });
	mkdirSync(scriptsOut, { recursive: true });
	mkdirSync(bootstrapDist, { recursive: true });
	mkdirSync(worldPostgresOut, { recursive: true });

	const scriptEntries = CLI_SCRIPTS.map((name) => join(root, "scripts", `${name}.ts`));
	const externalFlags = externals.flatMap((pkg) => ["--external", pkg]);

	execFileSync("bun", ["build", "--target=node", "--format=esm", "--splitting", ...MINIFY_FLAGS, ...externalFlags, "--outdir", scriptsOut, ...scriptEntries], {
		cwd: root,
		stdio: "inherit",
	});

	execFileSync(
		"bun",
		[
			"build",
			"--target=node",
			"--format=esm",
			...MINIFY_FLAGS,
			// graphile-worker's optional config loader references typescript; bootstrap only runs SQL migrations.
			"--external",
			"typescript",
			"--outfile",
			join(bootstrapDist, "cli.mjs"),
			bootstrapEntry,
		],
		{ cwd: root, stdio: "inherit" },
	);

	bundleWorldPostgres(root, join(worldPostgresOut, "index.mjs"), externals);

	cpSync(migrationsSrc, bootstrapMigrations, { recursive: true });
}

function readTracedExternals(root: string): string[] {
	const tracedPath = join(root, ".output", "server", "package.json");
	const names = new Set<string>(DEFAULT_EXTERNALS);
	if (existsSync(tracedPath)) {
		const parsed = TracedPackage.parse(JSON.parse(readFileSync(tracedPath, "utf8")));
		for (const name of Object.keys(parsed.dependencies ?? {})) names.add(name);
	}
	return [...names].sort();
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	buildCli(process.cwd());
}
