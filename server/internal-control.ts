import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as PonderConfig from "./config.ts";
import * as Sandbox from "./python/pyodide.ts";
import * as Database from "./runtime/Database.ts";
import { WEB_BUILD } from "./web-build.ts";
import * as ThreadRuns from "./workflow/runs.ts";

/**
 * What ponder-ops, the ops console on the same machine, reads and changes in this process
 * through /_internal/* (internal-routes.ts), and what /health/deep checks
 * (docs/ops-console-plan.md, "Drain mode in Ponder Chat").
 *
 * The state is in memory, in this process: drain mode is off after every start, so an
 * update that stops half way never leaves the chat refusing messages. The runtime is one
 * per process (runtime/runtime.ts), so the routes and startup.ts see the same state.
 */

/** What /_internal/status answers. */
export type Status = {
	/** The workflow runs not marked finished (ThreadRuns.unfinished). 0 when the database does not answer. */
	readonly activeRuns: number;
	readonly draining: boolean;
	/** PONDER_RELEASE_VERSION, else package.json's version, else "dev". */
	readonly version: string;
	readonly uptimeSeconds: number;
	readonly dbOk: boolean;
	/** This process holds the workflow worker's lock (startup.ts, becomeTheOnlyWorker). */
	readonly workerLockHeld: boolean;
	/** The Python sandbox's check ended, and Python is on. */
	readonly pythonReady: boolean;
	readonly webBuildPresent: boolean;
	readonly s3Enabled: boolean;
};

/** What /health/deep answers: `ok` needs the database, the web build (not in development) and the worker lock. */
export type DeepHealth = {
	readonly ok: boolean;
	readonly dbOk: boolean;
	readonly webBuildPresent: boolean;
	readonly workerLockHeld: boolean;
	readonly pythonReady: boolean;
	readonly draining: boolean;
};

/** Whether a request may use /_internal/*: "off" when no secret is set, so nobody may. */
export type Access = "allowed" | "denied" | "off";

/** The checks of the parts that the process does not own. Each answers, and never fails: a part that is down is `false` or 0. */
export type Probes = {
	readonly activeRuns: Effect.Effect<number>;
	readonly dbOk: Effect.Effect<boolean>;
	readonly pythonReady: Effect.Effect<boolean>;
	readonly webBuildPresent: Effect.Effect<boolean>;
};

export type Options = {
	readonly secret: Option.Option<Redacted.Redacted>;
	readonly version: string;
	readonly s3Enabled: boolean;
	readonly development: boolean;
	/** When the process started, in milliseconds since the epoch. */
	readonly startedAt: number;
	readonly probes: Probes;
};

export class InternalControl extends Context.Service<
	InternalControl,
	{
		readonly draining: Effect.Effect<boolean>;
		/** While on, POST /api/chat refuses new messages (internal-routes.ts); running replies go on. */
		readonly setDraining: (draining: boolean) => Effect.Effect<void>;
		readonly workerLockHeld: Effect.Effect<boolean>;
		/** startup.ts: true once the worker's lock is held, false when a clean stop lets it go. */
		readonly markWorkerLockHeld: (held: boolean) => Effect.Effect<void>;
		readonly status: Effect.Effect<Status>;
		readonly deepHealth: Effect.Effect<DeepHealth>;
		/** Checks `Authorization: Bearer <secret>` or `X-Ponder-Ops-Secret: <secret>`, in constant time. */
		readonly access: (headers: Headers) => Access;
	}
>()("ponder/ops/InternalControl") {}

/** The service, from its options. The layer below gives it the real probes; the tests give it their own. */
export const make = Effect.fn("InternalControl.make")(function* (options: Options) {
	const draining = yield* Ref.make(false);
	const workerLockHeld = yield* Ref.make(false);
	const { probes } = options;

	const status = Effect.gen(function* () {
		const checks = yield* Effect.all(
			{ activeRuns: probes.activeRuns, dbOk: probes.dbOk, pythonReady: probes.pythonReady, webBuildPresent: probes.webBuildPresent },
			{ concurrency: "unbounded" },
		);
		return {
			activeRuns: checks.activeRuns,
			draining: yield* Ref.get(draining),
			version: options.version,
			uptimeSeconds: Math.max(0, Math.floor((Date.now() - options.startedAt) / 1000)),
			dbOk: checks.dbOk,
			workerLockHeld: yield* Ref.get(workerLockHeld),
			pythonReady: checks.pythonReady,
			webBuildPresent: checks.webBuildPresent,
			s3Enabled: options.s3Enabled,
		} satisfies Status;
	});

	const deepHealth = Effect.gen(function* () {
		const checks = yield* Effect.all({ dbOk: probes.dbOk, pythonReady: probes.pythonReady, webBuildPresent: probes.webBuildPresent }, { concurrency: "unbounded" });
		const held = yield* Ref.get(workerLockHeld);
		return {
			// In development (npm run dev) Vite serves the pages, so dist/ does not matter.
			ok: checks.dbOk && (options.development || checks.webBuildPresent) && held,
			dbOk: checks.dbOk,
			webBuildPresent: checks.webBuildPresent,
			workerLockHeld: held,
			pythonReady: checks.pythonReady,
			draining: yield* Ref.get(draining),
		} satisfies DeepHealth;
	});

	const expected = Option.map(options.secret, (secret) => digest(Redacted.value(secret)));
	const access = (headers: Headers): Access => {
		if (Option.isNone(expected)) return "off";
		const given = sentSecret(headers);
		if (!given) return "denied";
		return timingSafeEqual(digest(given), expected.value) ? "allowed" : "denied";
	};

	return InternalControl.of({
		draining: Ref.get(draining),
		setDraining: (on) => Ref.set(draining, on),
		workerLockHeld: Ref.get(workerLockHeld),
		markWorkerLockHeld: (held) => Ref.set(workerLockHeld, held),
		status,
		deepHealth,
		access,
	});
});

/** The secret in a request: a bearer token, else X-Ponder-Ops-Secret. */
function sentSecret(headers: Headers) {
	const bearer = /^Bearer\s+(.+)$/i.exec(headers.get("Authorization") ?? "");
	return bearer?.[1] ?? headers.get("X-Ponder-Ops-Secret") ?? "";
}

/** Both sides hashed, so the comparison takes the same time whatever the length of the secret sent. */
function digest(value: string) {
	return createHash("sha256").update(value).digest();
}

/** How long a probe of the database may take, as /health's ping. */
const PROBE_LIMIT = Duration.seconds(3);

/**
 * `effect`, answered within PROBE_LIMIT, else `fallback`. As Database.pingWithin: the work runs
 * in a fiber of its own, so a query on a hung connection never holds the answer up while it is cancelled.
 */
const within = <A, E>(effect: Effect.Effect<A, E>, fallback: A) =>
	Effect.gen(function* () {
		const fiber = yield* Effect.forkDetach(effect);
		return yield* Fiber.join(fiber).pipe(
			Effect.timeout(PROBE_LIMIT),
			Effect.onError(() => Effect.forkDetach(Fiber.interrupt(fiber))),
			Effect.orElseSucceed(() => fallback),
		);
	});

const PackageJson = Schema.fromJsonString(Schema.Struct({ version: Schema.String }));

/** package.json's version, from the folder the server starts in (the release's folder), else "dev". */
const packageVersion = Effect.tryPromise(() => readFile(resolve("package.json"), "utf8")).pipe(
	Effect.flatMap(Schema.decodeUnknownEffect(PackageJson)),
	Effect.map((pkg) => pkg.version),
	Effect.orElseSucceed(() => "dev"),
);

export const layer = Layer.effect(
	InternalControl,
	Effect.gen(function* () {
		const config = yield* PonderConfig.PonderConfig;
		const sql = yield* PgClient.PgClient;
		const runs = yield* ThreadRuns.ThreadRuns;
		const sandbox = yield* Sandbox.Sandbox;
		const version = Option.isSome(config.releaseVersion) ? config.releaseVersion.value : yield* packageVersion;
		return yield* make({
			secret: config.opsInternalSecret,
			version,
			s3Enabled: Option.isSome(config.objectStore),
			development: config.development,
			startedAt: Date.now(),
			probes: {
				activeRuns: within(Effect.map(runs.unfinished, (unfinished) => unfinished.length), 0),
				dbOk: Database.pingWithin(PROBE_LIMIT).pipe(
					Effect.provideService(PgClient.PgClient, sql),
					Effect.as(true),
					Effect.orElseSucceed(() => false),
				),
				pythonReady: Effect.map(sandbox.readyNow, Option.getOrElse(() => false)),
				webBuildPresent: Effect.sync(() => existsSync(join(WEB_BUILD, "index.html"))),
			},
		});
	}),
);
