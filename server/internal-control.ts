import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as Clock from "effect/Clock";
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
	/**
	 * The workflow runs not marked finished (ThreadRuns.unfinished), plus the chats admitted
	 * whose run has no row yet. null when the database does not answer: an unknown count is
	 * never 0, or ponder-ops would restart the server under running replies.
	 */
	readonly activeRuns: number | null;
	readonly draining: boolean;
	/** PONDER_RELEASE_VERSION, else release-manifest.json's version, else package.json's, else "dev" (runningVersion). */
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

/** The checks of the parts that the process does not own. Each answers, and never fails: a part that is down is `false` or none. */
export type Probes = {
	/** The runs in the database; none when it does not answer in time. */
	readonly activeRuns: Effect.Effect<Option.Option<number>>;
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
		/**
		 * POST /api/chat, before anything else (internal-routes.ts, admitChat): false while
		 * draining; else the chat counts as an active run until releaseChat. The check and the
		 * count are one step, so a chat is either refused or counted by the drain.
		 */
		readonly admitChat: Effect.Effect<boolean>;
		/** After the chat's start ended: its thread_runs row is written, or it failed. */
		readonly releaseChat: Effect.Effect<void>;
		/** The chats admitted and not yet released. */
		readonly pendingAdmissions: Effect.Effect<number>;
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
	// Drain mode and the admitted chats in one Ref, so that admitChat reads one and changes the other atomically.
	const admission = yield* Ref.make({ draining: false, pending: 0 });
	const workerLockHeld = yield* Ref.make(false);
	const { probes } = options;
	const draining = Ref.get(admission).pipe(Effect.map((state) => state.draining));

	const status = Effect.gen(function* () {
		// The admitted chats first, then the database. A chat released in between wrote its
		// row before its release, so the database read sees it: it may count twice, never zero times.
		const { pending } = yield* Ref.get(admission);
		const checks = yield* Effect.all(
			{ activeRuns: probes.activeRuns, dbOk: probes.dbOk, pythonReady: probes.pythonReady, webBuildPresent: probes.webBuildPresent },
			{ concurrency: "unbounded" },
		);
		const now = yield* Clock.currentTimeMillis;
		return {
			activeRuns: Option.match(checks.activeRuns, { onNone: () => null, onSome: (runs) => runs + pending }),
			draining: yield* draining,
			version: options.version,
			uptimeSeconds: Math.max(0, Math.floor((now - options.startedAt) / 1000)),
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
			draining: yield* draining,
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
		draining,
		setDraining: (on) => Ref.update(admission, (state) => ({ ...state, draining: on })),
		admitChat: Ref.modify(admission, (state) => (state.draining ? [false, state] : [true, { ...state, pending: state.pending + 1 }])),
		releaseChat: Ref.update(admission, (state) => ({ ...state, pending: Math.max(0, state.pending - 1) })),
		pendingAdmissions: Ref.get(admission).pipe(Effect.map((state) => state.pending)),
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
 * `effect`'s value within PROBE_LIMIT, else none. As Database.pingWithin: the work runs in
 * a fiber of its own, so a query on a hung connection never holds the answer up while it is cancelled.
 */
const within = Effect.fn("InternalControl.within")(function* <A, E>(effect: Effect.Effect<A, E>) {
	const fiber = yield* Effect.forkDetach(effect);
	return yield* Fiber.join(fiber).pipe(
		Effect.timeout(PROBE_LIMIT),
		Effect.onError(() => Effect.forkDetach(Fiber.interrupt(fiber))),
		Effect.option,
	);
});

const VersionFile = Schema.fromJsonString(Schema.Struct({ version: Schema.NonEmptyString }));

/** The `version` of a JSON file, none when the file is missing or has no version. */
const versionIn = (file: string) =>
	Effect.tryPromise(() => readFile(file, "utf8")).pipe(
		Effect.flatMap(Schema.decodeUnknownEffect(VersionFile)),
		Effect.map((parsed) => parsed.version),
		Effect.option,
	);

/**
 * The version /_internal/status reports: PONDER_RELEASE_VERSION, else the version of the
 * release's release-manifest.json (scripts/package-release.ts), else package.json's, else "dev".
 * `dir` is the folder the server starts in: the release's folder.
 */
export const runningVersion = Effect.fn("InternalControl.runningVersion")(function* (releaseVersion: Option.Option<string>, dir: string) {
	if (Option.isSome(releaseVersion)) return releaseVersion.value;
	for (const name of ["release-manifest.json", "package.json"]) {
		const version = yield* versionIn(join(dir, name));
		if (Option.isSome(version)) return version.value;
	}
	return "dev";
});

export const layer = Layer.effect(
	InternalControl,
	Effect.gen(function* () {
		const config = yield* PonderConfig.PonderConfig;
		const sql = yield* PgClient.PgClient;
		const runs = yield* ThreadRuns.ThreadRuns;
		const sandbox = yield* Sandbox.Sandbox;
		return yield* make({
			secret: config.opsInternalSecret,
			version: yield* runningVersion(config.releaseVersion, resolve(".")),
			s3Enabled: Option.isSome(config.objectStore),
			development: config.development,
			startedAt: yield* Clock.currentTimeMillis,
			probes: {
				activeRuns: within(Effect.map(runs.unfinished, (unfinished) => unfinished.length)),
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
