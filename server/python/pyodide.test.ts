/**
 * The sandbox's process: the reply it reads, and the runs it stops. Deno is the outside
 * system here, so a fake stands in for it: a small Node program that acts on the code it
 * is sent. "hang" starts a child that sleeps and never answers; its stdout stays open
 * until the whole process group is gone, so a run that returns has killed both.
 * Time is the TestClock's: a run's 60 seconds pass at once.
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, assert, describe, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { TestClock } from "effect/testing";
import * as PonderConfig from "../config.ts";
import { vendorImports } from "../../sandbox/pyodide/packages.ts";
import * as Sandbox from "./pyodide.ts";

const dir = mkdtempSync(join(tmpdir(), "ponder-sandbox-test-"));
const runner = join(dir, "fake-runner.mjs");
writeFileSync(
	runner,
	`import { spawn } from "node:child_process";
let input = "";
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
	const { nonce, code } = JSON.parse(input);
	if (code === "hang") return void spawn("sleep", ["600"], { stdio: "inherit" });
	if (code === "fail") {
		process.stderr.write("first\\nsecond\\nthird\\nfourth\\n");
		process.exit(1);
	}
	if (code === "noisy") {
		// Emit several MB of non-nonce stdout (both with and without newlines) before the nonce reply.
		const noise = "x".repeat(64 * 1024);
		for (let i = 0; i < 40; i++) process.stdout.write(noise);
		process.stdout.write("\\n");
		const payload = "A".repeat(256 * 1024);
		console.log(nonce + JSON.stringify({ ok: true, stdout: "clean", stderr: "", outputs: [{ path: "big.bin", base64: payload }], skippedOutputs: [], packages: [] }));
		return;
	}
	console.log("a line the code printed");
	console.log(nonce + JSON.stringify({ ok: true, stdout: "hi\\n", stderr: "", outputs: [], skippedOutputs: [], packages: ["numpy"] }));
});
`,
);
const deno = join(dir, "deno");
writeFileSync(deno, `#!/bin/sh\nexec node ${JSON.stringify(runner)}\n`);
chmodSync(deno, 0o755);

// One run at a time, so a slot that is not freed holds back the next run.
const env = { PONDER_DENO: deno, PONDER_SANDBOX_DIR: dir, PYTHON_MAX_RUNS: "1", PATH: process.env.PATH ?? "" };
const layer = Sandbox.layer.pipe(Layer.provide(PonderConfig.layerFromEnv(env)));

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("Sandbox", () => {
	it.layer(layer)((it) => {
		it.effect("reads the reply line that carries the nonce", () =>
			Effect.gen(function* () {
				const sandbox = yield* Sandbox.Sandbox;
				const reply = yield* sandbox.run({ code: "print('hi')" });
				assert.strictEqual(reply.ok, true);
				assert.strictEqual(reply.stdout, "hi\n");
				assert.deepStrictEqual(reply.packages, ["numpy"]);
			}),
		);

		it.effect("discards runaway non-nonce stdout while preserving large nonce replies intact", () =>
			Effect.gen(function* () {
				const sandbox = yield* Sandbox.Sandbox;
				const reply = yield* sandbox.run({ code: "noisy" });
				assert.strictEqual(reply.ok, true);
				assert.strictEqual(reply.stdout, "clean");
				assert.strictEqual(reply.outputs[0]?.base64.length, 256 * 1024);
			}),
		);

		it.effect("a process with no reply gives the last lines of its errors", () =>
			Effect.gen(function* () {
				const reply = yield* Sandbox.Sandbox.use((sandbox) => sandbox.run({ code: "fail" }));
				assert.strictEqual(reply.ok, false);
				assert.strictEqual(reply.error, "The sandbox failed: second third fourth");
				assert.strictEqual(reply.stopped, undefined);
			}),
		);

		it.effect("a run over its time is stopped, with what it started", () =>
			Effect.gen(function* () {
				const run = yield* Sandbox.Sandbox.use((sandbox) => sandbox.run({ code: "hang" })).pipe(Effect.forkChild);
				yield* TestClock.adjust("60 seconds");
				const reply = yield* Fiber.join(run);
				assert.strictEqual(reply.stopped, "time");
				assert.strictEqual(reply.error, "The run was stopped after 60 seconds.");
			}),
		);

		it.effect("an interrupted run ends its processes, and frees its slot", () =>
			Effect.gen(function* () {
				const sandbox = yield* Sandbox.Sandbox;
				const run = yield* sandbox.run({ code: "hang" }).pipe(Effect.forkChild);
				yield* TestClock.adjust("1 second");
				// Returns once the process group's pipes have closed.
				yield* Fiber.interrupt(run);
				const next = yield* sandbox.run({ code: "print('hi')" });
				assert.strictEqual(next.ok, true);
			}),
		);

		it.effect("is off without the sandbox's files", () =>
			Effect.gen(function* () {
				assert.strictEqual(yield* Sandbox.Sandbox.use((sandbox) => sandbox.check), false);
			}),
		);
	});

	it.live("pre-warms one preloaded worker at check, falls back to cold without --preload on bursts, and cleans up on scope close", () => {
		const warmDir = mkdtempSync(join(tmpdir(), "ponder-sandbox-warm-"));
		mkdirSync(join(warmDir, "node_modules/pyodide"), { recursive: true });
		mkdirSync(join(warmDir, "vendor/dill"), { recursive: true });
		writeFileSync(join(warmDir, "node_modules/pyodide/pyodide.asm.wasm"), "wasm");
		writeFileSync(join(warmDir, "vendor/dill/__init__.py"), "");
		const spawnedLog = join(warmDir, "spawned.log");
		const warmRunner = join(warmDir, "warm-runner.mjs");
		writeFileSync(
			warmRunner,
			`import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(spawnedLog)}, JSON.stringify({ pid: process.pid, args }) + "\\n");
let input = "";
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
	if (!input.trim()) return;
	const { nonce, code } = JSON.parse(input);
	const reply = () => console.log(nonce + JSON.stringify({ ok: true, stdout: JSON.stringify({ pid: process.pid, preload: args.includes("--preload") }), stderr: "", outputs: [], skippedOutputs: [], packages: [] }));
	if (code === "slow") setTimeout(reply, 200);
	else reply();
});
`,
		);
		const warmDeno = join(warmDir, "deno");
		writeFileSync(
			warmDeno,
			`#!/bin/sh
if [ "$1" = "--version" ]; then echo "deno 2.9.8"; exit 0; fi
exec node ${JSON.stringify(warmRunner)} "$@"
`,
		);
		chmodSync(warmDeno, 0o755);

		const warmLayer = Sandbox.layer.pipe(
			Layer.provide(PonderConfig.layerFromEnv({ PONDER_DENO: warmDeno, PONDER_SANDBOX_DIR: warmDir, PYTHON_MAX_RUNS: "2", PATH: process.env.PATH ?? "" })),
		);

		const decodeSpawn = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ pid: Schema.Number, args: Schema.Array(Schema.String) })));
		const decodeRunInfo = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ pid: Schema.Number, preload: Schema.Boolean })));
		const readSpawns = () =>
			readFileSync(spawnedLog, "utf8")
				.trim()
				.split("\n")
				.filter(Boolean)
				.map((line) => decodeSpawn(line));

		const waitForSpawnCount = (count: number) =>
			Effect.gen(function* () {
				for (let i = 0; i < 40; i++) {
					try {
						if (readSpawns().length >= count) return readSpawns();
					} catch {}
					yield* Effect.sleep("25 millis");
				}
				return readSpawns();
			});

		return Effect.gen(function* () {
			const scope = yield* Scope.make();
			const ctx = yield* Layer.buildWithScope(warmLayer, scope);
			const sandbox = Context.get(ctx, Sandbox.Sandbox);

			assert.strictEqual(yield* sandbox.check, true);

			// Check primes one always-warm standby worker with --preload and a synchronous WASM memory cap.
			const afterCheck = yield* waitForSpawnCount(1);
			assert.strictEqual(afterCheck.length, 1);
			const initialWarm = afterCheck[0]!;
			assert.isTrue(initialWarm.args.includes("--preload"));
			assert.isTrue(initialWarm.args.includes("--v8-flags=--max-old-space-size=512,--wasm-max-mem-pages=20480"));

			// Concurrent burst: first run takes the preloaded standby worker; second falls back cold without --preload.
			const [first, second] = yield* Effect.all([sandbox.run({ code: "slow" }), sandbox.run({ code: "fast" })], { concurrency: 2 });
			assert.strictEqual(first.ok, true);
			assert.strictEqual(second.ok, true);
			const firstInfo = decodeRunInfo(first.stdout);
			const secondInfo = decodeRunInfo(second.stdout);
			assert.strictEqual(firstInfo.pid, initialWarm.pid);
			assert.strictEqual(firstInfo.preload, true);
			assert.notStrictEqual(secondInfo.pid, initialWarm.pid);
			assert.strictEqual(secondInfo.preload, false);

			// A fresh preloaded standby worker is primed once a run completes.
			const afterBurst = yield* waitForSpawnCount(3);
			assert.strictEqual(afterBurst.length, 3);
			const standby = afterBurst[2]!;
			assert.isTrue(standby.args.includes("--preload"));

			// Closing the service scope kills the idle warm worker and leaves no leaked process.
			yield* Scope.close(scope, Exit.void);
			let alive = true;
			try {
				process.kill(standby.pid, 0);
			} catch {
				alive = false;
			}
			assert.strictEqual(alive, false);
		}).pipe(Effect.ensuring(Effect.sync(() => rmSync(warmDir, { recursive: true, force: true }))));
	});

	it("declares Pyodide dependencies for vendored packages", () => {
		assert.deepStrictEqual(vendorImports("import seaborn as sns"), ["import numpy", "import pandas", "import matplotlib"]);
		assert.deepStrictEqual(vendorImports("from docx import Document"), ["import lxml", "import typing_extensions"]);
		assert.deepStrictEqual(vendorImports("import json"), []);
	});
});
