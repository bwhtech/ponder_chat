/**
 * Mailer attachments and chatEmail template (Mailer.ts): Cloudflare attachment payload,
 * SMTP attachment pass-through, and white-label branding re-rendering.
 */
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Branding from "../branding/Branding.ts";
import * as PonderConfig from "../config.ts";
import * as EmailSettings from "./EmailSettings.ts";
import * as Mailer from "./Mailer.ts";

describe("Mailer attachments and chatEmail", () => {
	it.effect("sends Cloudflare email payloads with base64 attachments and sanitized filenames", () => {
		const payloads: Record<string, unknown>[] = [];
		const fakeHttp = HttpClient.make((request) => {
			if (request.body._tag === "Uint8Array") {
				payloads.push(JSON.parse(Buffer.from(request.body.body).toString("utf8")) as Record<string, unknown>);
			}
			return Effect.succeed(HttpClientResponse.fromWeb(request, new Response("{}", { status: 200 })));
		});
		const branding = Branding.Branding.of({
			migrate: Effect.void,
			appName: Effect.succeed("Acme Assistant"),
			saveAppName: () => Effect.die("unused"),
			versions: Effect.succeed({ light: null, dark: null }),
			logo: () => Effect.succeedNone,
			save: () => Effect.die("unused"),
			remove: () => Effect.die("unused"),
		});
		const layer = Mailer.layer.pipe(
			Layer.provide(
				Layer.mergeAll(
					EmailSettings.none,
					Layer.succeed(Branding.Branding, branding),
					Layer.succeed(HttpClient.HttpClient, fakeHttp),
					PonderConfig.layerFromEnv({
						CLOUDFLARE_API_URL: "http://fake.test/client/v4",
						CLOUDFLARE_ACCOUNT_ID: "acc-1",
						CLOUDFLARE_EMAIL_TOKEN: "tok-1",
						PONDER_EMAIL_FROM: "Acme <no-reply@example.com>",
					}),
				),
			),
		);

		const pdf = Buffer.from("%PDF-1.4\nhello");
		return Effect.gen(function* () {
			const mailer = yield* Mailer.Mailer;
			yield* mailer.send(
				Mailer.chatEmail("priya.nair@example.com", {
					subject: "Sales summary",
					body: "### Highlights\n\n- Revenue up **12%**.",
					url: "https://chat.example.com/?t=t1",
					attachments: [{ filename: "../dir/Report.pdf", mediaType: "application/pdf", content: pdf }],
				}),
			);
			assert.lengthOf(payloads, 1);
			const body = payloads[0]!;
			assert.strictEqual(body.to, "priya.nair@example.com");
			assert.strictEqual(body.subject, "Sales summary");
			assert.include(String(body.html), "Acme Assistant");
			assert.notInclude(String(body.html), "Ponder Chat");
			assert.deepStrictEqual(body.attachments, [
				{
					content: pdf.toString("base64"),
					filename: "Report.pdf",
					type: "application/pdf",
					disposition: "attachment",
				},
			]);
		}).pipe(Effect.provide(layer));
	});

	it.effect("passes attachments through SMTP when an SMTP account is saved", () => {
		const sent: Mailer.Email[] = [];
		const smtpSettings = EmailSettings.EmailSettings.of({
			migrate: Effect.void,
			status: Effect.succeed({ source: "smtp", smtp: null, cloudflareFrom: null, defaultSenderName: "Ponder Chat" }),
			smtp: Effect.succeed(
				Option.some({
					provider: "custom",
					host: "smtp.example.com",
					port: 587,
					tls: "starttls",
					fromEmail: "mail@example.com",
					username: "mail@example.com",
					password: "pw",
					senderName: "",
				}),
			),
			saveSmtp: () => Effect.die("unused"),
			removeSmtp: Effect.die("unused"),
			resolveSmtp: () => Effect.die("unused"),
			sendSmtp: (_cfg, email) => Effect.sync(() => void sent.push(email)),
		});
		const branding = Branding.Branding.of({
			migrate: Effect.void,
			appName: Effect.succeed("Northwind AI"),
			saveAppName: () => Effect.die("unused"),
			versions: Effect.succeed({ light: null, dark: null }),
			logo: () => Effect.succeedNone,
			save: () => Effect.die("unused"),
			remove: () => Effect.die("unused"),
		});
		const layer = Mailer.layer.pipe(
			Layer.provide(
				Layer.mergeAll(
					Layer.succeed(EmailSettings.EmailSettings, smtpSettings),
					Layer.succeed(Branding.Branding, branding),
					Layer.succeed(
						HttpClient.HttpClient,
						HttpClient.make((req) => Effect.succeed(HttpClientResponse.fromWeb(req, new Response("{}")))),
					),
					PonderConfig.layerFromEnv({}),
				),
			),
		);
		const csv = Buffer.from("a,b\n1,2\n");
		return Effect.gen(function* () {
			const mailer = yield* Mailer.Mailer;
			yield* mailer.send(
				Mailer.chatEmail("priya.nair@example.com", {
					subject: "Export",
					body: "CSV attached.",
					url: "https://chat.example.com/?t=t9",
					attachments: [{ filename: "export.csv", mediaType: "text/csv", content: csv }],
				}),
			);
			assert.lengthOf(sent, 1);
			assert.include(sent[0]!.html, "Northwind AI");
			assert.lengthOf(sent[0]!.attachments ?? [], 1);
			assert.isTrue(sent[0]!.attachments![0]!.content.equals(csv));
		}).pipe(Effect.provide(layer));
	});
});
