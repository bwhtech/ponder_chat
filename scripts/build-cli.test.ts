/**
 * The bundled `@workflow/world-postgres` runtime world (scripts/build-cli.ts): ensures minification
 * never strips `pg`'s `BoundPool` class name, so `drizzle-orm` still checks out one pool connection
 * per transaction even when two copies of `pg` are bundled.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { bundleWorldPostgres } from "./build-cli.ts";

const ProbeResult = z.object({
	ctor: z.string(),
	connected: z.number(),
	released: z.number(),
	clientQueries: z.array(z.string()),
	poolQueries: z.array(z.string()),
});

const made: string[] = [];
afterEach(() => {
	for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("bundleWorldPostgres", () => {
	it("keeps pg BoundPool class name so drizzle transactions check out a single pool connection", () => {
		const dir = mkdtempSync(join(tmpdir(), "build-cli-"));
		made.push(dir);
		const outFile = join(dir, "index.mjs");
		bundleWorldPostgres(process.cwd(), outFile, ["sharp", "cbor-extract"]);

		const source = readFileSync(outFile, "utf8");
		expect(source).toContain("class BoundPool");

		// Execute the real bundled world in Node with a top-level pg.Pool (different pg copy than
		// @workflow/world-postgres's pg@8.20.0), so drizzle must rely on constructor.name.includes("Pool").
		const probe = `
			import { Pool } from "pg";
			const mod = await import(${JSON.stringify(pathToFileURL(outFile).href)});
			const pool = new Pool({ connectionString: "postgres://nobody:nothing@127.0.0.1:9/none" });
			let connected = 0;
			let released = 0;
			const clientQueries = [];
			const poolQueries = [];
			pool.connect = async () => {
				connected++;
				return {
					async query(q) {
						const text = typeof q === "string" ? q : q.text;
						clientQueries.push(text);
						if (/^(begin|commit|rollback)/i.test(text)) return { rows: [] };
						throw new Error("stop-after-begin");
					},
					release() { released++; },
				};
			};
			pool.query = async (q) => {
				poolQueries.push(typeof q === "string" ? q : q.text);
				return { rows: [] };
			};
			const world = mod.createWorld({ pool });
			await world.events.create(null, {
				eventType: "run_created",
				specVersion: 8,
				eventData: { deploymentId: "d", workflowName: "w", input: new Uint8Array() },
			}).catch(() => {});
			console.log(JSON.stringify({ ctor: Object.getPrototypeOf(pool).constructor.name, connected, released, clientQueries, poolQueries }));
			process.exit(0);
		`;
		const raw = execFileSync("node", ["--input-type=module", "-e", probe], { cwd: process.cwd(), encoding: "utf8" }).trim();
		const result = ProbeResult.parse(JSON.parse(raw));
		expect(result.ctor).toBe("BoundPool");
		expect(result.connected).toBe(1);
		expect(result.released).toBe(1);
		expect(result.poolQueries.filter((q) => /^begin/i.test(q))).toEqual([]);
		expect(result.clientQueries[0]).toMatch(/^begin\b/i);
		expect(result.clientQueries.at(-1)).toMatch(/^rollback$/i);
	});
});
