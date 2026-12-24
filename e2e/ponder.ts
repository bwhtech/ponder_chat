/**
 * Ponder's build (.output/, from `npm run build`) as the tests run it: on a new, empty
 * database, with every OpenRouter call and email sent to the fake. start.ts starts the
 * server that most tests share; each durability file starts its own, because it stops it (durability.ts).
 */
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, readdirSync, statSync } from "node:fs";
import * as path from "node:path";
import postgres from "postgres";
import { FAKE_RAG_KEY } from "../server/rag/fake-rag-max.ts";
import { FAKE_KEY } from "./fake/server.ts";
import { e2e } from "./env.ts";

/** Drops the database and makes it again, with the workflow's tables. Its name must end in "_e2e". */
export async function newDatabase(databaseUrl: string) {
	const database = new URL(databaseUrl).pathname.slice(1);
	if (!database.endsWith("_e2e")) throw new Error(`Refusing to reset "${database}": the test database's name must end in "_e2e". Each run drops it.`);
	const server = new URL(databaseUrl);
	server.pathname = "/postgres";
	const admin = postgres(server.href, { onnotice: () => {} });
	await admin.unsafe(`drop database if exists "${database}" with (force)`);
	await admin.unsafe(`create database "${database}"`);
	await admin.end();
	// The workflow's tables. Ponder creates its own when it starts.
	const bootstrap = spawnSync(path.join(process.cwd(), "node_modules", ".bin", "bootstrap"), [], { env: ponderEnv(e2e.port, databaseUrl), stdio: "inherit" });
	if (bootstrap.status !== 0) throw new Error(`bootstrap failed with status ${bootstrap.status}.`);
}

/** The environment of a Ponder under test. */
export function ponderEnv(port: number, databaseUrl: string): NodeJS.ProcessEnv {
	// Only what Node and npm need from this shell. A shell with Ponder's own settings, such
	// as an S3 bucket or another default model, must not reach the server under test.
	const shell = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(PATH|HOME|USER|TMPDIR|LANG|LC_\w+|TZ|CI|NODE_\w+|npm_\w+)$/i.test(name)));
	return {
		...shell,
		DATABASE_URL: databaseUrl,
		WORKFLOW_TARGET_WORLD: "@workflow/world-postgres",
		WORKFLOW_POSTGRES_URL: databaseUrl,
		WORKFLOW_POSTGRES_APPLICATION_MANAGED_SHUTDOWN: "1",
		WORKFLOW_POSTGRES_MAX_POOL_SIZE: "20",
		WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "15",
		BETTER_AUTH_SECRET: "e2e-secret-for-tests-only-0123456789abcdef",
		PORT: String(port),
		// Both loopbacks: the tests use 127.0.0.1, and the embed host, embed.localhost, resolves to ::1 first on Linux.
		HOST: "::",
		// Dashboards' frames come from this host (server/embed/, docs/adr/0002). Browsers resolve every *.localhost
		// to this machine and count it as secure, so its Secure cookies work over http, as on a real https host.
		PONDER_EMBED_HOST: `embed.localhost:${port}`,
		// Every OpenRouter call and every email goes to the fake.
		OPENROUTER_API_KEY: FAKE_KEY,
		OPENROUTER_BASE_URL: `${e2e.fakeUrl}/api`,
		CLOUDFLARE_API_URL: `${e2e.fakeUrl}/client/v4`,
		CLOUDFLARE_ACCOUNT_ID: "fake",
		CLOUDFLARE_EMAIL_TOKEN: "fake",
		PONDER_EMAIL_FROM: "Ponder Chat <ponder@example.com>",
		// Workspace documents go to the stand-in for RAG Max (server/rag/fake-rag-max.ts), which reads them by itself.
		RAG_URL: e2e.ragUrl,
		RAG_API_KEY: FAKE_RAG_KEY,
		// Sign-in with Microsoft goes to the stand-in (microsoft/server.ts), once a test sets it up.
		PONDER_MICROSOFT_AUTHORITY: e2e.microsoftUrl,
		// The test MCP servers are on 127.0.0.1 and use http. This lets connectors reach them (server/net/NetGuard.ts).
		MCP_ALLOW_PRIVATE_NETWORKS: "1",
		// The sweep (server/workflow/sweep.ts) every second, so tests see its work at once.
		PONDER_SWEEP_SECONDS: "1",
		// Python needs Deno and Pyodide (npm run sandbox:setup). Off, unless E2E_PYTHON=1.
		PONDER_PYTHON: process.env.E2E_PYTHON === "1" ? "on" : "off",
		// Traces go to the fake, which tracing.spec.ts reads, or to E2E_OTEL_ENDPOINT, such as a
		// local Jaeger (README, "Tracing"). Sent every 100 ms, so a test does not wait long.
		OTEL_EXPORTER_OTLP_ENDPOINT: process.env.E2E_OTEL_ENDPOINT ?? e2e.fakeUrl,
		OTEL_BSP_SCHEDULE_DELAY: "100",
		...(process.env.PONDER_DENO && { PONDER_DENO: process.env.PONDER_DENO }),
		...(process.env.PONDER_DENO_DIR && { PONDER_DENO_DIR: process.env.PONDER_DENO_DIR }),
		...coverageEnv(shell),
	};
}

/**
 * Server coverage (PONDER_COVERAGE=1, npm run e2e:coverage): Node writes the server's V8 coverage to
 * NODE_V8_COVERAGE, e2e-server/ in the coverage directory unless the shell names another one, for
 * scripts/coverage-merge.ts. Node writes it when the process exits, but Playwright ends its web
 * server (start.ts) with SIGKILL, which writes nothing. So the server also writes it on SIGUSR2,
 * by a module loaded first (--import), and flushServerCoverage sends that signal. Each write
 * holds what ran since the last one; the merge adds them up.
 */
function coverageEnv(shell: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	if (process.env.PONDER_COVERAGE !== "1") return {};
	const directory = serverCoverageDirectory();
	mkdirSync(directory, { recursive: true });
	const onSignal = `import { takeCoverage } from "node:v8"; process.on("SIGUSR2", () => takeCoverage());`;
	const options = [shell.NODE_OPTIONS, `--import=data:text/javascript,${encodeURIComponent(onSignal)}`].filter(Boolean).join(" ");
	return { NODE_V8_COVERAGE: directory, NODE_OPTIONS: options };
}

/**
 * Has the Ponder on `port`, or with `pid`, write the coverage it has collected so far, and waits
 * until the file is written. Does nothing unless PONDER_COVERAGE=1, and never fails a test.
 */
export async function flushServerCoverage(server: { port: number } | { pid: number }) {
	if (process.env.PONDER_COVERAGE !== "1") return;
	const directory = serverCoverageDirectory();
	const pid = "pid" in server ? server.pid : listeningPid(server.port);
	if (!pid) return;
	const ownFiles = () => readdirSync(directory).filter((name) => name.startsWith(`coverage-${pid}-`));
	const before = new Set(ownFiles());
	try {
		process.kill(pid, "SIGUSR2");
	} catch {
		return;
	}
	// The new file, once its size holds still: Node writes it in one go.
	let size = -1;
	for (let tries = 0; tries < 100; tries++) {
		await new Promise((done) => setTimeout(done, 100));
		const written = ownFiles().find((name) => !before.has(name));
		if (!written) continue;
		const now = statSync(path.resolve(directory, written)).size;
		if (now > 0 && now === size) return;
		size = now;
	}
	console.warn(`flushServerCoverage: Ponder ${pid} wrote no coverage in 10 seconds.`);
}

/**
 * Where coverage goes: .coverage/, or PONDER_COVERAGE_DIR, for a run beside another one
 * (scripts/coverage-merge.ts reads the same variable).
 */
export const coverageDirectory = path.resolve(process.env.PONDER_COVERAGE_DIR ?? ".coverage");

function serverCoverageDirectory() {
	return path.resolve(process.env.NODE_V8_COVERAGE ?? `${coverageDirectory}/e2e-server`);
}

/** The process that listens on `port`, on this machine. */
function listeningPid(port: number) {
	try {
		const out = execFileSync("lsof", ["-t", "-sTCP:LISTEN", `-iTCP:${port}`], { encoding: "utf8" });
		return Number(out.trim().split("\n")[0]) || undefined;
	} catch {
		return undefined;
	}
}

/** A Ponder server that a test can stop, as a crash (SIGKILL) or a deploy (SIGTERM) does, and start again. */
export class PonderServer {
	private process: ChildProcess | undefined;

	constructor(
		private readonly port: number,
		private readonly databaseUrl: string,
	) {}

	get url() {
		return `http://127.0.0.1:${this.port}`;
	}

	/** Starts the server, and waits until it says it is ready. */
	async start() {
		const ponder = spawn("node", [".output/server/index.mjs"], { env: ponderEnv(this.port, this.databaseUrl), stdio: ["ignore", "pipe", "pipe"] });
		this.process = ponder;
		await new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error(`Ponder on ${this.url} did not start in 60 seconds.`)), 60_000);
			ponder.stdout!.on("data", (data: Buffer) => {
				process.stdout.write(prefixed(data, this.port));
				if (data.toString().includes("Ponder Chat is ready")) {
					clearTimeout(timer);
					resolve();
				}
			});
			ponder.stderr!.on("data", (data: Buffer) => process.stderr.write(prefixed(data, this.port)));
			ponder.once("exit", (code) => reject(new Error(`Ponder on ${this.url} stopped with code ${code} before it was ready.`)));
		});
	}

	/**
	 * Stops the server with `signal`, and waits until the process is gone. With PONDER_COVERAGE=1 it
	 * first writes its coverage, except before SIGKILL: a crash must come at once, mid-reply.
	 */
	async stop(signal: NodeJS.Signals = "SIGTERM") {
		const ponder = this.process;
		if (!ponder || ponder.exitCode !== null || ponder.signalCode !== null) return;
		if (signal !== "SIGKILL" && ponder.pid) await flushServerCoverage({ pid: ponder.pid });
		const exited = new Promise((resolve) => ponder.once("exit", resolve));
		ponder.kill(signal);
		await exited;
	}
}

function prefixed(data: Buffer, port: number) {
	return data
		.toString()
		.split("\n")
		.filter(Boolean)
		.map((line) => `[ponder ${port}] ${line}\n`)
		.join("");
}
