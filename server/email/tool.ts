import { tool, type ToolSet } from "ai";
import { z } from "zod";
import { MAX_EMAIL_ATTACHMENTS, MAX_EMAIL_BODY, MAX_EMAIL_SUBJECT, SEND_EMAIL } from "../../shared/email-tool.ts";
import type { StepRequest } from "../workflow/tool-outcomes.ts";

export { SEND_EMAIL };

/**
 * The chat `send_email` tool: emails the signed-in person's own address with a message
 * and optional chat file attachments (user uploads or files written by `run_python`).
 *
 * Security boundaries:
 * - No `to` argument: the server resolves the owner's email from `users`, so prompt
 *   injection cannot exfiltrate data to a third-party address.
 * - Always requires explicit approval (`needsApproval: () => true`).
 * - Runs in its own non-retried durable step (`sendEmailStep.maxRetries = 0`).
 * - Omitted in unattended Schedule runs and whenever no email sender is configured or an
 *   admin turned chat email off.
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

const inItsStep = (stepRequest: StepRequest["stepRequest"]): StepRequest => ({ stepRequest });

export function emailTools(): ToolSet {
	return {
		[SEND_EMAIL]: tool({
			description:
				"Send an email to the signed-in person's own email address, optionally attaching files they uploaded in this chat or files created by run_python. Always asks the person to approve on a card before sending.",
			inputSchema: sendEmailInput,
			needsApproval: () => true,
			execute: async (input) => inItsStep({ tool: "send_email", input }),
		}),
	};
}
