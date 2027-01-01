import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as PonderConfig from "../config.ts";
import * as Tracing from "../tracing/Tracing.ts";
import { RUN_TIMEOUT_MS } from "./schema.ts";

/**
 * Runs Python in Pyodide inside a Deno process with no permissions (sandbox/pyodide/runner.ts),
 * one process per run, as LangChain's pyodide-sandbox does. This file starts the process,
 * passes the request on stdin, and ends the process when the run is over its time or
 * memory limit, or when the run is interrupted. Runs take turns: at most PYTHON_MAX_RUNS
 * at once on the server.
 *
 * Deno's permissions are the wall: the process may only read Pyodide and the vendored
 * packages. It gets no environment from the server (no keys), no network, no writes
 * and no subprocesses. setup.sh must have run once (`npm run sandbox:setup`).
 */
const RUN_TIMEOUT = Duration.millis(RUN_TIMEOUT_MS);
/** How often the process's memory is read. */
const MEMORY_CHECK = Duration.millis(250);
/** What is kept of stderr, for the error of a run that failed. */
const MAX_STDERR = 20_000;
/** Hard safety cap on the nonce reply line (far above max outputs + state base64). */
const MAX_REPLY_CHARS = 128 * 1024 * 1024;
/** Headroom reserved for Deno/V8 outside WebAssembly linear memory when deriving --wasm-max-mem-pages. */
const WASM_HOST_HEADROOM_MB = 256;
/** 32-bit WebAssembly linear memory ceiling (2 GiB in 64 KiB pages). */
const MAX_WASM_MEM_PAGES = 32_768;

export const SandboxFile = Schema.Struct({ path: Schema.String, base64: Schema.String });
export type SandboxFile = typeof SandboxFile.Type;
/** What a chat's runs keep between them (state.ts): the variables as a dill snapshot, their modules, the files in /work. */
export const SavedState = Schema.Struct({ globals: Schema.optional(Schema.String), imports: Schema.Array(Schema.String), files: Schema.Array(SandboxFile) });
export type PythonState = typeof SavedState.Type;

/** The runner's reply line (runner.ts's Reply). */
const RunnerReply = Schema.Struct({
	ok: Schema.Boolean,
	stdout: Schema.String,
	stderr: Schema.String,
	error: Schema.optional(Schema.String),
	outputs: Schema.Array(SandboxFile),
	skippedOutputs: Schema.Array(Schema.String),
	state: Schema.optional(SavedState),
	stateNote: Schema.optional(Schema.String),
	packages: Schema.Array(Schema.String),
});
const decodeReply = Schema.decodeUnknownOption(Schema.fromJsonString(RunnerReply));

export type RunRequest = { code: string; files?: ReadonlyArray<SandboxFile>; state?: PythonState };
export type RunReply = typeof RunnerReply.Type & {
	/** Set when the server stopped the run: "time" or "memory". */
	stopped?: "time" | "memory";
};

export class Sandbox extends Context.Service<
	Sandbox,
	{
		/** PONDER_PYTHON is not "off". The sandbox may still be missing: `check` says. */
		readonly enabled: boolean;
		/** Checks at start-up that Deno and the cached packages are there. Turns Python off with a log line if not. */
		readonly check: Effect.Effect<boolean>;
		/** Whether Python is on: the start-up check's answer, once it has one. /api/features and the replies wait for it. */
		readonly ready: Effect.Effect<boolean>;
		/** The check's answer, or none while it runs: the chat page's first screen does not wait (boot-page.ts). */
		readonly readyNow: Effect.Effect<Option.Option<boolean>>;
		/** Python is off for this start, because start-up failed before the check (startup.ts): nothing waits for it forever. */
		readonly turnOff: Effect.Effect<void>;
		/**
		 * Runs the code in a new process, in its turn. A run that fails, or that the server
		 * stops, is a reply with `ok: false`, not a failure. Interrupting the run ends its process.
		 */
		readonly run: (request: RunRequest) => Effect.Effect<RunReply>;
	}
>()("ponder/python/Sandbox") {}

const make = Effect.gen(function* () {
	const config = yield* PonderConfig.PonderConfig;
	// From the project folder, not this file: the server runs bundled from .output/.
	const dir = `${resolve(config.sandboxDir)}/`;
	const deno = config.deno;
	const memoryMb = config.pythonMemoryMb;
	// A run that ends hands its slot to the next one waiting, so a new caller can't take it
	// first. A PYTHON_MAX_RUNS that is not a number never held a run back before.
	const slots = yield* Semaphore.make(Number.isNaN(config.pythonMaxRuns) ? Number.POSITIVE_INFINITY : config.pythonMaxRuns);

	const answer = yield* Deferred.make<boolean>();
	let warmEnabled = false;
	let disposed = false;
	let warm: SandboxProcess | undefined;

	const dropWarm = () => {
		const idle = warm;
		warm = undefined;
		if (idle && idle.isAlive()) idle.kill();
	};

	const spawnWorker = (preload: boolean) =>
		new SandboxProcess(
			spawn(
				deno,
				[
					"run",
					"--no-prompt",
					"--cached-only",
					`--allow-read=${dir}node_modules/pyodide,${dir}vendor`,
					v8Flags(memoryMb),
					// deno.json in the folder maps "pyodide" to node_modules.
					`${dir}runner.ts`,
					...(preload ? ["--preload"] : []),
				],
				// No environment from the server: only what Deno needs to start.
				{
					cwd: dir,
					env: { PATH: config.path, DENO_DIR: Option.getOrElse(config.denoDir, () => `${dir}.deno`), NO_COLOR: "1" },
					stdio: ["pipe", "pipe", "pipe"],
					detached: true,
				},
			),
		);

	const primeWarm = () => {
		if (!warmEnabled || disposed || warm !== undefined) return;
		const worker = spawnWorker(true);
		warm = worker;
		const clearIfCurrent = () => {
			if (warm === worker) warm = undefined;
		};
		worker.child.once("close", clearIfCurrent);
		worker.child.once("error", clearIfCurrent);
	};

	const takeWorker = (): SandboxProcess => {
		if (warm !== undefined) {
			const worker = warm;
			warm = undefined;
			if (worker.isAlive()) return worker;
		}
		return spawnWorker(false);
	};

	yield* Effect.addFinalizer(() =>
		Effect.gen(function* () {
			disposed = true;
			warmEnabled = false;
			const idle = warm;
			warm = undefined;
			if (idle && idle.isAlive()) {
				idle.kill();
				yield* Deferred.await(idle.closed);
			}
		}),
	);

	const checkNow = Effect.gen(function* () {
		if (!config.pythonEnabled) return false;
		const files = yield* Effect.tryPromise(async () => {
			await readFile(`${dir}node_modules/pyodide/pyodide.asm.wasm`);
			await readFile(`${dir}vendor/dill/__init__.py`);
		}).pipe(Effect.option);
		if (Option.isNone(files)) {
			yield* Effect.logWarning("python: the sandbox is not set up. Run `npm run sandbox:setup`. Python is off.");
			return false;
		}
		const version = yield* denoVersion(deno);
		if (Option.isNone(version)) yield* Effect.logWarning(`python: Deno was not found (${deno}). Set PONDER_DENO. Python is off.`);
		return Option.isSome(version);
	});
	const check = Effect.tap(checkNow, (on) =>
		Effect.sync(() => {
			warmEnabled = on;
			if (on) primeWarm();
			else dropWarm();
		}).pipe(Effect.andThen(Deferred.succeed(answer, on))),
	);

	const runNow = (request: RunRequest) =>
		Effect.gen(function* () {
			const nonce = `${randomBytes(12).toString("hex")}:`;
			const run = yield* Effect.acquireRelease(
				Effect.sync(() => {
					const worker = takeWorker();
					worker.send(nonce, JSON.stringify({ nonce, code: request.code, files: request.files, state: request.state }));
					return worker;
				}),
				// Interrupted, or stopped below: nothing the run started is left.
				(worker) =>
					Deferred.isDoneUnsafe(worker.closed)
						? Effect.void
						: Effect.andThen(
								Effect.sync(() => worker.kill()),
								Deferred.await(worker.closed),
							),
			);

			// WebAssembly memory is outside V8's heap limit, so the process's resident memory is watched instead.
			const overMemory = Effect.gen(function* () {
				while (true) {
					yield* Effect.sleep(MEMORY_CHECK);
					if ((yield* residentKb(run.child.pid)) > memoryMb * 1024) return "memory" as const;
				}
			});
			const stopped = yield* Deferred.await(run.closed).pipe(
				Effect.as(undefined),
				Effect.raceFirst(overMemory),
				Effect.timeoutOrElse({ duration: RUN_TIMEOUT, orElse: () => Effect.succeed("time" as const) }),
			);
			if (stopped) {
				run.kill();
				yield* Deferred.await(run.closed);
			}

			const line = run.replyPayload();
			const reply = line !== undefined && !stopped ? decodeReply(line) : Option.none();
			if (Option.isSome(reply)) {
				primeWarm();
				return reply.value as RunReply;
			}
			if (stopped) primeWarm();
			const error =
				stopped === "time"
					? `The run was stopped after ${RUN_TIMEOUT_MS / 1000} seconds.`
					: stopped === "memory"
						? `The run was stopped: it used more than ${memoryMb} MB of memory.`
						: `The sandbox failed: ${run.stderr.trim().split("\n").slice(-3).join(" ") || "no reply"}`;
			return { ok: false, stdout: "", stderr: "", error, stopped, outputs: [], skippedOutputs: [], packages: [] } satisfies RunReply;
		}).pipe(
			Effect.scoped,
			Effect.onInterrupt(() => Effect.sync(() => primeWarm())),
		);

	// No span of its own: its wait goes on the caller's python.run span, as before.
	const run = Effect.fnUntraced(function* (request: RunRequest) {
		const asked = yield* Clock.currentTimeMillis;
		return yield* slots.withPermit(
			Effect.gen(function* () {
				yield* Tracing.annotate({ "ponder.wait_ms": (yield* Clock.currentTimeMillis) - asked });
				return yield* runNow(request);
			}),
		);
	});

	return Sandbox.of({
		enabled: config.pythonEnabled,
		check,
		ready: Deferred.await(answer),
		readyNow: Effect.flatMap(Deferred.isDone(answer), (done) => (done ? Effect.map(Deferred.await(answer), Option.some) : Effect.succeedNone)),
		turnOff: Effect.sync(() => {
			warmEnabled = false;
			dropWarm();
		}).pipe(Effect.andThen(Deferred.succeed(answer, false)), Effect.asVoid),
		run,
	});
});

export const layer = Layer.effect(Sandbox, make);

/**
 * Extracts only the single stdout line starting with `nonce`, discarding all other stdout
 * bytes in O(1) memory so runaway non-nonce output cannot bloat the server heap while the
 * nonce reply (which carries base64 outputs and saved state) is preserved intact.
 */
class ReplyLineParser {
	private state: "start" | "nonce" | "discard" | "done" = "start";
	private prefix = "";
	private replyChunks: string[] = [];
	private replyLength = 0;
	replyPayload: string | undefined;

	constructor(private readonly nonce: string) {}

	push(chunk: string) {
		let pos = 0;
		while (pos < chunk.length && this.state !== "done") {
			const nl = chunk.indexOf("\n", pos);
			const segment = nl === -1 ? chunk.slice(pos) : chunk.slice(pos, nl);
			if (this.state === "discard") {
				if (nl !== -1) this.state = "start";
			} else if (this.state === "nonce") {
				this.appendReply(segment);
				if (nl !== -1 && this.state === "nonce") {
					this.replyPayload = this.replyChunks.join("");
					this.replyChunks = [];
					this.state = "done";
				}
			} else {
				this.prefix += segment;
				if (this.prefix.length >= this.nonce.length) {
					if (this.prefix.startsWith(this.nonce)) {
						const rest = this.prefix.slice(this.nonce.length);
						this.prefix = "";
						this.state = "nonce";
						this.appendReply(rest);
						if (nl !== -1 && this.state === "nonce") {
							this.replyPayload = this.replyChunks.join("");
							this.replyChunks = [];
							this.state = "done";
						}
					} else {
						this.prefix = "";
						this.state = nl !== -1 ? "start" : "discard";
					}
				} else if (nl !== -1) {
					this.prefix = "";
				}
			}
			pos = nl === -1 ? chunk.length : nl + 1;
		}
	}

	finish() {
		if (this.state === "nonce") {
			this.replyPayload = this.replyChunks.join("");
			this.replyChunks = [];
			this.state = "done";
		}
	}

	private appendReply(segment: string) {
		this.replyLength += segment.length;
		if (this.replyLength > MAX_REPLY_CHARS) {
			this.replyChunks = [];
			this.replyPayload = undefined;
			this.state = "done";
			return;
		}
		if (segment.length > 0) this.replyChunks.push(segment);
	}
}

/** One single-use Deno sandbox process, spawned cold or pre-warmed idle on stdin. */
class SandboxProcess {
	readonly closed = Deferred.makeUnsafe<void>();
	stderr = "";
	private parser: ReplyLineParser | undefined;

	constructor(readonly child: ChildProcessWithoutNullStreams) {
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk: string) => {
			this.parser?.push(chunk);
		});
		child.stderr.on("data", (chunk: Buffer) => {
			this.stderr = (this.stderr + chunk.toString("utf8")).slice(-MAX_STDERR);
		});
		child.on("close", () => {
			this.parser?.finish();
			Deferred.doneUnsafe(this.closed, Effect.void);
		});
		// Deno could not start: no close follows. The reply says the sandbox failed.
		child.on("error", () => Deferred.doneUnsafe(this.closed, Effect.void));
		// A process that ends before it reads its request closes the pipe: the reply says so.
		child.stdin.on("error", () => {});
	}

	isAlive(): boolean {
		return !Deferred.isDoneUnsafe(this.closed) && this.child.exitCode === null && !this.child.killed;
	}

	send(nonce: string, request: string) {
		this.parser = new ReplyLineParser(nonce);
		this.child.stdin.end(request);
	}

	replyPayload(): string | undefined {
		return this.parser?.replyPayload;
	}

	kill() {
		try {
			// The whole process group, so nothing it started is left.
			process.kill(-this.child.pid!, "SIGKILL");
		} catch {}
	}
}

/** V8 flags capping both the JS heap and WebAssembly linear memory (64 KiB pages) synchronously. */
function v8Flags(memoryMb: number): string {
	const flags = ["--max-old-space-size=512"];
	if (Number.isFinite(memoryMb) && memoryMb > WASM_HOST_HEADROOM_MB) {
		const pages = Math.min(MAX_WASM_MEM_PAGES, Math.max(2048, Math.floor((memoryMb - WASM_HOST_HEADROOM_MB) * 16)));
		flags.push(`--wasm-max-mem-pages=${pages}`);
	}
	return `--v8-flags=${flags.join(",")}`;
}

/** The process's resident memory in KB, or 0 once it is gone. */
const residentKb = (pid: number | undefined) =>
	Effect.tryPromise(() => readFile(`/proc/${pid}/status`, "utf8")).pipe(
		Effect.map((status) => Number(status.match(/VmRSS:\s+(\d+)/)?.[1] ?? 0)),
		Effect.orElseSucceed(() => 0),
	);

/** Deno's version line, or none when it can't be run. */
const denoVersion = (deno: string) =>
	Effect.callback<Option.Option<string>>((resume) => {
		const child = spawn(deno, ["--version"], { stdio: ["ignore", "pipe", "ignore"] });
		let out = "";
		child.stdout.on("data", (chunk) => (out += chunk));
		child.on("error", () => resume(Effect.succeed(Option.none())));
		child.on("close", (code) => resume(Effect.succeed(code === 0 ? Option.some(out.split("\n")[0]) : Option.none())));
	});
