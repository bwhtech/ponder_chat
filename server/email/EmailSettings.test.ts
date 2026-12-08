/**
 * SMTP email settings (EmailSettings.ts) against a real Postgres (TEST_DATABASE_URL)
 * and a local fake SMTP server: Outlook/Gmail/Custom presets, sealing the password,
 * reusing the saved password when editing sender name, and branded OTP delivery via Mailer.
 */
import * as net from "node:net";
import * as PgClient from "@effect/sql-pg/PgClient";
import { afterAll, assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Branding from "../branding/Branding.ts";
import * as PonderConfig from "../config.ts";
import * as Database from "../runtime/Database.ts";
import * as Secrets from "../secrets/Secrets.ts";
import * as EmailSettings from "./EmailSettings.ts";
import * as Mailer from "./Mailer.ts";
import type { SmtpEndpoint } from "./smtp.ts";

const run = Math.random().toString(36).slice(2, 10);
const schema = `test_email_settings_${run}`;
const base = process.env.TEST_DATABASE_URL;
const url = base && `${base}${base.includes("?") ? "&" : "?"}options=${encodeURIComponent(`-csearch_path=${schema}`)}`;

type FakeSmtp = {
	server: SmtpEndpoint;
	validPass: string;
	sent: { from: string; to: string; data: string }[];
	close: () => Promise<void>;
};

async function startFakeSmtp(): Promise<FakeSmtp> {
	const state = { validPass: "secret-pass", sent: [] as { from: string; to: string; data: string }[] };
	const sockets = new Set<net.Socket>();
	const tcp = net.createServer((socket) => {
		sockets.add(socket);
		socket.once("close", () => sockets.delete(socket));
		let buffer = "";
		let readingData = false;
		let dataLines: string[] = [];
		let from = "";
		let to = "";
		socket.write("220 smtp.test ESMTP ready\r\n");
		socket.on("data", (chunk) => {
			buffer += chunk.toString("utf8");
			let newline = buffer.indexOf("\r\n");
			while (newline !== -1) {
				const line = buffer.slice(0, newline);
				buffer = buffer.slice(newline + 2);
				newline = buffer.indexOf("\r\n");
				if (readingData) {
					if (line === ".") {
						readingData = false;
						state.sent.push({ from, to, data: dataLines.join("\r\n") });
						socket.write("250 2.0.0 OK\r\n");
					} else {
						dataLines.push(line.startsWith("..") ? line.slice(1) : line);
					}
					continue;
				}
				if (line.startsWith("EHLO ")) socket.write("250-smtp.test\r\n250 AUTH PLAIN\r\n");
				else if (line.startsWith("AUTH PLAIN ")) {
					const decoded = Buffer.from(line.slice("AUTH PLAIN ".length), "base64").toString("utf8");
					const [, , pass = ""] = decoded.split("\0");
					socket.write(pass === state.validPass ? "235 2.7.0 Accepted\r\n" : "535 5.7.8 Bad credentials\r\n");
				} else if (line.startsWith("MAIL FROM:")) {
					from = line.slice("MAIL FROM:".length);
					socket.write("250 OK\r\n");
				} else if (line.startsWith("RCPT TO:")) {
					to = line.slice("RCPT TO:".length);
					socket.write("250 OK\r\n");
				} else if (line === "DATA") {
					readingData = true;
					dataLines = [];
					socket.write("354 Go ahead\r\n");
				} else if (line === "QUIT") {
					socket.write("221 Bye\r\n");
					socket.end();
				} else {
					socket.write("500 Unknown\r\n");
				}
			}
		});
	});
	await new Promise<void>((resolve) => tcp.listen(0, "127.0.0.1", () => resolve()));
	const address = tcp.address();
	if (!address || typeof address === "string") throw new Error("Expected TCP address");
	return {
		server: { host: "127.0.0.1", port: address.port, tls: "none", timeoutMs: 2_000 },
		get validPass() {
			return state.validPass;
		},
		set validPass(value: string) {
			state.validPass = value;
		},
		sent: state.sent,
		close: async () => {
			for (const socket of sockets) socket.destroy();
			await new Promise<void>((resolve) => tcp.close(() => resolve()));
		},
	};
}

const fakeSmtp = base ? await startFakeSmtp() : undefined;
afterAll(() => fakeSmtp?.close());

const fakeHttp = HttpClient.make((request) => Effect.succeed(HttpClientResponse.fromWeb(request, new Response("{}", { status: 200 }))));

const layer = Mailer.layer.pipe(
	Layer.provideMerge(EmailSettings.layerWith(fakeSmtp?.server ?? { host: "127.0.0.1", port: 1, tls: "none" })),
	Layer.provideMerge(Layer.mergeAll(Secrets.layer, Branding.layer)),
	Layer.provideMerge(Layer.mergeAll(Database.layer, Layer.succeed(HttpClient.HttpClient, fakeHttp))),
	Layer.provide(
		PonderConfig.layerFromEnv({
			...(url ? { DATABASE_URL: url } : {}),
			BETTER_AUTH_SECRET: "test-secret-for-email-settings-0123456789",
		}),
	),
);

describe.skipIf(!base)("EmailSettings", () => {
	it.layer(layer, { excludeTestServices: true })((it) => {
		it.effect("sets up an isolated schema and migrates cleanly", () =>
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				yield* sql`create schema ${sql(schema)}`;
				yield* sql`create table users (id text primary key, name text, email text not null)`;
				yield* sql`insert into users (id, name, email) values ('admin-1', 'Ada Lovelace', 'ada@example.org')`;
				yield* Secrets.Secrets.use((secrets) => secrets.migrate);
				yield* Branding.Branding.use((branding) => branding.migrate);
				yield* EmailSettings.EmailSettings.use((settings) => settings.migrate);
				yield* EmailSettings.EmailSettings.use((settings) => settings.migrate);
			}),
		);

		it.effect("saves verified Outlook SMTP settings sealed in Postgres, brands OTPs, and removes them", () =>
			Effect.gen(function* () {
				const settings = yield* EmailSettings.EmailSettings;
				const branding = yield* Branding.Branding;
				const mailer = yield* Mailer.Mailer;
				const sql = yield* PgClient.PgClient;

				assert.deepStrictEqual(yield* settings.status, { source: "none", smtp: null, cloudflareFrom: null, defaultSenderName: "Ponder Chat" });

				// Setting the Branding app name updates defaultSenderName and email template copy.
				assert.strictEqual(yield* branding.saveAppName("Company AI", "admin-1"), "Company AI");
				assert.strictEqual((yield* settings.status).defaultSenderName, "Company AI");

				// Refuses wrong password without saving.
				const badAuth = yield* Effect.flip(settings.saveSmtp({ provider: "outlook", fromEmail: "bot@company.org", password: "wrong" }, "admin-1"));
				assert.deepInclude(badAuth, { _tag: "InvalidEmailSettings", problem: "auth-failed", provider: "outlook" });
				assert.isTrue(Option.isNone(yield* settings.smtp));

				// Saves valid Outlook credentials with a custom sender name.
				const saved = yield* settings.saveSmtp(
					{ provider: "outlook", fromEmail: "Bot@Company.org", password: "secret-pass", senderName: "Acme AI" },
					"admin-1",
				);
				assert.strictEqual(saved.source, "smtp");
				assert.strictEqual(saved.smtp?.provider, "outlook");
				assert.strictEqual(saved.smtp?.host, "smtp.office365.com");
				assert.strictEqual(saved.smtp?.fromEmail, "bot@company.org");
				assert.strictEqual(saved.smtp?.senderName, "Acme AI");
				assert.strictEqual(saved.smtp?.updatedBy, "Ada Lovelace");

				const [row] = yield* sql<{ password: string }>`select password from email_settings where id = 1`;
				assert.isDefined(row);
				assert.notInclude(row!.password, "secret-pass");

				// Updating only senderName reuses the saved password.
				const renamed = yield* settings.saveSmtp({ provider: "outlook", fromEmail: "bot@company.org", senderName: "Foundation AI" }, "admin-1");
				assert.strictEqual(renamed.smtp?.senderName, "Foundation AI");

				// Mailer uses the SMTP sender name in From and the Branding app name in OTP subject/body.
				yield* mailer.send(Mailer.signInEmail("ada@example.org", "123456"));
				assert.strictEqual(fakeSmtp!.sent.length, 1);
				assert.include(fakeSmtp!.sent[0]!.data, "From: Foundation AI <bot@company.org>");
				assert.include(fakeSmtp!.sent[0]!.data, "Subject: 123456 is your OTP for Company AI.");

				// Blank SMTP sender name falls back to the Branding app name in From too.
				yield* settings.saveSmtp({ provider: "outlook", fromEmail: "bot@company.org", senderName: "" }, "admin-1");
				yield* mailer.send(Mailer.signInEmail("ada@example.org", "654321"));
				assert.strictEqual(fakeSmtp!.sent.length, 2);
				assert.include(fakeSmtp!.sent[1]!.data, "From: Company AI <bot@company.org>");
				assert.include(fakeSmtp!.sent[1]!.data, "Subject: 654321 is your OTP for Company AI.");

				// Removing clears SMTP immediately.
				const removed = yield* settings.removeSmtp;
				assert.deepStrictEqual(removed.removed, Option.some({ provider: "outlook", fromEmail: "bot@company.org" }));
				assert.strictEqual(removed.status.source, "none");
				assert.isNull(removed.status.smtp);
			}),
		);

		it.effect("drops the test schema", () =>
			Effect.gen(function* () {
				const sql = yield* PgClient.PgClient;
				yield* sql`drop schema if exists ${sql(schema)} cascade`;
			}),
		);
	});
});
