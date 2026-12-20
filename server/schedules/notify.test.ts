/**
 * The emails about schedules' runs (notify.ts), on a real Postgres (TEST_DATABASE_URL), in
 * a schema of their own that the last step drops. The Mailer is a fake that keeps what it
 * was given, or fails when told to.
 *
 * Each test writes a settled run as the report or the start leaves it (schedule_runs) and
 * its chat (threads), runs the sweep's job, and reads the emails.
 */
import { afterAll, assert, beforeAll, beforeEach, describe, it } from "@effect/vitest";
import * as PgClient from "@effect/sql-pg/PgClient";
import type { UIMessage } from "ai";
import * as Effect from "effect/Effect";
import type { ScheduleNotify } from "../../shared/schedules.ts";
import type { Email } from "../email/Mailer.ts";
import { base, USERS_TABLE, useTestSchema } from "../workspaces/test-env.ts";

const tag = Math.random().toString(36).slice(2, 10);
const schema = `test_schedule_notify_${tag}`;
useTestSchema(schema);
process.env.PONDER_HOSTS = "chat.example.org";

const { runPromise, dispose } = await import("../runtime/runtime.ts");
const Threads = await import("../threads/Threads.ts");
const AdminEvents = await import("../admin/AdminEvents.ts");
const Settings = await import("../settings/Settings.ts");
const Workspaces = await import("../workspaces/Workspaces.ts");
const ConnectorStore = await import("../mcp/ConnectorStore.ts");
const Teams = await import("../teams/Teams.ts");
const ThreadRuns = await import("../workflow/runs.ts");
const Runs = await import("../telemetry/Runs.ts");
const Mailer = await import("../email/Mailer.ts");
const Schedules = await import("./Schedules.ts");
const { notifySettledRuns, replyText, MAX_REPLY } = await import("./notify.ts");
const { PAUSED_FAILURES, RUN_ERRORS } = await import("./report.ts");
const { PAUSED } = await import("./run.ts");

const ana = `ana-${tag}`;
const anaEmail = `${ana}@example.invalid`;
const ORIGIN = "https://chat.example.org";
const PROMPT = "Summarise the secret plans.";
const REPLY = "Here is your digest: <script>alert('x')</script> & more.";

const database = <A>(work: (sql: PgClient.PgClient) => Effect.Effect<A, unknown>) => runPromise(PgClient.PgClient.use(work).pipe(Effect.orDie));

let sent: Email[] = [];
/** Addresses the fake fails to send to, as Cloudflare would. */
let failing = new Set<string>();
const fake = Mailer.Mailer.of({
	send: (email) => (failing.has(email.to) ? Effect.fail(new Mailer.EmailNotSent({ status: 503 })) : Effect.sync(() => void sent.push(email))),
});
const notify = () => runPromise(notifySettledRuns.pipe(Effect.provideService(Mailer.Mailer, fake)));

type Options = { notify?: ScheduleNotify; includeReplyEmail?: boolean; owner?: string; enabled?: boolean; pausedReason?: string | null };
let made = 0;
async function schedule(options: Options = {}) {
	const id = `sched-${tag}-${made++}`;
	await database(
		(sql) => sql`
			insert into schedules (id, owner, title, prompt, model, rule, timezone, notify, include_reply_email, enabled, paused_reason)
			values (${id}, ${options.owner ?? ana}, 'Morning <digest>', ${PROMPT}, 'auto', ${sql.json({ freq: "daily", hour: 7, minute: 0 })}, 'Europe/London',
				${options.notify ?? "every_run"}, ${options.includeReplyEmail ?? false}, ${options.enabled ?? true}, ${options.pausedReason ?? null})`,
	);
	return id;
}

const user: UIMessage = { id: "u", role: "user", parts: [{ type: "text", text: PROMPT }] };
const replied: UIMessage = {
	id: "a",
	role: "assistant",
	parts: [
		{ type: "reasoning", text: "Thinking hard about secrets." },
		{ type: "tool-web_search", toolCallId: "w1", state: "output-available", input: { query: "secret tool input" }, output: "secret tool output" },
		{ type: "text", text: REPLY },
	],
} as UIMessage;

type Run = { status: "done" | "needs_approval" | "failed"; error?: string; finishedAgo?: number; thread?: boolean };
/** A settled run of the schedule, as the report (or a start that paused the schedule) left it. */
async function settled(scheduleId: string, run: Run) {
	const runId = `run-${tag}-${made++}`;
	const threadId = `sched-${runId}`;
	const at = new Date(Date.now() - (run.finishedAgo ?? 0));
	// Each run is due at a time of its own (schedule_runs' unique key).
	const scheduledFor = new Date(at.getTime() - made * 60_000);
	await database((sql) =>
		Effect.gen(function* () {
			yield* sql`
				insert into schedule_runs (id, schedule_id, scheduled_for, thread_id, status, error, started_at, finished_at, created_at)
				values (${runId}, ${scheduleId}, ${scheduledFor}, ${threadId}, ${run.status}, ${run.error ?? null}, ${at}, ${at}, ${at})`;
			if (run.thread !== false) {
				yield* sql`
					insert into threads (id, owner, messages, title, schedule_id, unread)
					values (${threadId}, ${ana}, ${sql.json([user, replied])}, 'Digest', ${scheduleId}, true)`;
			}
		}),
	);
	return { runId, threadId };
}

const notifiedAt = async (runId: string) =>
	(await database((sql) => sql<{ notified_at: Date | null }>`select notified_at from schedule_runs where id = ${runId}`))[0]!.notified_at;
const sentAbout = (title = "Morning <digest>") => sent.filter((email) => email.subject.includes(title));
const all = (email: Email) => `${email.subject}\n${email.text}\n${email.html}`;

describe.skipIf(!base)("schedule run emails", () => {
	beforeAll(async () => {
		await database((sql) =>
			Effect.gen(function* () {
				yield* sql.unsafe(`create schema if not exists ${schema}`);
				yield* sql.unsafe(USERS_TABLE);
				yield* sql`insert into users (id, name, email, role) values (${ana}, 'ana', ${anaEmail}, 'user')`;
				yield* sql`insert into users (id, name, email, role, banned) values (${`ben-${tag}`}, 'ben', ${`ben-${tag}@example.invalid`}, 'user', true)`;
			}),
		);
		await runPromise(
			Effect.gen(function* () {
				yield* Threads.Threads.use((threads) => threads.migrate);
				yield* AdminEvents.AdminEvents.use((events) => events.migrate);
				yield* Runs.Runs.use((runs) => runs.migrate);
				yield* Settings.Settings.use((settings) => settings.migrate);
				yield* Workspaces.Workspaces.use((workspaces) => workspaces.migrate);
				yield* ConnectorStore.ConnectorStore.use((store) => store.migrate);
				yield* Teams.Teams.use((teams) => teams.migrate);
				yield* ThreadRuns.ThreadRuns.use((runs) => runs.migrate);
				yield* Schedules.Schedules.use((service) => service.migrate);
			}),
		);
	});

	beforeEach(async () => {
		await database((sql) => sql`delete from schedules`);
		sent = [];
		failing = new Set();
	});

	afterAll(async () => {
		if (base) await database((sql) => sql.unsafe(`drop schema if exists ${schema} cascade`));
		await dispose();
	});

	it("every_run: emails a finished run with its title, status, time and chat link, and none of the chat", async () => {
		const id = await schedule();
		const { runId, threadId } = await settled(id, { status: "done" });

		await notify();

		assert.lengthOf(sent, 1);
		const [email] = sent;
		assert.strictEqual(email!.to, anaEmail);
		assert.strictEqual(email!.subject, "“Morning <digest>” finished");
		assert.include(email!.text, "Schedule: Morning <digest>");
		assert.include(email!.text, "Status: Finished");
		assert.include(email!.text, "(Europe/London)");
		assert.include(email!.text, `${ORIGIN}/?t=${threadId}`);
		assert.include(email!.html, "Morning &lt;digest&gt;");
		assert.include(email!.html, `href="${ORIGIN}/?t=${threadId}"`);
		for (const secret of ["digest:", "alert", PROMPT, "secret tool", "Thinking hard"]) assert.notInclude(all(email!), secret);
		assert.isNotNull(await notifiedAt(runId));
	});

	it("every_run: emails a run waiting for an approval with a link to its chat, and none of the chat", async () => {
		const id = await schedule({ includeReplyEmail: true });
		const { threadId } = await settled(id, { status: "needs_approval" });

		await notify();

		const [email] = sent;
		assert.strictEqual(email?.subject, "“Morning <digest>” is waiting for your approval");
		assert.include(email!.text, "Status: Waiting for approval");
		assert.include(email!.text, `${ORIGIN}/?t=${threadId}`);
		for (const secret of ["digest:", "alert", PROMPT, "secret tool"]) assert.notInclude(all(email!), secret);
	});

	it("every_run: emails a failed run with Ponder's error and a link to the schedule, and none of the chat", async () => {
		const id = await schedule({ includeReplyEmail: true });
		await settled(id, { status: "failed", error: RUN_ERRORS.failed });

		await notify();

		const [email] = sent;
		assert.strictEqual(email?.subject, "“Morning <digest>” failed");
		assert.include(email!.text, "Status: Failed");
		assert.include(email!.text, `Why: ${RUN_ERRORS.failed}`);
		assert.include(email!.text, `${ORIGIN}/?settings=schedules&schedule=${id}`);
		assert.include(email!.html, `href="${ORIGIN}/?settings=schedules&amp;schedule=${id}"`);
		for (const secret of ["digest:", "alert", PROMPT, "secret tool"]) assert.notInclude(all(email!), secret);
	});

	it("emails a schedule paused at its third failure as paused, saying why", async () => {
		const id = await schedule({ enabled: false, pausedReason: PAUSED_FAILURES });
		await settled(id, { status: "failed", error: RUN_ERRORS.cancelled, finishedAgo: 120_000 });
		await settled(id, { status: "failed", error: RUN_ERRORS.failed });

		await notify();

		assert.deepStrictEqual(
			sent.map((email) => email.subject),
			["“Morning <digest>” failed", "“Morning <digest>” is paused"],
		);
		assert.include(sent[1]!.text, "Status: Paused");
		assert.include(sent[1]!.text, `Why: ${PAUSED_FAILURES}`);
		assert.include(sent[1]!.text, `${ORIGIN}/?settings=schedules&schedule=${id}`);
	});

	it("emails a run that could not start and paused its schedule (its workspace is gone), with no chat", async () => {
		const id = await schedule({ notify: "failures_only", enabled: false, pausedReason: PAUSED.workspace });
		await settled(id, { status: "failed", error: PAUSED.workspace, thread: false });

		await notify();

		assert.lengthOf(sent, 1);
		assert.strictEqual(sent[0]!.subject, "“Morning <digest>” is paused");
		assert.include(sent[0]!.text, `Why: ${PAUSED.workspace}`);
	});

	it("failures_only: emails failed and waiting runs, and skips finished ones, marking them so they are not read again", async () => {
		const id = await schedule({ notify: "failures_only", includeReplyEmail: true });
		const done = await settled(id, { status: "done", finishedAgo: 3000 });
		await settled(id, { status: "needs_approval", finishedAgo: 2000 });
		await settled(id, { status: "failed", error: RUN_ERRORS.lost, finishedAgo: 1000 });

		await notify();

		assert.deepStrictEqual(
			sent.map((email) => email.subject),
			["“Morning <digest>” is waiting for your approval", "“Morning <digest>” failed"],
		);
		assert.isNotNull(await notifiedAt(done.runId));
	});

	it("off: sends no email, and marks the runs", async () => {
		const id = await schedule({ notify: "off" });
		const runs = [await settled(id, { status: "done" }), await settled(id, { status: "needs_approval" }), await settled(id, { status: "failed", error: RUN_ERRORS.failed })];

		await notify();

		assert.lengthOf(sent, 0);
		for (const { runId } of runs) assert.isNotNull(await notifiedAt(runId));
	});

	it("include_reply_email: a finished run's email carries the reply's text, escaped in HTML, and nothing else of the chat", async () => {
		const id = await schedule({ includeReplyEmail: true });
		await settled(id, { status: "done" });

		await notify();

		const [email] = sent;
		assert.include(email!.text, REPLY);
		assert.include(email!.html, "Here is your digest: &lt;script&gt;alert('x')&lt;/script&gt; &amp; more.");
		assert.notInclude(email!.html, "<script>");
		for (const secret of [PROMPT, "secret tool", "Thinking hard"]) assert.notInclude(all(email!), secret);
	});

	it("sends one email per run however many sweeps read it", async () => {
		const id = await schedule();
		await settled(id, { status: "done" });
		await settled(id, { status: "failed", error: RUN_ERRORS.failed });

		await Promise.all([notify(), notify()]);
		await notify();

		assert.lengthOf(sent, 2);
	});

	it("a failed send does not stop the others, and is tried again at the next sweep", async () => {
		const other = `cy-${tag}`;
		await database((sql) => sql`insert into users (id, name, email, role) values (${other}, 'cy', ${`${other}@example.invalid`}, 'user') on conflict do nothing`);
		const failingId = await schedule({ owner: other });
		const okId = await schedule();
		const failed = await settled(failingId, { status: "done", finishedAgo: 2000 });
		await settled(okId, { status: "done", finishedAgo: 1000 });
		failing = new Set([`${other}@example.invalid`]);

		await notify();

		assert.deepStrictEqual(
			sent.map((email) => email.to),
			[anaEmail],
		);
		assert.isNull(await notifiedAt(failed.runId));

		failing = new Set();
		await notify();
		assert.deepStrictEqual(
			sent.map((email) => email.to),
			[anaEmail, `${other}@example.invalid`],
		);
		assert.isNotNull(await notifiedAt(failed.runId));
	});

	it("sends nothing about a run that ended before the window, as at a deploy, or to a disabled account", async () => {
		const id = await schedule();
		await settled(id, { status: "done", finishedAgo: Schedules.NOTIFY_WINDOW_MS + 60_000 });
		const banned = await schedule({ owner: `ben-${tag}` });
		const { runId } = await settled(banned, { status: "failed", error: RUN_ERRORS.failed });

		await notify();

		assert.lengthOf(sentAbout(), 0);
		assert.isNotNull(await notifiedAt(runId));
	});

	it("takes the text of the last assistant message, and cuts a long one", () => {
		assert.strictEqual(replyText([user, replied]), REPLY);
		const long = replyText([{ id: "a", role: "assistant", parts: [{ type: "text", text: "x".repeat(MAX_REPLY + 100) }] }]);
		assert.isTrue(long.startsWith("x".repeat(MAX_REPLY)));
		assert.include(long, "The rest is in the chat.");
		assert.strictEqual(replyText([user]), "");
	});
});
