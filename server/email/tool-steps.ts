import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { MAX_EMAIL_ATTACHMENTS, MAX_EMAIL_ATTACHMENT_BYTES, normalizeFileId } from "../../shared/email-tool.ts";
import * as PonderConfig from "../config.ts";
import * as Files from "../files.ts";
import { originOf } from "../hosts.ts";
import * as Accounts from "../people/Accounts.ts";
import { threadUrl } from "../schedules/notify.ts";
import { ToolExecutionFailed } from "../tools/ToolRegistry.ts";
import * as Tracing from "../tracing/Tracing.ts";
import * as Mailer from "./Mailer.ts";
import { sanitizeAttachmentFilename } from "./smtp.ts";
import type { SendEmailInput } from "./tool.ts";

/**
 * What `send_email` does in its own durable step, once the registry let it run
 * (tools/ToolRegistry.ts): resolves the signed-in owner's active email, loads owner-scoped
 * chat files within the 15 MiB total cap, and sends through Mailer.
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

/** Sends a chat email to `owner`'s own email address after approval. Fails with a message the model reads; the database's failure is a defect. */
export const sendEmailFromChat = Effect.fn("Email.sendFromChat")(
	function* (owner: string, threadId: string, input: SendEmailInput) {
		const recipient = yield* Accounts.Accounts.use((accounts) => accounts.activeEmailOf(owner));
		if (Option.isNone(recipient)) {
			return yield* new ToolExecutionFailed({ message: "Your account does not have an active email address." });
		}

		const uniqueIds = [...new Set((input.fileIds ?? []).map(normalizeFileId).filter(Boolean))];
		if (uniqueIds.length > MAX_EMAIL_ATTACHMENTS) {
			return yield* new ToolExecutionFailed({ message: `You can attach at most ${MAX_EMAIL_ATTACHMENTS} files per email.` });
		}

		const files = yield* Files.Files;
		const loaded = yield* Effect.forEach(uniqueIds, (id) => Effect.map(files.load(id, owner), (file) => ({ id, file })), { concurrency: MAX_EMAIL_ATTACHMENTS });

		const attachments: Mailer.EmailAttachment[] = [];
		const summaries: SendEmailAttachmentSummary[] = [];
		let totalBytes = 0;

		for (const { id, file } of loaded) {
			if (Option.isNone(file)) {
				return yield* new ToolExecutionFailed({ message: `File "${id}" was not found in your files. Only files attached in chat or created by Python can be emailed.` });
			}
			const size = file.value.data.length;
			totalBytes += size;
			if (totalBytes > MAX_EMAIL_ATTACHMENT_BYTES) {
				return yield* new ToolExecutionFailed({ message: "Attachments exceed the 15 MB total limit." });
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

		return { sent: true, to, subject: input.subject, attachments: summaries } satisfies SendEmailResult;
	},
	Effect.catchTags({
		EmailNotSent: (error) => Effect.andThen(Effect.logWarning("send_email:", error.message), new ToolExecutionFailed({ message: error.message })),
		SqlError: Effect.die,
		ObjectStoreError: Effect.die,
	}),
);
