/**
 * The HTTP app (app.ts) through Hono, on a runtime of stand-in services: the page policy,
 * /health, the routes before the session check, the session check itself, every route of
 * the app's own (the sub-apps have their own tests), the rate limits and body limits, the
 * error mappings, and the answers to errors no route expected. The two routes that read
 * Postgres themselves (search, credit usage) run on TEST_DATABASE_URL, in a schema of
 * their own, and skip without it.
 */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import * as PgClient from "@effect/sql-pg/PgClient";
import { afterAll, afterEach, assert, beforeAll, describe, it, vi } from "@effect/vitest";
import type { UIMessageChunk } from "ai";
import type * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { Client } from "pg";
import * as AdminActions from "./admin/AdminActions.ts";
import app from "./app.ts";
import * as Auth from "./auth/Auth.ts";
import * as SignInProviders from "./auth/SignInProviders.ts";
import * as Branding from "./branding/Branding.ts";
import * as PonderConfig from "./config.ts";
import * as Credits from "./credits/Credits.ts";
import { MAX_RECORDING_BYTES } from "./dictation/transcribe.ts";
import type * as EmailSettings from "./email/EmailSettings.ts";
import * as Files from "./files.ts";
import { fileBytes } from "../shared/file-size.ts";
import * as InternalControl from "./internal-control.ts";
import * as RateLimits from "./limits/RateLimits.ts";
import * as McpServer from "./mcp-server/McpServer.ts";
import * as Memory from "./memory.ts";
import * as Models from "./models/Models.ts";
import * as Accounts from "./people/Accounts.ts";
import * as Sandbox from "./python/pyodide.ts";
import type { runtime } from "./runtime/runtime.ts";
import * as Settings from "./settings/Settings.ts";
import * as Skills from "./skills.ts";
import * as Teams from "./teams/Teams.ts";
import * as Runs from "./telemetry/Runs.ts";
import { expected, jsonBody } from "./test-json.ts";
import { ThreadCache } from "./thread-cache.ts";
import * as ReplyFeedback from "./threads/ReplyFeedback.ts";
import * as Threads from "./threads/Threads.ts";
import { WEB_BUILD } from "./web-build.ts";
import * as WebBuild from "./web-build.ts";
import * as Replies from "./workflow/replies.ts";
import * as ThreadRuns from "./workflow/runs.ts";
import * as ConnectorStore from "./mcp/ConnectorStore.ts";
import * as Workspaces from "./workspaces/Workspaces.ts";

/** A service with only the methods a test needs: a call to any other is a defect, a 500. */
const stub = <I, S>(tag: Context.Key<I, S>, impl: Partial<S>) => Layer.succeed(tag, expected<S>(impl));

type Stubs = {
	signedIn?: boolean;
	/** Seconds to wait, per limit: a limit not named here lets the request through. */
	limits?: Partial<Record<RateLimits.LimitName, number>>;
	/** Which Postgres the routes that read it themselves get: the test's own, one that is down, or none. */
	database?: "test" | "down";
	credits?: Partial<Credits.Credits["Service"]>;
	threads?: Partial<Threads.Threads["Service"]>;
	replies?: Partial<Replies.Replies["Service"]>;
	feedback?: Partial<ReplyFeedback.ReplyFeedback["Service"]>;
	files?: Partial<Files.Files["Service"]>;
	webBuild?: Partial<WebBuild.WebBuild["Service"]>;
	adminActions?: Partial<AdminActions.AdminActions["Service"]>;
};

const RUNTIME = Symbol.for("ponder.runtime");
let installed: ReturnType<typeof runtime> | undefined;
let calls: unknown[][] = [];
const called = (name: string, ...args: unknown[]) => Effect.sync(() => void calls.push([name, ...args]));
const callsTo = (name: string) => calls.filter(([one]) => one === name).map(([, ...args]) => args);

const base = process.env.TEST_DATABASE_URL;
const schema = `test_app_${Math.random().toString(36).slice(2, 10)}`;
const withSearchPath = (url: string) => `${url}${url.includes("?") ? "&" : "?"}options=${encodeURIComponent(`-csearch_path=${schema},public`)}`;

const CREDITS: Credits.CreditStatus = { limit: 100, used: 10, remaining: 90, resetsAt: "2026-12-07T00:00:00.000Z", extra: 0, request: null };
const SETTINGS: Settings.AppSettings = {
	defaultDailyCredits: 100,
	creditsPerUsd: 1000,
	pdfTextOnServer: true,
	compactionModel: Settings.DEFAULT_COMPACTION_MODEL,
	titleModel: Settings.DEFAULT_TITLE_MODEL,
	suggestionsModel: Settings.DEFAULT_SUGGESTIONS_MODEL,
	suggestionsUseChatModel: false,
	autoCostTier: "medium",
	schedulesEnabled: true,
	maxSchedulesPerUser: 10,
	timezone: Settings.DEFAULT_TIMEZONE,
	orgDailyCredits: null,
	maxFileMb: 10,
	maxDocumentMb: 10,
};
const MODELS: Models.Pickable = { models: [{ id: "m/one", name: "One", provider: "p", description: "d", readsPdf: true }], defaultModel: "m/one" };
const LOGO = { data: Buffer.from("<svg/>"), mediaType: "image/svg+xml", version: 4 };

/** A reply's stream: one start chunk, then the end. */
const replyStream = () =>
	new ReadableStream<UIMessageChunk>({
		start(controller) {
			controller.enqueue({ type: "start" });
			controller.close();
		},
	});

/** Makes the app's runtime one of stand-ins, with the test's changes to them. */
function install(stubs: Stubs = {}) {
	const { signedIn = true, limits = {}, database } = stubs;
	const user = { id: "ana", email: "ana@example.invalid", name: "Ana" };
	const layers = [
		stub(Auth.Auth, {
			session: () => Effect.succeed(signedIn ? Option.some(expected<Auth.Session>({ user, session: { id: "session-ana" } })) : Option.none()),
			getSession: () => Effect.succeed(Option.none()),
			handler: (request) => Effect.as(called("authHandler", request.method, new URL(request.url).pathname), Response.json({ session: null })),
		}),
		stub(PonderConfig.PonderConfig, { hosts: ["chat.example.org"], embedHost: Option.none() }),
		stub(RateLimits.RateLimits, { take: (limit) => Effect.succeed(limits[limit] ?? 0) }),
		stub(Branding.Branding, {
			appName: Effect.succeed("Ponder Chat"),
			versions: Effect.succeed({ light: 4, dark: null }),
			logo: (theme) => Effect.succeed(theme === "light" ? Option.some(LOGO) : Option.none()),
		}),
		stub(SignInProviders.SignInProviders, { active: Effect.succeed({ version: 1, microsoft: Option.none(), email: true }) }),
		stub(Accounts.Accounts, {
			onboarding: { seen: () => Effect.succeed(["chat", "org", "team"]), dismiss: () => Effect.void },
			roleOf: () => Effect.succeed("user" as const),
			isAdmin: () => Effect.succeed(true),
			statusOf: (id) => Effect.succeed(Option.some({ id, email: `${id}@example.invalid`, name: id, role: "admin" as const, banned: false })),
		}),
		stub(AdminActions.AdminActions, { ...stubs.adminActions }),
		stub(Teams.Teams, { adminScope: () => Effect.succeed(Option.none()) }),
		stub(McpServer.McpServer, { capabilities: () => ({ enabled: false, toolsets: [], toolCount: 0 }) }),
		stub(Credits.Credits, {
			status: () => Effect.succeed(CREDITS),
			request: (asker, origin) =>
				Effect.as(called("requestCredits", asker.id, origin), { ...CREDITS, request: { status: "pending" as const, createdAt: "2026-12-06T10:00:00.000Z", credits: null } }),
			...stubs.credits,
		}),
		stub(Settings.Settings, { get: Effect.succeed(SETTINGS) }),
		stub(Sandbox.Sandbox, { ready: Effect.succeed(true), readyNow: Effect.succeed(Option.some(true)) }),
		stub(Models.Models, { available: Effect.succeed(MODELS), cached: Effect.succeed(Option.some(MODELS)) }),
		stub(Skills.Skills, { active: Effect.succeed([{ name: "tone", description: "Write plainly.", automatic: true, body: "Secret." }]) }),
		stub(Threads.Threads, {
			list: (owner, workspace) => Effect.as(called("listThreads", owner, workspace), expected<Threads.ThreadSummary[]>([{ id: "t1", title: "Plans" }])),
			rename: (id, owner, title) => Effect.as(called("rename", id, owner, title), id === "t1"),
			markRead: (id) => Effect.succeed(id === "t1"),
			restore: (id) => Effect.succeed(id === "t1"),
			trashed: (owner) => Effect.as(called("trashed", owner), expected<Threads.TrashedThread[]>([{ id: "t1", title: "Plans" }])),
			owner: (id) => Effect.succeed(id === "t1" ? Option.some("ana") : id === "t2" ? Option.some("bob") : Option.none()),
			version: () => Effect.succeed(Option.none()),
			...stubs.threads,
		}),
		stub(ThreadRuns.ThreadRuns, { latest: () => Effect.succeed(Option.none()) }),
		stub(ThreadCache, {}),
		stub(Replies.Replies, {
			start: (input) => Effect.as(called("start", input), { runId: "run-1", stream: replyStream(), followed: false }),
			follow: (id, owner, index) => Effect.as(called("follow", id, owner, index), id === "t1" ? Option.some({ runId: "run-1", stream: replyStream() }) : Option.none()),
			stop: (id) => Effect.succeed(id === "t1"),
			remove: (id) => Effect.succeed(id === "t1"),
			trash: (id) => Effect.succeed(id === "t1"),
			emptyTrash: (owner) => Effect.as(called("emptyTrash", owner), 2),
			whenFinished: (id) => called("whenFinished", id),
			...stubs.replies,
		}),
		stub(ReplyFeedback.ReplyFeedback, {
			forThread: () => Effect.succeed({ m1: "up" as const }),
			vote: (thread, message, owner, rating) => Effect.as(called("vote", thread, message, owner, rating), thread === "t1"),
			clear: (thread) => Effect.succeed(thread === "t1"),
			...stubs.feedback,
		}),
		stub(Memory.Memory, { threadSaves: (user, thread, options) => Effect.as(called("threadSaves", user, thread, options), []) }),
		stub(Files.Files, {
			save: (owner, file) => Effect.as(called("save", owner, file.name), { id: "f1", url: "/api/files/f1", name: file.name, mediaType: file.type, size: file.size }),
			load: (id) => Effect.succeed(id === "f1" ? Option.some({ name: "notes.txt", media_type: "text/plain", data: Buffer.from("hello"), text: null }) : Option.none()),
			...stubs.files,
		}),
		stub(Runs.Runs, { usageReport: (query) => Effect.as(called("usageReport", query), expected<Runs.UsageReport>({ runs: 0 })) }),
		stub(WebBuild.WebBuild, { template: Effect.fail(new WebBuild.NoWebBuild({ cause: new Error("no build") })), ...stubs.webBuild }),
		stub(Workspaces.Workspaces, { list: () => Effect.succeed([]) }),
		stub(ConnectorStore.ConnectorStore, { connectionsForReply: () => Effect.succeed([]) }),
		// The server is not draining: every chat is admitted (internal-routes.ts, admitChat).
		stub(InternalControl.InternalControl, { admitChat: Effect.succeed(true), releaseChat: Effect.void }),
	] as const;
	const services = Layer.mergeAll(...layers);
	const pg =
		database === "test" && base
			? PgClient.layer({ url: Redacted.make(withSearchPath(base)), maxConnections: 2 })
			: database === "down"
				? PgClient.layer({ url: Redacted.make("postgres://nobody@127.0.0.1:9/none"), connectTimeout: Duration.seconds(2) })
				: Layer.empty;
	void installed?.dispose();
	installed = expected<ReturnType<typeof runtime>>(ManagedRuntime.make(Layer.mergeAll(services, pg)));
	Reflect.set(globalThis, RUNTIME, installed);
}

afterEach(() => {
	calls = [];
});
afterAll(async () => {
	await installed?.dispose();
	Reflect.deleteProperty(globalThis, RUNTIME);
});

type Answer<Body> = { status: number; headers: Headers; body: Body };

/** Ponder's own pages send their origin on every change (server/app.ts refuses changes from other sites). */
const ORIGIN = "https://chat.example.org";

async function call<Body = unknown>(method: string, path: string, json?: unknown): Promise<Answer<Body>> {
	const headers: Record<string, string> = { host: "chat.example.org", Origin: ORIGIN };
	if (json !== undefined) headers["Content-Type"] = "application/json";
	const response = await app.request(path, { method, headers, body: json === undefined ? undefined : JSON.stringify(json) });
	return { status: response.status, headers: response.headers, body: await jsonBody<Body>(response) };
}

async function text(method: string, path: string, init: Omit<RequestInit, "headers"> & { headers?: Record<string, string> } = {}) {
	const response = await app.request(path, { method, ...init, headers: { Origin: ORIGIN, ...init.headers } });
	return { status: response.status, headers: response.headers, body: await response.text() };
}

const chat = (body: unknown) => text("POST", "/api/chat", { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const message = { id: "m1", role: "user", parts: [{ type: "text", text: "Hi" }] };

describe("the app", () => {
	describe("before the session check", () => {
		it("answers /health once the database answers, and sets the page policy", async () => {
			install({ database: base ? "test" : "down" });
			const answer = await text("GET", "/health");
			if (base) assert.deepStrictEqual([answer.status, answer.body], [200, "ok"]);
			assert.include(answer.headers.get("Content-Security-Policy"), "frame-src 'none'");
		});

		it("answers 503 to /health when the database is down", async () => {
			install({ database: "down" });
			assert.deepStrictEqual((await text("GET", "/health")).body, "database unavailable");
			assert.strictEqual((await text("GET", "/health")).status, 503);
		});

		it("answers the logos that are set", async () => {
			install({ signedIn: false });
			assert.deepStrictEqual((await call("GET", "/api/brand")).body, { logos: { light: 4, dark: null }, appName: "Ponder Chat" });
		});

		it("serves a logo for good at its version, and checks again without it", async () => {
			install({ signedIn: false });
			const kept = await app.request("/api/brand/logo/light?v=4");
			assert.deepStrictEqual([kept.status, await kept.text()], [200, "<svg/>"]);
			assert.strictEqual(kept.headers.get("Cache-Control"), "public, max-age=31536000, immutable");
			assert.strictEqual(kept.headers.get("Content-Type"), "image/svg+xml");
			assert.strictEqual(kept.headers.get("Content-Security-Policy"), "default-src 'none'; style-src 'unsafe-inline'; sandbox");
			assert.strictEqual(kept.headers.get("X-Content-Type-Options"), "nosniff");
			assert.strictEqual((await app.request("/api/brand/logo/light?v=3")).headers.get("Cache-Control"), "no-cache");
		});

		it("answers 404 for a theme with no logo or no such theme", async () => {
			install({ signedIn: false });
			assert.deepStrictEqual(await call("GET", "/api/brand/logo/dark").then(({ status, body }) => [status, body]), [404, { error: "Not found" }]);
			assert.strictEqual((await call("GET", "/api/brand/logo/sepia")).status, 404);
		});

		it("answers the ways to sign in", async () => {
			install({ signedIn: false });
			assert.deepStrictEqual((await call("GET", "/api/sign-in")).body, { microsoft: false, email: true });
		});

		it("hands /api/auth/* to Better Auth", async () => {
			install({ signedIn: false });
			assert.deepStrictEqual((await call("GET", "/api/auth/get-session")).body, { session: null });
			assert.strictEqual((await call("POST", "/api/auth/sign-out", {})).status, 200);
			assert.deepStrictEqual(callsTo("authHandler"), [
				["GET", "/api/auth/get-session"],
				["POST", "/api/auth/sign-out"],
			]);
		});

		it("serves the OAuth callback of a connector", async () => {
			install({ signedIn: false });
			const answer = await text("GET", "/oauth/mcp/callback?code=c&state=s");
			assert.strictEqual(answer.status, 200);
			assert.include(answer.body, "Sign in to Ponder first");
		});
	});

	describe("the session check", () => {
		it("answers 401 on every other /api route to someone not signed in", async () => {
			install({ signedIn: false });
			assert.strictEqual((await call("PUT", "/api/me/onboarding", { area: "chat" })).status, 401);
			for (const path of ["/api/me", "/api/threads", "/api/admin/me", "/api/connectors", "/api/nothing"]) {
				assert.deepStrictEqual(await call("GET", path).then(({ status, body }) => [status, body]), [401, { error: "Sign in first." }], path);
			}
		});

		it("answers an unknown /api address in the API's shape, and the others with Hono's 404", async () => {
			install();
			assert.deepStrictEqual(await call("GET", "/api/nothing").then(({ status, body }) => [status, body]), [404, { error: "Not found" }]);
			assert.deepStrictEqual(await text("GET", "/no-such-page.txt").then(({ status, body }) => [status, body]), [404, "404 Not Found"]);
		});
	});

	describe("the person", () => {
		it("answers who is signed in, with their role and credits", async () => {
			install();
			assert.deepStrictEqual((await call("GET", "/api/me")).body, {
				user: { id: "ana", email: "ana@example.invalid", name: "Ana", role: "user", adminScope: null },
				credits: CREDITS,
				dashboards: { enabled: false, embedOrigin: null },
				mcp: { enabled: false, toolsets: [], toolCount: 0 },
			});
		});

		it("only accepts onboarding choices available to the signed-in person", async () => {
			install();
			const path = "/api/me/onboarding";
			assert.strictEqual((await call("PUT", path, { area: "unknown" })).status, 400);
			assert.strictEqual((await call("PUT", path, { area: "team" })).status, 403);
			assert.strictEqual((await call("PUT", path, { area: "chat" })).status, 200);
		});

		it("answers the features, the models and the skills, without the instructions", async () => {
			install();
			assert.deepStrictEqual((await call("GET", "/api/features")).body, { python: true, maxFileMb: 10, maxDocumentMb: 10 });
			assert.deepStrictEqual((await call("GET", "/api/models")).body, MODELS);
			assert.deepStrictEqual((await call("GET", "/api/skills")).body, { skills: [{ name: "tone", description: "Write plainly." }] });
		});

		it("answers the credits for today", async () => {
			install();
			assert.deepStrictEqual((await call("GET", "/api/credits")).body, CREDITS);
		});

		it("asks the admins for more credits, with a link to the person's address", async () => {
			install();
			const answer = await call<Credits.CreditStatus>("POST", "/api/credits/request");
			assert.strictEqual(answer.body.request?.status, "pending");
			assert.deepStrictEqual(callsTo("requestCredits"), [["ana", "https://chat.example.org"]]);
		});

		it("refuses a second request and one with credits left", async () => {
			install({ credits: { request: () => Effect.fail(new Credits.AlreadyAsked()) } });
			assert.deepStrictEqual(await call("POST", "/api/credits/request").then(({ status, body }) => [status, body]), [
				409,
				{ error: "You asked already. The admins have not answered yet." },
			]);
			install({ credits: { request: () => Effect.fail(new Credits.CreditsLeft()) } });
			assert.deepStrictEqual(await call("POST", "/api/credits/request").then(({ status, body }) => [status, body]), [400, { error: "You still have credits for today." }]);
		});

		it("answers 429 with when to try again, over a limit", async () => {
			install({ limits: { creditRequest: 90 } });
			const answer = await call("POST", "/api/credits/request");
			assert.deepStrictEqual([answer.status, answer.body], [429, { error: "Too many requests. Try again in 2 minutes." }]);
			assert.strictEqual(answer.headers.get("Retry-After"), "90");
			assert.deepStrictEqual(calls, []);
		});

		it("answers the person's usage, for one thread or all", async () => {
			install();
			assert.deepStrictEqual((await call("GET", "/api/usage?thread=t1")).body, { runs: 0 });
			await call("GET", "/api/usage");
			assert.deepStrictEqual(callsTo("usageReport"), [[{ user: "ana", thread: "t1" }], [{ user: "ana", thread: undefined }]]);
		});
	});

	describe("threads", () => {
		it("lists the person's threads, gzipped with an ETag, and in one workspace", async () => {
			install();
			const answer = await app.request("/api/threads?workspace=w1", { headers: { "Accept-Encoding": "gzip" } });
			assert.strictEqual(answer.status, 200);
			assert.isString(answer.headers.get("ETag"));
			await call("GET", "/api/threads");
			assert.deepStrictEqual(callsTo("listThreads"), [
				["ana", "w1"],
				["ana", undefined],
			]);
		});

		it("answers an empty search without reading the database", async () => {
			install();
			assert.deepStrictEqual((await call("GET", "/api/threads/search?q=%20%2B%20")).body, { threads: [] });
			assert.deepStrictEqual((await call("GET", "/api/threads/search")).body, { threads: [] });
		});

		it("answers 429 to too many searches", async () => {
			install({ limits: { search: 5 } });
			assert.deepStrictEqual(await call("GET", "/api/threads/search?q=x").then(({ status, body }) => [status, body]), [
				429,
				{ error: "Too many requests. Try again in 5 seconds." },
			]);
		});

		it("renames a thread, to at most 120 characters, and answers 404 for another's", async () => {
			install();
			assert.deepStrictEqual((await call("PATCH", "/api/threads/t1", { title: "x".repeat(200) })).body, { ok: true });
			assert.deepStrictEqual((await call("PATCH", "/api/threads/t1", {})).body, { ok: true });
			assert.strictEqual((await call("PATCH", "/api/threads/t9", { title: "New" })).status, 404);
			assert.deepStrictEqual(callsTo("rename"), [
				["t1", "ana", "x".repeat(120)],
				["t1", "ana", ""],
				["t9", "ana", "New"],
			]);
		});

		it("moves a thread to the trash, and answers 404 for another's", async () => {
			install();
			assert.deepStrictEqual((await call("DELETE", "/api/threads/t1")).body, { ok: true });
			assert.deepStrictEqual(await call("DELETE", "/api/threads/t9").then(({ status, body }) => [status, body]), [404, { error: "Not found" }]);
		});

		it("restores a thread from the trash, and answers 404 for one not in it", async () => {
			install();
			assert.deepStrictEqual((await call("POST", "/api/threads/t1/restore")).body, { ok: true });
			assert.strictEqual((await call("POST", "/api/threads/t9/restore")).status, 404);
		});

		it("lists the person's trash, deletes from it for good, and empties it", async () => {
			install();
			assert.deepStrictEqual((await call("GET", "/api/trash")).body, { threads: [{ id: "t1", title: "Plans" }] });
			assert.deepStrictEqual((await call("DELETE", "/api/trash/t1")).body, { ok: true });
			assert.strictEqual((await call("DELETE", "/api/trash/t9")).status, 404);
			assert.deepStrictEqual((await call("DELETE", "/api/trash")).body, { deleted: 2 });
			assert.deepStrictEqual([...callsTo("trashed"), ...callsTo("emptyTrash")], [["ana"], ["ana"]]);
		});

		it("answers a thread not saved yet with no messages, never cached", async () => {
			install();
			const answer = await call("GET", "/api/threads/t1");
			assert.deepStrictEqual(answer.body, { messages: [], running: false });
			assert.strictEqual(answer.headers.get("Cache-Control"), "no-store");
		});

		it("marks a thread read, and answers 404 for another's", async () => {
			install();
			assert.deepStrictEqual((await call("POST", "/api/threads/t1/read")).body, { ok: true });
			assert.strictEqual((await call("POST", "/api/threads/t9/read")).status, 404);
		});

		it("answers a thread's memory decisions, and waits for the reply with ?wait", async () => {
			install();
			assert.deepStrictEqual((await call("GET", "/api/threads/t1/memory")).body, { saves: [] });
			await call("GET", "/api/threads/t1/memory?wait=1");
			assert.deepStrictEqual(callsTo("whenFinished"), [["t1"]]);
			assert.deepStrictEqual(callsTo("threadSaves"), [
				["ana", "t1", { settle: false }],
				["ana", "t1", { settle: true }],
			]);
		});
	});

	describe("feedback", () => {
		it("answers a thread's votes, never cached", async () => {
			install();
			const answer = await call("GET", "/api/threads/t1/feedback");
			assert.deepStrictEqual(answer.body, { feedback: { m1: "up" } });
			assert.strictEqual(answer.headers.get("Cache-Control"), "no-store");
		});

		it("saves a vote, and refuses one that is not up or down", async () => {
			install();
			assert.deepStrictEqual((await call("PUT", "/api/threads/t1/feedback/m1", { rating: "down" })).body, { rating: "down" });
			assert.strictEqual((await call("PUT", "/api/threads/t1/feedback/m1", { rating: "meh" })).status, 400);
			assert.deepStrictEqual(callsTo("vote"), [["t1", "m1", "ana", "down"]]);
		});

		it("waits for the person's own reply to be saved, then votes again", async () => {
			let votes = 0;
			install({ feedback: { vote: () => Effect.sync(() => ++votes > 1) } });
			assert.deepStrictEqual((await call("PUT", "/api/threads/t1/feedback/m1", { rating: "up" })).body, { rating: "up" });
			assert.deepStrictEqual([votes, callsTo("whenFinished")], [2, [["t1"]]]);
		});

		it("answers 404 for another's thread or one that is gone, without waiting", async () => {
			install({ feedback: { vote: () => Effect.succeed(false) } });
			assert.strictEqual((await call("PUT", "/api/threads/t2/feedback/m1", { rating: "up" })).status, 404);
			assert.strictEqual((await call("PUT", "/api/threads/t9/feedback/m1", { rating: "up" })).status, 404);
			assert.deepStrictEqual(callsTo("whenFinished"), []);
		});

		it("clears a vote, and answers 404 for none", async () => {
			install();
			assert.deepStrictEqual((await call("DELETE", "/api/threads/t1/feedback/m1")).body, { ok: true });
			assert.strictEqual((await call("DELETE", "/api/threads/t9/feedback/m1")).status, 404);
		});
	});

	describe("chat", () => {
		it("starts a reply and streams it, with its run's id", async () => {
			install();
			const answer = await chat({ id: "t1", messages: [message], model: "m/one", workspaceId: "w1" });
			assert.strictEqual(answer.status, 200);
			assert.strictEqual(answer.headers.get("x-workflow-run-id"), "run-1");
			assert.include(answer.body, '"type":"start"');
			assert.deepStrictEqual(callsTo("start"), [[{ threadId: "t1", owner: "ana", messages: [message], model: "m/one", workspaceId: "w1" }]]);
		});

		it("refuses nothing to send, in plain text", async () => {
			install();
			assert.deepStrictEqual(await chat({ id: "t1", messages: [] }).then(({ status, body }) => [status, body]), [400, "Nothing to send."]);
		});

		it("answers 413 to a chat too long to send", async () => {
			install();
			const answer = await chat({ id: "t1", messages: [{ ...message, parts: [{ type: "text", text: "x".repeat(8 * 1024 * 1024) }] }] });
			assert.deepStrictEqual([answer.status, answer.body], [413, "This chat is too long to send. Start a new chat."]);
		});

		it("answers 429 in plain text over the limit", async () => {
			install({ limits: { chat: 1 } });
			assert.deepStrictEqual(await chat({ id: "t1", messages: [message] }).then(({ status, body }) => [status, body]), [429, "Too many requests. Try again in 1 second."]);
		});

		it("answers each refusal of the reply with its status and the chat's text", async () => {
			const cases: [Replies.Replies["Service"]["start"], number, string][] = [
				[() => Effect.fail(new Replies.MessageRefused({ reason: "That file is gone." })), 400, "That file is gone."],
				[() => Effect.fail(new Replies.OutOfCredits({ hours: 1 })), 402, "You have used today's credits. They refill in about 1 hour."],
				[() => Effect.fail(new Replies.TooManyReplies()), 429, "You have too many replies in progress. Try again in a moment."],
				[() => Effect.fail(new Replies.ThreadNotYours({ threadId: "t2" })), 404, '{"error":"Not found"}'],
				[() => Effect.fail(new Workspaces.WorkspaceNotFound({ workspaceId: "w9" })), 404, "This workspace was not found."],
				[
					() => Effect.fail(new Replies.WorkspaceAccessLost({ threadId: "t1" })),
					403,
					"You no longer have access to this chat's workspace. You can read this chat, but not send in it.",
				],
			];
			for (const [start, status, body] of cases) {
				install({ replies: { start } });
				assert.deepStrictEqual(await chat({ id: "t1", messages: [message] }).then((answer) => [answer.status, answer.body]), [status, body]);
			}
		});

		it("follows a reply from where the page is, and 204 for a thread with no run", async () => {
			install();
			const answer = await text("GET", "/api/chat/t1/stream?startIndex=3");
			assert.deepStrictEqual([answer.status, answer.headers.get("x-workflow-run-id")], [200, "run-1"]);
			assert.strictEqual((await text("GET", "/api/chat/t9/stream?startIndex=-4")).status, 204);
			assert.deepStrictEqual(callsTo("follow"), [
				["t1", "ana", 3],
				["t9", "ana", 0],
			]);
		});

		it("stops a reply", async () => {
			install();
			assert.deepStrictEqual((await call("POST", "/api/chat/t1/stop")).body, { stopped: true });
			assert.deepStrictEqual((await call("POST", "/api/chat/t9/stop")).body, { stopped: false });
		});
	});

	describe("files", () => {
		const upload = async (form: FormData) => app.request("/api/files", { method: "POST", body: form, headers: { Origin: ORIGIN } });
		const withFile = (bytes: BlobPart, name = "notes.txt") => {
			const form = new FormData();
			form.set("file", new File([bytes], name, { type: "text/plain" }));
			return form;
		};

		it("saves an upload as the person's", async () => {
			install();
			const answer = await upload(withFile("hello"));
			assert.deepStrictEqual([answer.status, await answer.json()], [200, { id: "f1", url: "/api/files/f1", name: "notes.txt", mediaType: "text/plain", size: 5 }]);
			assert.deepStrictEqual(callsTo("save"), [["ana", "notes.txt"]]);
		});

		it("answers 400 for a form with no file, and the refusal with the file's name", async () => {
			install();
			const form = new FormData();
			form.set("file", "text");
			assert.deepStrictEqual(await upload(form).then(async (answer) => [answer.status, await answer.json()]), [400, { error: "No file in the upload." }]);
			install({ files: { save: () => Effect.fail(new Files.FileRefused({ reason: "spreadsheet" })) } });
			assert.deepStrictEqual(await upload(withFile("a,b", "sheet.xlsx")).then(async (answer) => [answer.status, await answer.json()]), [
				400,
				{ error: '"sheet.xlsx" is a spreadsheet. Save it as CSV and attach that instead.' },
			]);
		});

		it("answers 413 to a file over 10 MB, before the service sees it", async () => {
			install();
			const answer = await upload(withFile(new Uint8Array(fileBytes(SETTINGS.maxFileMb) + 128 * 1024)));
			assert.deepStrictEqual([answer.status, await answer.json()], [413, { error: "That file is larger than 10 MB." }]);
			assert.deepStrictEqual(calls, []);
		});

		it("answers 429 to too many uploads", async () => {
			install({ limits: { upload: 60 } });
			assert.strictEqual((await upload(withFile("x"))).status, 429);
		});

		it("serves the person's file for good, with its own headers, and 404 for another's", async () => {
			install();
			const answer = await app.request("/api/files/f1");
			assert.deepStrictEqual([answer.status, await answer.text()], [200, "hello"]);
			assert.strictEqual(answer.headers.get("Cache-Control"), "private, max-age=31536000, immutable");
			assert.strictEqual(answer.headers.get("X-Content-Type-Options"), "nosniff");
			// The API's files set their own policy, if any: the page policy is not added.
			assert.notInclude(answer.headers.get("Content-Security-Policy") ?? "", "frame-src");
			assert.strictEqual((await app.request("/api/files/f9")).status, 404);
		});
	});

	describe("dictation", () => {
		const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]);
		const dictate = async (audio: Uint8Array<ArrayBuffer>) => app.request("/api/dictation", { method: "POST", body: audio, headers: { Origin: ORIGIN } });

		it("answers 402 to a person with no credits left", async () => {
			install({ credits: { status: () => Effect.succeed({ ...CREDITS, remaining: 0 }) } });
			const answer = await dictate(webm);
			assert.strictEqual(answer.status, 402);
			assert.match(await answer.text(), /You have used today's credits/);
		});

		it("answers 400 to what is not a recording, and 413 to one over the limit", async () => {
			install();
			assert.strictEqual((await dictate(new Uint8Array([1]))).status, 400);
			const answer = await dictate(new Uint8Array(MAX_RECORDING_BYTES + 1));
			assert.deepStrictEqual([answer.status, await answer.json()], [413, { error: "That recording is too long. Record it in shorter parts." }]);
		});

		it("answers 429 to too many recordings", async () => {
			install({ limits: { dictation: 60 } });
			assert.strictEqual((await dictate(webm)).status, 429);
		});
	});

	describe("pages", () => {
		it("serves the admin pages from the build", async () => {
			install();
			const built = existsSync(join(WEB_BUILD, "admin.html"));
			for (const path of ["/admin", "/admin/people"]) {
				const answer = await text("GET", path);
				assert.strictEqual(answer.status, built ? 200 : 404, path);
				assert.include(answer.headers.get("Content-Security-Policy"), "object-src 'none'");
			}
		});

		it("serves the chat page with its boot data", async () => {
			install({ webBuild: { template: Effect.succeed({ head: "<head></head>", tail: "<body></body>", prefetch: { everyone: [], admins: [] } }) } });
			const answer = await text("GET", "/");
			assert.strictEqual(answer.status, 200);
			assert.include(answer.body, 'id="ponder-boot"');
			assert.include(answer.headers.get("Content-Security-Policy"), "img-src 'self'");
		});

		it("keeps the build's assets for good, and not a missing one", async () => {
			install();
			const assets = join(WEB_BUILD, "assets");
			const asset = existsSync(assets) ? readdirSync(assets).find((name) => name.endsWith(".js")) : undefined;
			if (asset) {
				const answer = await app.request(`/assets/${asset}`);
				assert.strictEqual(answer.status, 200);
				assert.strictEqual(answer.headers.get("Cache-Control"), "public, max-age=31536000, immutable");
			}
			const missing = await app.request("/assets/missing-0000.js");
			assert.strictEqual(missing.status, 404);
			assert.notStrictEqual(missing.headers.get("Cache-Control"), "public, max-age=31536000, immutable");
		});
	});

	describe("errors no route expected", () => {
		it("answers 500 in the API's shape on an /api route", async () => {
			install({ threads: { markRead: () => Effect.die(new Error("the database is gone")) } });
			const { status, headers, body } = await call("POST", "/api/threads/t1/read");
			assert.deepStrictEqual([status, body], [500, { error: "Something went wrong. Try again.", requestId: headers.get("X-Request-Id") }]);
		});

		it("answers 500 in plain text on a chat route, for the chat transport", async () => {
			install({ replies: { stop: () => Effect.die(new Error("the workflow is gone")) } });
			const stopped = await text("POST", "/api/chat/t1/stop");
			assert.deepStrictEqual([stopped.status, stopped.body], [500, `Something went wrong. Try again. (${stopped.headers.get("X-Request-Id")})`]);
			install({ replies: { start: () => Effect.die(new Error("the workflow is gone")) } });
			const started = await chat({ id: "t1", messages: [message] });
			assert.deepStrictEqual([started.status, started.body], [500, `Something went wrong. Try again. (${started.headers.get("X-Request-Id")})`]);
		});

		it("logs an answer that does not fit its schema, and answers 500 in the API's shape", async () => {
			install({ adminActions: { emailSettings: Effect.succeed(expected<EmailSettings.EmailStatus>({ source: "pigeon" })) } });
			const logged = vi.spyOn(console, "error").mockImplementation(() => {});
			try {
				const { status, headers, body } = await call("GET", "/api/admin/email");
				const id = headers.get("X-Request-Id");
				assert.deepStrictEqual([status, body], [500, { error: "Something went wrong. Try again.", requestId: id }]);
				assert.deepStrictEqual(
					logged.mock.calls.map((args: unknown[]) => args[0]),
					[`request failed: GET /api/admin/email [${id}]:`],
				);
			} finally {
				logged.mockRestore();
			}
		});

		it("answers 500 with Hono's text on a page", async () => {
			install({ webBuild: { template: Effect.die(new Error("the disk is gone")) } });
			assert.deepStrictEqual(await text("GET", "/").then(({ status, body }) => [status, body]), [500, "Internal Server Error"]);
		});
	});
});

describe.skipIf(!base)("the routes that read Postgres", () => {
	const admin = () => new Client({ connectionString: base });

	beforeAll(async () => {
		const client = admin();
		await client.connect();
		await client.query(`create schema ${schema}`);
		await client.query(`create table ${schema}.charged_runs ("user" text, created_at timestamptz, model text, function_id text, cost_usd numeric)`);
		await client.query(`insert into ${schema}.charged_runs values ('ana', now(), 'm/one', null, 0.012), ('bob', now(), 'm/one', null, 5)`);
		await client.query(
			`create table ${schema}.threads (id text, owner text, title text, first_text text, updated_at timestamptz, messages jsonb, search tsvector, deleted_at timestamptz)`,
		);
		await client.query(
			`insert into ${schema}.threads values
				('t1', 'ana', 'Garden plans', 'Which tomatoes grow best in shade?', now(), '[{"role":"user","parts":[{"type":"text","text":"Which tomatoes grow best in shade?"}]}]', to_tsvector('simple', 'Garden plans tomatoes shade')),
				('t2', 'bob', 'Tomatoes too', null, now(), '[]', to_tsvector('simple', 'tomatoes'))`,
		);
		await client.end();
	});

	afterAll(async () => {
		const client = admin();
		await client.connect();
		await client.query(`drop schema if exists ${schema} cascade`);
		await client.end();
	});

	it("finds the person's own chats by the start of a word", async () => {
		install({ database: "test" });
		const { body } = await call<{ threads: { id: string; title: string; excerpt: string }[] }>("GET", "/api/threads/search?q=tomat");
		assert.deepStrictEqual(
			body.threads.map((thread) => [thread.id, thread.title]),
			[["t1", "Garden plans"]],
		);
	});

	it("answers the person's own credit usage", async () => {
		install({ database: "test" });
		const { status, body } = await call<{ total: number; models: { model: string; credits: number }[] }>("GET", "/api/credits/usage");
		assert.strictEqual(status, 200);
		assert.strictEqual(body.total, 12);
		assert.deepStrictEqual(body.models, [{ model: "m/one", credits: 12 }]);
	});
});
