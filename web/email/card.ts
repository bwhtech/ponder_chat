import { SEND_EMAIL } from "../../shared/email-tool";
import { me } from "../account";
import type { ApprovalCardSpec, ApprovalRenderContext, WebTool } from "../tools/registry";
import { EMAIL_ICON, fileIdsOf, sendEmailTitle, textOf, unsentReason } from "./approval";

/**
 * How send_email (server/email/tool.ts) shows in a reply. Its card names the address, the
 * subject and the attached files, never behind the button that shows the message.
 */
const ownAddress = () => me.value?.user.email ?? "your email address";

/** "Attachments: Q4 report.pdf, Chart.png"; empty when there are none. */
function attachmentLine(names: string[]): string {
	if (!names.length) return "";
	return names.length === 1 ? `Attachment: ${names[0]}` : `Attachments: ${names.join(", ")}`;
}

const chosenFiles = (input: Record<string, unknown>, { chatFiles }: ApprovalRenderContext) => attachmentLine(fileIdsOf(input.fileIds).map((id) => chatFiles?.get(id)?.name ?? id));

const card: ApprovalCardSpec = {
	icon: EMAIL_ICON,
	question: (input) => {
		const subject = textOf(input.subject);
		return subject ? `Send email “${subject}”?` : "Send this email?";
	},
	settledTitle: sendEmailTitle,
	subtitle: () => `To ${ownAddress()}`,
	meta: (input, context) => [chosenFiles(input, context)].filter(Boolean),
	details: (input) => {
		const markdown = textOf(input.body);
		return markdown ? { showLabel: "Show message", hideLabel: "Hide message", markdown } : undefined;
	},
	settledDetail: (part, context) => {
		const output = part.state === "output-available" ? (part.output as { to?: unknown; attachments?: { id?: unknown; name?: unknown }[] } | undefined) : undefined;
		const sent = output?.attachments;
		const files =
			Array.isArray(sent) && sent.length
				? attachmentLine(sent.map((file) => textOf(file.name) ?? textOf(file.id) ?? "Attachment"))
				: chosenFiles((part.input ?? {}) as Record<string, unknown>, context);
		return [`To ${textOf(output?.to) ?? ownAddress()}`, files].filter(Boolean).join(" · ");
	},
	settledFailure: unsentReason,
	slots: { subtitle: "email-to", meta: "email-attachments", details: "email-body", settledDetail: "email-details" },
};

export const sendEmailTool: WebTool = {
	name: SEND_EMAIL,
	display: "standing",
	approvalCard: card,
	label: (part) => ({ title: sendEmailTitle(part), action: "write", icon: EMAIL_ICON }),
	toMarkdown: ({ input, output }) => {
		if (output?.sent !== true) return "";
		const attachments = (output.attachments as { name?: string }[] | undefined) ?? [];
		const names = attachments.map((file) => file.name).filter((name): name is string => Boolean(name));
		const line = `> Sent email “${String(input?.subject ?? "").trim()}”`;
		return names.length ? `${line} (${names.join(", ")})` : line;
	},
};
