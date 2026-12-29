import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { z } from "zod";
import { MAX_EMAIL_ATTACHMENTS, MAX_EMAIL_BODY, MAX_EMAIL_SUBJECT, SEND_EMAIL } from "../../shared/email-tool.ts";
import * as PonderConfig from "../config.ts";
import * as Files from "../files.ts";
import * as Accounts from "../people/Accounts.ts";
import type { PrerequisiteStatus, ServerTool } from "../tools/ToolRegistry.ts";
import * as EmailSettings from "./EmailSettings.ts";
import * as Mailer from "./Mailer.ts";
import { sendEmailFromChat, type SendEmailResult } from "./tool-steps.ts";

export { SEND_EMAIL };

/**
 * The chat `send_email` tool: emails the signed-in person's own address with a message
 * and optional chat file attachments (user uploads or files written by `run_python`).
 *
 * Security boundaries:
 * - No `to` argument: the server resolves the owner's email from `users`, so prompt
 *   injection cannot exfiltrate data to a third-party address.
 * - Always requires explicit approval.
 * - Runs in a durable step that never runs again (mode "step-once").
 * - Omitted in unattended Schedule runs and whenever no email sender is configured or an
 *   admin turned it off. The registry checks both again right before it sends, and holds
 *   each person to the hourly limit (limits/RateLimits.ts). The limit counts attempts: a
 *   send that fails counts too, but a call whose input is not valid does not.
 */

export const EMAIL_GUIDANCE = `You can send an email to the person's own sign-in email address with ${SEND_EMAIL} when they ask you to email them a summary, note, or file from this chat. It always sends only to their own address and asks for their approval on a card before sending. To attach a file they uploaded or a file that run_python created, pass its file_id in fileIds (up to ${MAX_EMAIL_ATTACHMENTS} files, 15 MB total). Never invent file IDs, and do not try to attach workspace Sources.`;

export const sendEmailInput = z.object({
	subject: z.string().trim().min(1).max(MAX_EMAIL_SUBJECT).describe("Clear email subject line."),
	body: z.string().trim().min(1).max(MAX_EMAIL_BODY).describe("The email body in plain text or light Markdown."),
	fileIds: z
		.array(z.string().trim().min(1).max(200))
		.max(MAX_EMAIL_ATTACHMENTS)
		.optional()
		.describe("Optional file IDs (from attached files or run_python outputs) to attach to the email. Up to 5 files, 15 MB total."),
});
export type SendEmailInput = z.infer<typeof sendEmailInput>;

/** Only the person's own address, for now. */
const sendEmailConfig = z.object({ recipientScope: z.enum(["self"]).default("self") });
export type SendEmailConfig = z.infer<typeof sendEmailConfig>;

export const makeSendEmailTool = Effect.gen(function* () {
	const emailSettings = yield* EmailSettings.EmailSettings;
	const config = yield* PonderConfig.PonderConfig;
	const hasCloudflare = Option.isSome(config.email);
	// Only these services: the whole context would also hold the span that was open here.
	const services = Context.pick(
		Accounts.Accounts,
		Files.Files,
		Mailer.Mailer,
		PonderConfig.PonderConfig,
	)(yield* Effect.context<Accounts.Accounts | Files.Files | Mailer.Mailer | PonderConfig.PonderConfig>());

	return {
		name: SEND_EMAIL,
		order: 40,
		admin: {
			label: "Send email",
			summary: "Emails people a message and files from their chat, only to their own address and once they approve it.",
			category: "communication",
			defaultEnabled: true,
			configSchema: sendEmailConfig,
			defaultConfig: { recipientScope: "self" },
			settingsLink: { tab: "email", label: "Email settings" },
		},
		description:
			"Send an email to the signed-in person's own email address, optionally attaching files they uploaded in this chat or files created by run_python. Always asks the person to approve on a card before sending.",
		inputSchema: sendEmailInput,
		guidance: () => EMAIL_GUIDANCE,
		// A Schedule's run has nobody there to approve it.
		enabledForTurn: ({ unattended }) => !unattended,
		prerequisite: emailSettings.smtp.pipe(
			Effect.map((smtp): PrerequisiteStatus =>
				Option.isSome(smtp) || hasCloudflare ? { met: true } : { met: false, reason: "No outgoing email sender is configured on this server." },
			),
			Effect.orDie,
		),
		mode: "step-once",
		approval: "always",
		rateLimit: "sendEmail",
		execute: ({ owner, threadId, input }) => sendEmailFromChat(owner, threadId, input).pipe(Effect.provideContext(services)),
	} satisfies ServerTool<SendEmailInput, SendEmailResult, SendEmailConfig>;
});
