/**
 * run_python (tool.ts): what the model reads of a run. The sandbox, the attachments and
 * the saved state are fakes that keep what they were given: the sandbox answers as each
 * test says.
 */
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Files from "../files.ts";
import * as Sandbox from "./pyodide.ts";
import type { PythonState as SavedState, RunReply, SandboxFile } from "./pyodide.ts";
import * as PythonState from "./state.ts";
import * as RunPython from "./tool.ts";

type Run = { code: string; files: readonly SandboxFile[] | undefined; state: SavedState | undefined };

const context = { threadId: "t1", owner: "p1" };
const unused = Effect.die("unused");
const reply = (fields: Partial<RunReply> = {}): RunReply => ({ ok: true, stdout: "", stderr: "", outputs: [], skippedOutputs: [], packages: [], ...fields });

/** The tool on fakes. `attachments` are the person's files by id; `answer` is the sandbox's. */
function world({ attachments = {}, answer = () => Effect.succeed(reply()) }: { attachments?: Record<string, Files.LoadedFile>; answer?: (run: Run) => Effect.Effect<RunReply> }) {
	const runs: Run[] = [];
	const stored: { owner: string; name: string; mediaType: string; data: string }[] = [];
	const states = new Map<string, SavedState>();
	const files = Files.Files.of({
		migrate: unused,
		save: () => unused,
		store: (owner, name, mediaType, data) =>
			Effect.sync(() => {
				stored.push({ owner, name, mediaType, data: data.toString() });
				return { id: `f${stored.length}`, url: `/api/files/f${stored.length}`, name, mediaType, size: data.length };
			}),
		load: (id, owner) => Effect.succeed(owner === context.owner ? Option.fromNullishOr(attachments[id]) : Option.none()),
		loadMetaMany: () => unused,
		loadBytes: () => unused,
		pendingPdfText: () => unused,
		pdfText: () => unused,
	});
	const sandbox = Sandbox.Sandbox.of({
		enabled: true,
		check: Effect.succeed(true),
		ready: Effect.succeed(true),
		readyNow: Effect.succeed(Option.some(true)),
		turnOff: Effect.void,
		run: (request) =>
			Effect.suspend(() => {
				const run = { code: request.code, files: request.files, state: request.state };
				runs.push(run);
				return answer(run);
			}),
	});
	const state = PythonState.PythonState.of({
		migrate: unused,
		load: (threadId) => Effect.sync(() => Option.fromNullishOr(states.get(threadId))),
		save: (threadId, _owner, saved) => Effect.sync(() => void states.set(threadId, saved)),
		forget: () => unused,
	});
	const layer = RunPython.layer.pipe(
		Layer.provide(Layer.mergeAll(Layer.succeed(Files.Files, files), Layer.succeed(Sandbox.Sandbox, sandbox), Layer.succeed(PythonState.PythonState, state))),
	);
	return { runs, stored, states, layer };
}

const execute = (code: string, inputs: { name: string; file_id: string }[] = [], ctx = context) => RunPython.RunPython.use((python) => python.execute({ code, inputs }, ctx));

const attachment = (name: string, data: string): Files.LoadedFile => ({ name, media_type: "text/csv", data: Buffer.from(data), text: null });

describe("run_python", () => {
	it.effect("puts the attachments in /work/inputs by the names the model gave, with their extensions", () => {
		const { runs, layer } = world({ attachments: { f1: attachment("Sales Q3.CSV", "a,b"), f2: attachment("notes", "n"), f3: attachment("odd.tar-gz!", "x") } });
		return Effect.gen(function* () {
			const result = yield* execute("print(1)", [
				{ name: "sales", file_id: "f1" },
				{ name: "notes", file_id: "f2" },
				{ name: "archive", file_id: "f3" },
			]);
			assert.deepStrictEqual(result, { ok: true, stdout: "", stderr: "", files: [] });
			assert.deepStrictEqual(runs[0]?.files, [
				{ path: "/work/inputs/sales.csv", base64: Buffer.from("a,b").toString("base64") },
				{ path: "/work/inputs/notes.bin", base64: Buffer.from("n").toString("base64") },
				{ path: "/work/inputs/archive.targz", base64: Buffer.from("x").toString("base64") },
			]);
		}).pipe(Effect.provide(layer));
	});

	it.effect("refuses inputs with names that are not snake_case, twice the same name, or an unknown id, before any run", () => {
		const { runs, layer } = world({ attachments: { f1: attachment("a.csv", "1") } });
		return Effect.gen(function* () {
			assert.deepStrictEqual(yield* execute("x", [{ name: "Sales-Data", file_id: "f1" }]), { error: 'Input name "Sales-Data" must be snake_case letters, digits and _.' });
			assert.deepStrictEqual(
				yield* execute("x", [
					{ name: "data", file_id: "f1" },
					{ name: "data", file_id: "f1" },
				]),
				{ error: 'Two inputs are named "data".' },
			);
			assert.deepStrictEqual(yield* execute("x", [{ name: "data", file_id: "nope" }]), { error: 'No attachment with id "nope". Use the id its message names.' });
			// Another person's file is not there either.
			assert.deepStrictEqual(yield* execute("x", [{ name: "data", file_id: "f1" }], { threadId: "t1", owner: "someone-else" }), {
				error: 'No attachment with id "f1". Use the id its message names.',
			});
			assert.lengthOf(runs, 0);
		}).pipe(Effect.provide(layer));
	});

	it.effect("stores the files the code wrote, with their types, and says what was skipped and why", () => {
		const outputs = [
			{ path: "/work/outputs/chart.PNG", base64: Buffer.from("png").toString("base64") },
			{ path: "/work/outputs/report.xlsx", base64: Buffer.from("xlsx").toString("base64") },
			{ path: "/work/outputs/data.weird", base64: Buffer.from("w").toString("base64") },
			{ path: "noslash", base64: Buffer.from("n").toString("base64") },
		];
		const { stored, layer } = world({
			answer: () =>
				Effect.succeed(reply({ ok: false, error: "ValueError: bad", stdout: "out", stderr: "warn", outputs, skippedOutputs: ["huge.bin"], stateNote: "Not kept: a socket." })),
		});
		return Effect.gen(function* () {
			const result = yield* execute("make()");
			assert.deepStrictEqual(result, {
				ok: false,
				error: "ValueError: bad",
				stdout: "out",
				stderr: "warn",
				files: [
					{ file_id: "f1", name: "/work/outputs/chart.PNG", url: "/api/files/f1", media_type: "image/png", size: 3 },
					{ file_id: "f2", name: "/work/outputs/report.xlsx", url: "/api/files/f2", media_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", size: 4 },
					{ file_id: "f3", name: "/work/outputs/data.weird", url: "/api/files/f3", media_type: "application/octet-stream", size: 1 },
					{ file_id: "f4", name: "noslash", url: "/api/files/f4", media_type: "application/octet-stream", size: 1 },
				],
				skipped_files: ["huge.bin"],
				state_note: "Not kept: a socket.",
			});
			assert.deepStrictEqual(
				stored.map((file) => [file.owner, file.name, file.data]),
				[
					["p1", "chart.PNG", "png"],
					["p1", "report.xlsx", "xlsx"],
					["p1", "data.weird", "w"],
					["p1", "noslash", "n"],
				],
			);
		}).pipe(Effect.provide(layer));
	});

	it.effect("cuts what the model reads of stdout, stderr and the error to 20,000 characters", () => {
		const long = "y".repeat(25_000);
		const { layer } = world({ answer: () => Effect.succeed(reply({ ok: false, stdout: long, stderr: long, error: long, stopped: "time" })) });
		return Effect.gen(function* () {
			const result = yield* execute("loop()");
			assert.isTrue("stdout" in result);
			if (!("stdout" in result)) return;
			for (const text of [result.stdout, result.stderr, result.error]) assert.strictEqual(text, `${"y".repeat(20_000)}\n[cut: 5000 more characters]`);
		}).pipe(Effect.provide(layer));
	});

	it.effect("starts each run from the state the chat's last run saved", () => {
		const { runs, states, layer } = world({
			answer: (run) => Effect.succeed(reply({ state: { imports: [...(run.state?.imports ?? []), `m${run.code}`], files: [] } })),
		});
		return Effect.gen(function* () {
			yield* execute("1");
			yield* execute("2");
			yield* execute("3", [], { threadId: "t2", owner: "p1" });
			assert.deepStrictEqual(
				runs.map((run) => run.state?.imports),
				[undefined, ["m1"], undefined],
			);
			assert.deepStrictEqual(states.get("t1")?.imports, ["m1", "m2"]);
		}).pipe(Effect.provide(layer));
	});

	it.effect("runs one chat's code one run at a time, in the order asked", () => {
		const gate = Deferred.makeUnsafe<void>();
		const order: string[] = [];
		const { layer } = world({
			answer: (run) =>
				Effect.gen(function* () {
					order.push(`start ${run.code}`);
					if (run.code === "first") yield* Deferred.await(gate);
					order.push(`end ${run.code}`);
					return reply();
				}),
		});
		return Effect.gen(function* () {
			const first = yield* execute("first").pipe(Effect.forkChild);
			yield* Effect.yieldNow;
			const second = yield* execute("second").pipe(Effect.forkChild);
			const other = yield* execute("other", [], { threadId: "t2", owner: "p1" }).pipe(Effect.forkChild);
			yield* Fiber.join(other);
			assert.deepStrictEqual(order, ["start first", "start other", "end other"]);
			yield* Deferred.succeed(gate, undefined);
			yield* Fiber.join(first);
			yield* Fiber.join(second);
			assert.deepStrictEqual(order, ["start first", "start other", "end other", "end first", "start second", "end second"]);
		}).pipe(Effect.provide(layer));
	});

	it.effect("loads multiple attached inputs in parallel while preserving input order", () => {
		const secondStarted = Deferred.makeUnsafe<void>();
		const runs: Run[] = [];
		const files = Files.Files.of({
			migrate: unused,
			save: () => unused,
			store: () => unused,
			load: (id) =>
				Effect.gen(function* () {
					// File f1 only completes after f2 has started loading; sequential loading would deadlock.
					if (id === "f1") yield* Deferred.await(secondStarted);
					if (id === "f2") yield* Deferred.succeed(secondStarted, undefined);
					return Option.some(attachment(`${id}.csv`, `data-${id}`));
				}),
			loadMetaMany: () => unused,
			loadBytes: () => unused,
			pendingPdfText: () => unused,
			pdfText: () => unused,
		});
		const sandbox = Sandbox.Sandbox.of({
			enabled: true,
			check: Effect.succeed(true),
			ready: Effect.succeed(true),
			readyNow: Effect.succeed(Option.some(true)),
			turnOff: Effect.void,
			run: (request) =>
				Effect.sync(() => {
					runs.push({ code: request.code, files: request.files, state: request.state });
					return reply();
				}),
		});
		const state = PythonState.PythonState.of({
			migrate: unused,
			load: () => Effect.succeed(Option.none()),
			save: () => Effect.void,
			forget: () => unused,
		});
		const layer = RunPython.layer.pipe(
			Layer.provide(Layer.mergeAll(Layer.succeed(Files.Files, files), Layer.succeed(Sandbox.Sandbox, sandbox), Layer.succeed(PythonState.PythonState, state))),
		);
		return Effect.gen(function* () {
			const result = yield* execute("print(1)", [
				{ name: "first", file_id: "f1" },
				{ name: "second", file_id: "f2" },
			]);
			assert.deepStrictEqual(result, { ok: true, stdout: "", stderr: "", files: [] });
			assert.deepStrictEqual(runs[0]?.files, [
				{ path: "/work/inputs/first.csv", base64: Buffer.from("data-f1").toString("base64") },
				{ path: "/work/inputs/second.csv", base64: Buffer.from("data-f2").toString("base64") },
			]);
		}).pipe(Effect.provide(layer));
	});
});
