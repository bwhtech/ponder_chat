/**
 * The control that ponder-ops uses on 127.0.0.1 (internal-control.ts, internal-routes.ts):
 * the shared secret, drain mode, the worker lock's state, /_internal/status and /health/deep.
 *
 * The service is tested with probes that the test sets. The routes run on the app's runtime
 * with a database that does not answer (nothing listens on port 9), so they also show that
 * a database that is down gives `dbOk: false` and an unknown (null) run count, not 0 or a 500.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";
import { Hono } from "hono";
import { parseJson } from "./test-json.ts";
import * as InternalControl from "./internal-control.ts";
import type { DeepHealth, Probes, Status } from "./internal-control.ts";

const SECRET = "loopback-secret-0123456789";

const probes = (overrides: Partial<Probes> = {}): Probes => ({
	activeRuns: Effect.succeed(Option.some(2)),
	dbOk: Effect.succeed(true),
	pythonReady: Effect.succeed(true),
	webBuildPresent: Effect.succeed(true),
	...overrides,
});

const control = (options: Partial<InternalControl.Options> = {}) =>
	InternalControl.make({
		secret: Option.some(Redacted.make(SECRET)),
		version: "v1.2.3",
		s3Enabled: true,
		development: false,
		// it.effect's clock starts at 0, and the tests move it with TestClock.
		startedAt: 0,
		probes: probes(),
		...options,
	});

const headers = (entries: Record<string, string>) => new Headers(entries);

describe("InternalControl", () => {
	it.effect("is not draining when it starts, and drain mode turns on and off", () =>
		Effect.gen(function* () {
			const service = yield* control();
			assert.isFalse(yield* service.draining);
			yield* service.setDraining(true);
			assert.isTrue(yield* service.draining);
			yield* service.setDraining(false);
			assert.isFalse(yield* service.draining);
		}),
	);

	it.effect("holds no worker lock until start-up marks it, and lets go on a clean stop", () =>
		Effect.gen(function* () {
			const service = yield* control();
			assert.isFalse(yield* service.workerLockHeld);
			yield* service.markWorkerLockHeld(true);
			assert.isTrue(yield* service.workerLockHeld);
			yield* service.markWorkerLockHeld(false);
			assert.isFalse(yield* service.workerLockHeld);
		}),
	);

	it.effect("reports the process's status for ponder-ops", () =>
		Effect.gen(function* () {
			const service = yield* control();
			yield* service.markWorkerLockHeld(true);
			yield* service.setDraining(true);
			yield* TestClock.adjust("90500 millis");
			const status: Status = yield* service.status;
			assert.deepStrictEqual({ ...status, uptimeSeconds: 0 }, {
				activeRuns: 2,
				draining: true,
				version: "v1.2.3",
				uptimeSeconds: 0,
				dbOk: true,
				workerLockHeld: true,
				pythonReady: true,
				webBuildPresent: true,
				s3Enabled: true,
			});
			// From the Clock, in whole seconds.
			assert.strictEqual(status.uptimeSeconds, 90);
		}),
	);

	it.effect("reports an unknown run count as null, never as 0", () =>
		Effect.gen(function* () {
			const service = yield* control({ probes: probes({ activeRuns: Effect.succeed(Option.none()), dbOk: Effect.succeed(false) }) });
			assert.isNull((yield* service.status).activeRuns);
			// An admitted chat does not make an unknown count known.
			assert.isTrue(yield* service.admitChat);
			assert.isNull((yield* service.status).activeRuns);
		}),
	);

	describe("chat admission", () => {
		it.effect("counts a chat from its admission until it is released, on top of the runs in the database", () =>
			Effect.gen(function* () {
				const service = yield* control();
				assert.isTrue(yield* service.admitChat);
				assert.isTrue(yield* service.admitChat);
				assert.strictEqual(yield* service.pendingAdmissions, 2);
				assert.strictEqual((yield* service.status).activeRuns, 4);
				yield* service.releaseChat;
				assert.strictEqual((yield* service.status).activeRuns, 3);
				yield* service.releaseChat;
				assert.strictEqual((yield* service.status).activeRuns, 2);
			}),
		);

		// The race: a chat that passed the drain check before drain mode went on has no
		// thread_runs row yet. The drain must still see it, or ponder-ops restarts mid-start.
		it.effect("still counts a chat admitted before drain mode went on", () =>
			Effect.gen(function* () {
				const service = yield* control({ probes: probes({ activeRuns: Effect.succeed(Option.some(0)) }) });
				assert.isTrue(yield* service.admitChat);
				yield* service.setDraining(true);
				assert.strictEqual((yield* service.status).activeRuns, 1);
				assert.isFalse(yield* service.admitChat);
				assert.strictEqual(yield* service.pendingAdmissions, 1);
				yield* service.releaseChat;
				assert.strictEqual((yield* service.status).activeRuns, 0);
			}),
		);

		it.effect("never goes below 0", () =>
			Effect.gen(function* () {
				const service = yield* control();
				yield* service.releaseChat;
				assert.strictEqual(yield* service.pendingAdmissions, 0);
			}),
		);
	});

	describe("runningVersion", () => {
		const folder = (files: Record<string, string>) => {
			const dir = mkdtempSync(join(tmpdir(), "ponder-version-"));
			for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
			return dir;
		};
		const dirs: string[] = [];
		afterAll(() => {
			for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
		});
		const versionOf = (releaseVersion: Option.Option<string>, files: Record<string, string>) => {
			const dir = folder(files);
			dirs.push(dir);
			return InternalControl.runningVersion(releaseVersion, dir);
		};
		const manifest = JSON.stringify({ version: "0.4.0", platform: "linux" });
		const pkg = JSON.stringify({ name: "ponder", version: "0.0.1" });

		it.effect("is PONDER_RELEASE_VERSION, then release-manifest.json, then package.json, then dev", () =>
			Effect.gen(function* () {
				assert.strictEqual(yield* versionOf(Option.some("v9.0.0"), { "release-manifest.json": manifest, "package.json": pkg }), "v9.0.0");
				assert.strictEqual(yield* versionOf(Option.none(), { "release-manifest.json": manifest, "package.json": pkg }), "0.4.0");
				assert.strictEqual(yield* versionOf(Option.none(), { "package.json": pkg }), "0.0.1");
				assert.strictEqual(yield* versionOf(Option.none(), {}), "dev");
			}),
		);

		it.effect("skips a release-manifest.json that cannot be read", () =>
			Effect.gen(function* () {
				assert.strictEqual(yield* versionOf(Option.none(), { "release-manifest.json": "{", "package.json": pkg }), "0.0.1");
				assert.strictEqual(yield* versionOf(Option.none(), { "release-manifest.json": JSON.stringify({ version: "" }) }), "dev");
			}),
		);
	});

	describe("deepHealth", () => {
		const healthOf = (options: Partial<InternalControl.Options>, lockHeld = true) =>
			Effect.gen(function* () {
				const service = yield* control(options);
				yield* service.markWorkerLockHeld(lockHeld);
				return yield* service.deepHealth;
			});

		it.effect("is ok with the database, the web build and the worker lock", () =>
			Effect.gen(function* () {
				const health: DeepHealth = yield* healthOf({});
				assert.deepStrictEqual(health, { ok: true, dbOk: true, webBuildPresent: true, workerLockHeld: true, pythonReady: true, draining: false });
			}),
		);

		it.effect("is not ok without the worker lock, the database or the web build", () =>
			Effect.gen(function* () {
				assert.isFalse((yield* healthOf({}, false)).ok);
				assert.isFalse((yield* healthOf({ probes: probes({ dbOk: Effect.succeed(false) }) })).ok);
				assert.isFalse((yield* healthOf({ probes: probes({ webBuildPresent: Effect.succeed(false) }) })).ok);
			}),
		);

		it.effect("ignores a missing web build in development, and Python and drain mode always", () =>
			Effect.gen(function* () {
				assert.isTrue((yield* healthOf({ development: true, probes: probes({ webBuildPresent: Effect.succeed(false) }) })).ok);
				const service = yield* control({ probes: probes({ pythonReady: Effect.succeed(false) }) });
				yield* service.markWorkerLockHeld(true);
				yield* service.setDraining(true);
				const health = yield* service.deepHealth;
				assert.isTrue(health.ok);
				assert.isFalse(health.pythonReady);
				assert.isTrue(health.draining);
			}),
		);
	});

	describe("access", () => {
		it.effect("lets in the secret as a bearer token or in X-Ponder-Ops-Secret", () =>
			Effect.gen(function* () {
				const service = yield* control();
				assert.strictEqual(service.access(headers({ Authorization: `Bearer ${SECRET}` })), "allowed");
				assert.strictEqual(service.access(headers({ Authorization: `bearer ${SECRET}` })), "allowed");
				assert.strictEqual(service.access(headers({ "X-Ponder-Ops-Secret": SECRET })), "allowed");
			}),
		);

		it.effect("refuses no secret, a wrong one, and one of another length", () =>
			Effect.gen(function* () {
				const service = yield* control();
				assert.strictEqual(service.access(headers({})), "denied");
				assert.strictEqual(service.access(headers({ Authorization: "Bearer wrong" })), "denied");
				assert.strictEqual(service.access(headers({ Authorization: `Bearer ${SECRET.slice(0, -1)}x` })), "denied");
				assert.strictEqual(service.access(headers({ Authorization: SECRET })), "denied");
				assert.strictEqual(service.access(headers({ "X-Ponder-Ops-Secret": "" })), "denied");
			}),
		);

		it.effect("is off for everyone when no secret is set", () =>
			Effect.gen(function* () {
				const service = yield* control({ secret: Option.none() });
				assert.strictEqual(service.access(headers({})), "off");
				assert.strictEqual(service.access(headers({ Authorization: "Bearer " })), "off");
				assert.strictEqual(service.access(headers({ "X-Ponder-Ops-Secret": "" })), "off");
			}),
		);
	});
});

describe("the internal routes", async () => {
	Object.assign(process.env, {
		DATABASE_URL: "postgres://ponder:ponder@127.0.0.1:9/ponder",
		PONDER_OPS_INTERNAL_SECRET: SECRET,
		PONDER_RELEASE_VERSION: "v9.9.9-test",
		PONDER_PYTHON: "off",
		PONDER_MEMORY: "off",
	});
	const { dispose, runPromise } = await import("./runtime/runtime.ts");
	const { internalRoutes, admitChat } = await import("./internal-routes.ts");
	afterAll(() => dispose());

	// A chat's start can be held open, to see the admission counted while the workflow starts.
	let startGate: Promise<void> | undefined;
	let onStart: (() => void) | undefined;
	let failStart = false;
	const pending = () => runPromise(InternalControl.InternalControl.use((control) => control.pendingAdmissions));

	const app = new Hono()
		.route("/", internalRoutes)
		.post("/api/chat", admitChat, async (c) => {
			onStart?.();
			if (startGate) await startGate;
			if (failStart) throw new Error("the start failed");
			return c.text("sent");
		})
		.get("/api/chat/:id/stream", (c) => c.text("streaming"))
		.get("/api/threads", (c) => c.json({ threads: [] }));

	const auth = { Authorization: `Bearer ${SECRET}` };
	const drain = (draining: unknown, extra: Record<string, string> = auth) =>
		app.request("/_internal/drain", { method: "POST", headers: { ...extra, "Content-Type": "application/json" }, body: JSON.stringify({ draining }) });

	it("refuses /_internal/* without the secret, or with a wrong one", async () => {
		assert.strictEqual((await app.request("/_internal/status")).status, 401);
		assert.strictEqual((await app.request("/_internal/status", { headers: { Authorization: "Bearer nope" } })).status, 401);
		assert.strictEqual((await drain(true, {})).status, 401);
		assert.strictEqual((await drain("yes please", {})).status, 401);
	});

	it("reports the status, with a database that is down as dbOk false and an unknown (null) run count", async () => {
		const response = await app.request("/_internal/status", { headers: { "X-Ponder-Ops-Secret": SECRET } });
		assert.strictEqual(response.status, 200);
		const status = parseJson<Status>(await response.text());
		assert.strictEqual(status.version, "v9.9.9-test");
		assert.isNull(status.activeRuns);
		assert.isFalse(status.dbOk);
		assert.isFalse(status.draining);
		assert.isFalse(status.pythonReady);
		assert.isFalse(status.s3Enabled);
		assert.strictEqual(typeof status.webBuildPresent, "boolean");
		assert.strictEqual(typeof status.workerLockHeld, "boolean");
		assert.isAtLeast(status.uptimeSeconds, 0);
	});

	it("checks the drain request's body", async () => {
		const bad = await drain("yes please");
		assert.strictEqual(bad.status, 400);
		const notJson = await app.request("/_internal/drain", { method: "POST", headers: auth, body: "draining" });
		assert.strictEqual(notJson.status, 400);
	});

	it("refuses new chats while draining, and keeps streams and threads open", async () => {
		const on = await drain(true);
		assert.strictEqual(on.status, 200);
		assert.deepStrictEqual(parseJson<unknown>(await on.text()), { draining: true, activeRuns: null });

		const refused = await app.request("/api/chat", { method: "POST" });
		assert.strictEqual(refused.status, 503);
		assert.strictEqual(refused.headers.get("Retry-After"), "5");
		assert.strictEqual(await refused.text(), "Ponder Chat is updating — try again in a moment.");
		assert.strictEqual(await (await app.request("/api/chat/t1/stream")).text(), "streaming");
		assert.strictEqual((await app.request("/api/threads")).status, 200);

		const status = parseJson<Status>(await (await app.request("/_internal/status", { headers: auth })).text());
		assert.isTrue(status.draining);

		const off = await drain(false);
		assert.deepStrictEqual(parseJson<unknown>(await off.text()), { draining: false, activeRuns: null });
		assert.strictEqual(await (await app.request("/api/chat", { method: "POST" })).text(), "sent");
	});

	it("counts a chat while it starts, even after drain mode goes on, and lets it go when the start ends", async () => {
		let open!: () => void;
		startGate = new Promise((resolve) => {
			open = resolve;
		});
		const entered = new Promise<void>((resolve) => {
			onStart = resolve;
		});
		const started = app.request("/api/chat", { method: "POST" });
		await entered;
		assert.strictEqual(await pending(), 1);
		assert.strictEqual((await drain(true)).status, 200);
		assert.strictEqual((await app.request("/api/chat", { method: "POST" })).status, 503);
		assert.strictEqual(await pending(), 1);
		open();
		assert.strictEqual(await (await started).text(), "sent");
		assert.strictEqual(await pending(), 0);
		startGate = undefined;
		onStart = undefined;
		await drain(false);
	});

	it("lets a chat go when its start fails", async () => {
		failStart = true;
		const failed = await app.request("/api/chat", { method: "POST" });
		failStart = false;
		assert.strictEqual(failed.status, 500);
		assert.strictEqual(await pending(), 0);
	});

	it("answers /health/deep with 503 and what failed when the database is down", async () => {
		const response = await app.request("/health/deep");
		assert.strictEqual(response.status, 503);
		const health = parseJson<DeepHealth>(await response.text());
		assert.isFalse(health.ok);
		assert.isFalse(health.dbOk);
		assert.deepStrictEqual(Object.keys(health).sort(), ["dbOk", "draining", "ok", "pythonReady", "webBuildPresent", "workerLockHeld"]);
	});
});
