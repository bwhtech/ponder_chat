import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { MAX_EMAIL_ATTACHMENTS, MAX_EMAIL_ATTACHMENT_BYTES, MAX_EMAILS_PER_HOUR, normalizeFileId } from "../../shared/email-tool.ts";
import * as PonderConfig from "../config.ts";
import * as Files from "../files.ts";
import { originOf } from "../hosts.ts";
import * as Accounts from "../people/Accounts.ts";
import { threadUrl } from "../schedules/notify.ts";
import * as Settings from "../settings/Settings.ts";
import * as Tracing from "../tracing/Tracing.ts";
import * as EmailSettings from "./EmailSettings.ts";
import * as Mailer from "./Mailer.ts";
import { sanitizeAttachmentFilename } from "./smtp.ts";
import type { SendEmailInput } from "./tool.ts";

/**
 * What `send_email` does in its own durable step (steps.ts, `maxRetries = 0`): checks that
 * chat email is enabled and a sender is configured, resolves the signed-in owner's active
 * email, loads owner-scoped chat files within the 15 MiB total cap, enforces the per-user
 * hourly send cap, and sends through Mailer.
 *
 * Traces record only counts and bytes — never recipient email, subject, body or filenames
 * (tracing/privacy.ts).
 */

export type SendEmailAttachmentSummary = { id: string; name: string; size: number };
export type SendEmailResult = {
	sent: true;
	to: string;
	subject: string;
	attachments: SendEmailAttachmentSummary[];
};

const HOUR_MS = 3_600_000;
const recentSends = new Map<string, number[]>();

/** Clears the in-memory send rate-limit window (tests only). */
export function resetEmailRateLimits() {
	recentSends.clear();
}

function pruneRecent(owner: string, now: number): number[] {
	const cutoff = now - HOUR_MS;
	const active = (recentSends.get(owner) ?? []).filter((at) => at > cutoff);
	if (active.length) recentSends.set(owner, active);
	else recentSends.delete(owner);
	return active;
}

function recordSend(owner: string, now: number) {
	const active = pruneRecent(owner, now);
	active.push(now);
	recentSends.set(owner, active);
}

/** Sends a chat email to `owner`'s own email address after approval. Throws plain messages the model reads on refusal. */
export const sendEmailFromChat = Effect.fn("Email.sendFromChat")(function* (owner: string, threadId: string, input: SendEmailInput) {
	const settings = yield* Settings.Settings.use((service) => service.get);
	if (!settings.chatEmailEnabled) {
		return yield* Effect.fail(new Error("Sending emails from chat is turned off by your organisation admin."));
	}

	const emailStatus = yield* EmailSettings.EmailSettings.use((service) => service.status);
	if (emailStatus.source === "none") {
		return yield* Effect.fail(new Error("No outgoing email sender is configured on this server."));
	}

	const recipient = yield* Accounts.Accounts.use((accounts) => accounts.activeEmailOf(owner));
	if (Option.isNone(recipient)) {
		return yield* Effect.fail(new Error("Your account does not have an active email address."));
	}

	const now = yield* Clock.currentTimeMillis;
	if (pruneRecent(owner, now).length >= MAX_EMAILS_PER_HOUR) {
		return yield* Effect.fail(new Error(`You can send at most ${MAX_EMAILS_PER_HOUR} emails per hour from chat. Try again later.`));
	}

	const uniqueIds = [...new Set((input.fileIds ?? []).map(normalizeFileId).filter(Boolean))];
	if (uniqueIds.length > MAX_EMAIL_ATTACHMENTS) {
		return yield* Effect.fail(new Error(`You can attach at most ${MAX_EMAIL_ATTACHMENTS} files per email.`));
	}

	const files = yield* Files.Files;
	const loaded = yield* Effect.forEach(uniqueIds, (id) => Effect.map(files.load(id, owner), (file) => ({ id, file })), { concurrency: MAX_EMAIL_ATTACHMENTS });

	const attachments: Mailer.EmailAttachment[] = [];
	const summaries: SendEmailAttachmentSummary[] = [];
	let totalBytes = 0;

	for (const { id, file } of loaded) {
		if (Option.isNone(file)) {
			return yield* Effect.fail(new Error(`File "${id}" was not found in your files. Only files attached in chat or created by Python can be emailed.`));
		}
		const size = file.value.data.length;
		totalBytes += size;
		if (totalBytes > MAX_EMAIL_ATTACHMENT_BYTES) {
			return yield* Effect.fail(new Error("Attachments exceed the 15 MB total limit."));
		}
		const filename = sanitizeAttachmentFilename(file.value.name);
		attachments.push({ filename, mediaType: file.value.media_type, content: file.value.data });
		summaries.push({ id, name: filename, size });
	}

	yield* Tracing.annotate({
		"ponder.email.attachments": attachments.length,
		"ponder.email.bytes": totalBytes,
	});

	const { hosts } = yield* PonderConfig.PonderConfig;
	const url = threadUrl(originOf(hosts[0] ?? "localhost"), threadId);
	const to = recipient.value;
	yield* Mailer.Mailer.use((mailer) => mailer.send(Mailer.chatEmail(to, { subject: input.subject, body: input.body, url, attachments })));
	recordSend(owner, yield* Clock.currentTimeMillis);

	return { sent: true, to, subject: input.subject, attachments: summaries } satisfies SendEmailResult;
});
