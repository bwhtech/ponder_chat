/**
 * Better Auth's admin calls in the activity log (AdminAuthEvents.ts), on a real Postgres:
 * a revoked session names its owner, a call whose person is gone is still recorded, a
 * notice that could not be sent and a log that failed never fail the admin's change.
 * The activity log and the mailer are fakes that keep what they were given. Runs when
 * TEST_DATABASE_URL is set, in a schema of its own that is dropped at the end.
 */
import * as PgClient from "@effect/sql-pg/PgClient";
import { APIError } from "better-auth/api";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as ManagedRuntime from "effect/ManagedRuntime";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as AdminEvents from "../admin/AdminEvents.ts";
import * as PonderConfig from "../config.ts";
import * as Mailer from "../email/Mailer.ts";
import * as Database from "../runtime/Database.ts";
import * as AdminAuthEvents from "./AdminAuthEvents.ts";
import type { HookContext } from "./AdminAuthEvents.ts";

const schema = `test_admin_auth_${Math.random().toString(36).slice(2, 10)}`;
const databaseUrl = process.env.TEST_DATABASE_URL;
const url = databaseUrl && `${databaseUrl}${databaseUrl.includes("?") ? "&" : "?"}options=${encodeURIComponent(`-csearch_path=${schema}`)}`;

const recorded: AdminEvents.AdminEvent[] = [];
const sent: Mailer.Email[] = [];
const logs: string[] = [];
const fakes = { mailFails: false, recordDies: false };

const adminEvents = AdminEvents.AdminEvents.of({
	migrate: Effect.void,
	record: (event) => (fakes.recordDies ? Effect.die(new Error("record broke")) : Effect.sync(() => void recorded.push(event))),
	list: () => Effect.die("unused"),
});
const mailer = Mailer.Mailer.of({
	send: (email) => (fakes.mailFails ? Effect.fail(new Mailer.EmailNotSent({ status: 500 })) : Effect.sync(() => void sent.push(email))),
});
const logger = Logger.make(({ message }) => void logs.push((Array.isArray(message) ? message : [message]).map(String).join(" ")));

const layer = AdminAuthEvents.layer.pipe(
	Layer.provideMerge(Layer.mergeAll(Layer.succeed(AdminEvents.AdminEvents, adminEvents), Layer.succeed(Mailer.Mailer, mailer), Logger.layer([logger]))),
	Layer.provideMerge(Database.layer),
	Layer.provideMerge(PonderConfig.layerFromEnv(url ? { DATABASE_URL: url } : {})),
);
const runtime = ManagedRuntime.make(layer);
const database = <A, E>(use: (sql: PgClient.PgClient) => Effect.Effect<A, E>) => runtime.runPromise(PgClient.PgClient.use(use));
const hooks = <A, E>(use: (service: AdminAuthEvents.AdminAuthEvents["Service"]) => Effect.Effect<A, E>) => runtime.runPromise(AdminAuthEvents.AdminAuthEvents.use(use));

const admin = { id: "admin-1", email: "admin@example.com", name: "  " };

/** One admin call through both hooks, with `change` made in between, as Better Auth does. */
async function adminCall(path: string, body: Record<string, unknown> | null, change?: () => Promise<unknown>, returned?: unknown) {
	const context: HookContext["context"] = {};
	await hooks((service) => service.before({ path, body, context }));
	await change?.();
	Object.assign(context, { session: { user: admin }, returned });
	await hooks((service) => service.after({ path, body, context }));
}

describe.skipIf(!url)("AdminAuthEvents", () => {
	beforeAll(async () => {
		await database((sql) => sql`create schema ${sql.literal(schema)}`);
		await database(
			(sql) => sql`create table users (id text primary key, email text, name text, role text, banned boolean, "banReason" text, "banExpires" timestamptz, "emailVerified" boolean, image text)`,
		);
		await database((sql) => sql`create table sessions (token text primary key, "userId" text)`);
		await database((sql) => sql`insert into users (id, email, name, role, banned, "emailVerified") values ('u1', 'old@example.com', 'Asha', 'user', false, true)`);
		await database((sql) => sql`insert into sessions (token, "userId") values ('tok-1', 'u1')`);
	});
	afterAll(async () => {
		await database((sql) => sql`drop schema if exists ${sql.literal(schema)} cascade`);
		await runtime.dispose();
	});
	beforeEach(() => {
		recorded.length = 0;
		sent.length = 0;
		logs.length = 0;
		Object.assign(fakes, { mailFails: false, recordDies: false });
	});

	it("names the owner of a revoked session, and nobody for a token that is missing or unknown", async () => {
		await adminCall("/admin/revoke-user-session", { sessionToken: "tok-1" });
		await adminCall("/admin/revoke-user-session", { sessionToken: "" });
		await adminCall("/admin/revoke-user-session", { sessionToken: "unknown" });
		expect(recorded.map(({ action, target }) => [action, target])).toEqual([
			["revoke-user-session", "u1"],
			["revoke-user-session", null],
			["revoke-user-session", null],
		]);
		expect(JSON.stringify(recorded)).not.toContain("tok-1");
	});

	it("records a call whose person was not found, with the id it returned, and says so loudly", async () => {
		await adminCall("/admin/set-role", { userId: "ghost" }, undefined, { user: { id: "ghost" } });
		await adminCall("/admin/ban-user", { userId: "ghost-2" }, undefined, { id: "ghost-2" });
		await adminCall("/admin/unban-user", { userId: "ghost-3" }, undefined, "no id");
		expect(recorded.map(({ action, target, after }) => [action, target, after])).toEqual([
			["set-role", "ghost", { targetNotFound: true }],
			["ban-user", "ghost-2", { targetNotFound: true }],
			["unban-user", null, { targetNotFound: true }],
		]);
		expect(logs.filter((line) => line.includes("its person was not found"))).toHaveLength(3);
	});

	it("records only what changed, nothing when nothing did, and leaves out failed and read-only calls", async () => {
		await adminCall("/admin/ban-user", { userId: "u1" });
		expect(recorded[0]).toEqual({ actor: { id: "admin-1", email: "admin@example.com" }, action: "ban-user", target: "u1" });
		await adminCall("/admin/ban-user", { userId: "u1" }, () => database((sql) => sql`update users set banned = true, "banReason" = 'spam' where id = 'u1'`));
		expect(recorded[1]).toMatchObject({ before: { banned: false, banReason: null }, after: { banned: true, banReason: "spam" } });
		await adminCall("/admin/unban-user", { userId: "u1" }, undefined, new APIError("BAD_REQUEST"));
		await adminCall("/admin/list-users", null);
		expect(recorded).toHaveLength(2);
	});

	it("sends the old address a notice of an email change, and a failed send fails nothing", async () => {
		await adminCall("/admin/update-user", { userId: "u1" }, () => database((sql) => sql`update users set email = 'new@example.com' where id = 'u1'`));
		expect(sent.map(({ to }) => to)).toEqual(["old@example.com"]);
		expect(sent[0]!.text).toContain("An admin, admin@example.com, changed the email");
		fakes.mailFails = true;
		await adminCall("/admin/update-user", { userId: "u1" }, () => database((sql) => sql`update users set email = 'newer@example.com' where id = 'u1'`));
		expect(recorded).toHaveLength(2);
		expect(logs.some((line) => line.includes("the notice of an email change could not be sent"))).toBe(true);
	});

	it("logs a record that failed, and fails nothing", async () => {
		fakes.recordDies = true;
		await adminCall("/admin/set-role", { userId: "u1" });
		expect(logs.some((line) => line.includes("could not record /admin/set-role:") && line.includes("record broke"))).toBe(true);
		fakes.recordDies = false;
		const context: HookContext["context"] = {};
		await hooks((service) => service.before({ path: "/admin/remove-user", body: { userId: "u1" }, context }));
		await database((sql) => sql`drop table users`);
		Object.assign(context, { session: { user: admin } });
		await hooks((service) => service.after({ path: "/admin/remove-user", body: { userId: "u1" }, context }));
		expect(logs.some((line) => line.includes("could not record /admin/remove-user:"))).toBe(true);
		expect(recorded).toEqual([]);
	});
});
