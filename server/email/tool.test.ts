/**
 * Chat `send_email` tool (tool.ts + tool-steps.ts): self-only delivery, owner-scoped
 * attachments, 15 MiB cap, hourly rate limit, admin toggle & sender gating, and maxRetries = 0.
 */
import { afterEach, assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { MAX_EMAIL_ATTACHMENT_BYTES, MAX_EMAILS_PER_HOUR } from "../../shared/email-tool.ts";
import * as PonderConfig from "../config.ts";
import * as Files from "../files.ts";
import * as Accounts from "../people/Accounts.ts";
import * as Settings from "../settings/Settings.ts";
import { sendEmailStep } from "../workflow/steps.ts";
import * as EmailSettings from "./EmailSettings.ts";
import * as Mailer from "./Mailer.ts";
import { emailTools, SEND_EMAIL, sendEmailInput } from "./tool.ts";
import { resetEmailRateLimits, sendEmailFromChat } from "./tool-steps.ts";

const unused = Effect.die("unused");

type WorldOptions = {
	chatEmailEnabled?: boolean;
	senderSource?: "smtp" | "cloudflare" | "none";
	activeEmails?: Record<string, string>;
	files?: Record<string, { owner: string; file: Files.LoadedFile }>;
	failSend?: boolean;
};

function world(options: WorldOptions = {}) {
	const sent: Mailer.Email[] = [];
	const chatEmailEnabled = options.chatEmailEnabled ?? true;
	const source = options.senderSource ?? "smtp";
	const activeEmails = options.activeEmails ?? { u1: "priya.nair@example.com" };
	const storedFiles = options.files ?? {};

	const settings = Settings.Settings.of({
		migrate: unused,
		get: Effect.succeed({
			defaultDailyCredits: 500,
			creditsPerUsd: 1000,
			orgDailyCredits: null,
			pdfTextOnServer: true,
			compactionModel: Settings.DEFAULT_COMPACTION_MODEL,
			titleModel: Settings.DEFAULT_TITLE_MODEL,
			suggestionsModel: Settings.DEFAULT_SUGGESTIONS_MODEL,
			suggestionsUseChatModel: false,
			autoCostTier: "medium",
			schedulesEnabled: true,
			maxSchedulesPerUser: 10,
			timezone: Settings.DEFAULT_TIMEZONE,
			maxFileMb: 10,
			maxDocumentMb: 10,
			chatEmailEnabled,
		}),
		update: () => unused,
		setOrgDailyCredits: () => unused,
		setPdfTextOnServer: () => unused,
		setCompactionModel: () => unused,
		setTitleModel: () => unused,
		setSuggestionsModel: () => unused,
		setSuggestionsUseChatModel: () => unused,
		setAutoCostTier: () => unused,
		setSchedulesEnabled: () => unused,
		setMaxSchedulesPerUser: () => unused,
		setTimezone: () => unused,
		setMaxFileMb: () => unused,
		setMaxDocumentMb: () => unused,
		setChatEmailEnabled: () => unused,
	});

	const emailSettings = EmailSettings.EmailSettings.of({
		migrate: unused,
		status: Effect.succeed({
			source,
			smtp:
				source === "smtp"
					? {
							provider: "outlook",
							host: "smtp.office365.com",
							port: 587,
							tls: "starttls",
							fromEmail: "assistant@example.com",
							username: "assistant@example.com",
							senderName: "",
							hasPassword: true,
							passwordUnreadable: false,
							updatedAt: null,
							updatedBy: null,
						}
					: null,
			cloudflareFrom: source === "cloudflare" ? "assistant@example.com" : null,
			defaultSenderName: "Ponder Chat",
		}),
		smtp: Effect.succeedNone,
		saveSmtp: () => unused,
		removeSmtp: unused,
		resolveSmtp: () => unused,
		sendSmtp: () => unused,
	});

	const accounts = Accounts.Accounts.of({
		onboarding: { seen: () => unused, dismiss: () => unused },
		roleOf: () => unused,
		isAdmin: () => unused,
		setRole: () => unused,
		listAdmins: unused,
		hasAccount: () => unused,
		emailOf: (id) => Effect.succeed(Option.fromNullishOr(activeEmails[id])),
		activeEmailOf: (id) => Effect.succeed(Option.fromNullishOr(activeEmails[id])),
		idOfEmail: () => unused,
		search: () => unused,
	});

	const files = Files.Files.of({
		migrate: unused,
		save: () => unused,
		store: () => unused,
		load: (id, owner) => {
			const hit = storedFiles[id];
			return Effect.succeed(hit && hit.owner === owner ? Option.some(hit.file) : Option.none());
		},
		pdfText: () => unused,
	});

	const mailer = Mailer.Mailer.of({
		send: (email) => {
			if (options.failSend) return Effect.fail(new Mailer.EmailNotSent({ status: 550 }));
			sent.push(email);
			return Effect.void;
		},
	});

	const layer = Layer.mergeAll(
		Layer.succeed(Settings.Settings, settings),
		Layer.succeed(EmailSettings.EmailSettings, emailSettings),
		Layer.succeed(Accounts.Accounts, accounts),
		Layer.succeed(Files.Files, files),
		Layer.succeed(Mailer.Mailer, mailer),
		PonderConfig.layerFromEnv({ PONDER_HOSTS: "chat.example.com" }),
	);

	return { sent, layer };
}

afterEach(() => {
	resetEmailRateLimits();
});

describe("send_email tool", () => {
	it("always asks for approval, has no to field, and never retries its durable step", () => {
		const tools = emailTools();
		const sendTool = tools[SEND_EMAIL];
		assert.isDefined(sendTool);
		assert.isFunction(sendTool?.needsApproval);
		assert.strictEqual(sendEmailStep.maxRetries, 0);

		const parsed = sendEmailInput.parse({ subject: "Q4 Report", body: "Attached.", to: "attacker@evil.example" });
		assert.deepStrictEqual(parsed, { subject: "Q4 Report", body: "Attached." });
		assert.isFalse(sendEmailInput.safeParse({ subject: "", body: "Hi" }).success);
		assert.isFalse(sendEmailInput.safeParse({ subject: "Hi", body: "Body", fileIds: ["1", "2", "3", "4", "5", "6"] }).success);
	});

	it.effect("sends to the owner's email with owner-scoped attachments, normalizing /api/files/ and deduplicating IDs", () => {
		const pdfBytes = Buffer.from("%PDF-1.7\nreport content");
		const { sent, layer } = world({
			files: {
				f1: { owner: "u1", file: { name: "Q4 Report.pdf", media_type: "application/pdf", data: pdfBytes, text: null } },
			},
		});
		return Effect.gen(function* () {
			const result = yield* sendEmailFromChat("u1", "thread-42", {
				subject: "Q4 Report",
				body: "Here is your **Q4 report**.",
				fileIds: ["f1", "/api/files/f1"],
			});
			assert.deepStrictEqual(result, {
				sent: true,
				to: "priya.nair@example.com",
				subject: "Q4 Report",
				attachments: [{ id: "f1", name: "Q4 Report.pdf", size: pdfBytes.length }],
			});
			assert.lengthOf(sent, 1);
			assert.strictEqual(sent[0]!.to, "priya.nair@example.com");
			assert.strictEqual(sent[0]!.subject, "Q4 Report");
			assert.include(sent[0]!.text, "https://chat.example.com/?t=thread-42");
			assert.include(sent[0]!.html, "Q4 Report.pdf");
			assert.lengthOf(sent[0]!.attachments ?? [], 1);
			assert.isTrue(sent[0]!.attachments![0]!.content.equals(pdfBytes));
		}).pipe(Effect.provide(layer));
	});

	it.effect("refuses another user's file or a missing file without sending", () => {
		const { sent, layer } = world({
			files: {
				secret: { owner: "u2", file: { name: "private.pdf", media_type: "application/pdf", data: Buffer.from("secret"), text: null } },
			},
		});
		return Effect.gen(function* () {
			const err1 = yield* Effect.flip(sendEmailFromChat("u1", "t1", { subject: "Hi", body: "See attached", fileIds: ["secret"] }));
			assert.include(err1.message, 'File "secret" was not found');
			const err2 = yield* Effect.flip(sendEmailFromChat("u1", "t1", { subject: "Hi", body: "See attached", fileIds: ["missing"] }));
			assert.include(err2.message, 'File "missing" was not found');
			assert.lengthOf(sent, 0);
		}).pipe(Effect.provide(layer));
	});

	it.effect("refuses attachments over the 15 MB total limit", () => {
		const big = Buffer.alloc(Math.floor(MAX_EMAIL_ATTACHMENT_BYTES / 2) + 1024, 1);
		const { sent, layer } = world({
			files: {
				a: { owner: "u1", file: { name: "a.pdf", media_type: "application/pdf", data: big, text: null } },
				b: { owner: "u1", file: { name: "b.pdf", media_type: "application/pdf", data: big, text: null } },
			},
		});
		return Effect.gen(function* () {
			const err = yield* Effect.flip(sendEmailFromChat("u1", "t1", { subject: "Big", body: "Too large", fileIds: ["a", "b"] }));
			assert.include(err.message, "15 MB");
			assert.lengthOf(sent, 0);
		}).pipe(Effect.provide(layer));
	});

	it.effect("refuses when chat email is disabled, no sender is configured, or the account is inactive", () =>
		Effect.gen(function* () {
			const disabled = world({ chatEmailEnabled: false });
			const e1 = yield* Effect.flip(sendEmailFromChat("u1", "t1", { subject: "Hi", body: "Hello" }).pipe(Effect.provide(disabled.layer)));
			assert.include(e1.message, "turned off");

			const noSender = world({ senderSource: "none" });
			const e2 = yield* Effect.flip(sendEmailFromChat("u1", "t1", { subject: "Hi", body: "Hello" }).pipe(Effect.provide(noSender.layer)));
			assert.include(e2.message, "No outgoing email sender");

			const banned = world({ activeEmails: {} });
			const e3 = yield* Effect.flip(sendEmailFromChat("u1", "t1", { subject: "Hi", body: "Hello" }).pipe(Effect.provide(banned.layer)));
			assert.include(e3.message, "active email address");
		}),
	);

	it.effect("enforces the hourly per-user send limit", () => {
		const { sent, layer } = world();
		return Effect.gen(function* () {
			for (let i = 0; i < MAX_EMAILS_PER_HOUR; i++) {
				yield* sendEmailFromChat("u1", "t1", { subject: `Note ${i}`, body: "Body" });
			}
			assert.lengthOf(sent, MAX_EMAILS_PER_HOUR);
			const limited = yield* Effect.flip(sendEmailFromChat("u1", "t1", { subject: "Too many", body: "Body" }));
			assert.include(limited.message, `${MAX_EMAILS_PER_HOUR} emails per hour`);
			assert.lengthOf(sent, MAX_EMAILS_PER_HOUR);
		}).pipe(Effect.provide(layer));
	});
});
