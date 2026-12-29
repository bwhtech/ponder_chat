import type { UIMessage } from "ai";
import type { ToolLabel, ToolLabeler } from "frappe-ui-ai-elements";
import type { ComputedRef, InjectionKey } from "vue";
import { normalizeFileId, SEND_EMAIL } from "../../shared/email-tool";
import { isRecord } from "../json";

/**
 * The chat `send_email` tool in a reply (server/email/tool.ts): approval card
 * (`SendEmailPart.vue`) and step label. Also resolves chat file IDs (user uploads and
 * `run_python` outputs) from the thread's messages so the card shows real filenames
 * visibly before the person approves sending.
 */
type Part = Parameters<ToolLabeler>[1];

export const EMAIL_ICON = "lucide-mail";

export type ChatFileInfo = { name: string; size?: number };
export type ChatFileMap = ReadonlyMap<string, ChatFileInfo>;

export const CHAT_FILES_KEY: InjectionKey<ComputedRef<ChatFileMap>> = Symbol("ponder-chat-files");

const FILE_URL_PREFIX = "/api/files/";

export const textOf = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);

/** Normalized, deduplicated file IDs from the tool's input. */
export function fileIdsOf(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const seen = new Set<string>();
	const ids: string[] = [];
	for (const item of value) {
		if (typeof item !== "string") continue;
		const id = normalizeFileId(item);
		if (id && !seen.has(id)) {
			seen.add(id);
			ids.push(id);
		}
	}
	return ids;
}

/** Maps file IDs present in the thread's messages (uploads + Python outputs) to their display filenames. */
export function extractChatFiles(messages: readonly UIMessage[]): Map<string, ChatFileInfo> {
	const files = new Map<string, ChatFileInfo>();
	for (const message of messages) {
		for (const part of message.parts) {
			if (part.type === "file" && typeof part.url === "string" && part.url.startsWith(FILE_URL_PREFIX)) {
				const id = part.url.slice(FILE_URL_PREFIX.length);
				if (id) files.set(id, { name: part.filename?.trim() || "Attached file" });
				continue;
			}
			if (part.type === "tool-run_python" && "state" in part && part.state === "output-available" && "output" in part) {
				const output = part.output as { files?: unknown } | undefined;
				if (!Array.isArray(output?.files)) continue;
				for (const item of output.files) {
					if (!isRecord(item)) continue;
					const id =
						typeof item.file_id === "string" && item.file_id.trim()
							? item.file_id.trim()
							: typeof item.url === "string" && item.url.startsWith(FILE_URL_PREFIX)
								? item.url.slice(FILE_URL_PREFIX.length)
								: "";
					if (!id) continue;
					const rawName = typeof item.name === "string" ? item.name.split("/").pop()?.trim() : "";
					files.set(id, {
						name: rawName || "Generated file",
						...(typeof item.size === "number" && { size: item.size }),
					});
				}
			}
		}
	}
	return files;
}

/** A finished call that did not send returns a text with the reason: the tool was turned off meanwhile, or the server restarted. */
export function unsentReason(part: Part): string | undefined {
	return part?.state === "output-available" && (part.output as { sent?: unknown } | undefined)?.sent !== true
		? (textOf(part.output) ?? "The email was not confirmed as sent.")
		: undefined;
}

/** The step line of send_email, by where the call stands: "Sent email “Q4 report”". */
export function sendEmailTitle(part: Part): string {
	const subject = textOf((part?.input as { subject?: unknown } | undefined)?.subject);
	const named = subject ? `email “${subject}”` : "an email";
	if (unsentReason(part)) return subject ? `Email “${subject}” may not have been sent` : "The email may not have been sent";
	if (part?.state === "output-available") return `Sent ${named}`;
	if (part?.state === "output-denied" || (part?.state === "approval-responded" && part.approval.approved === false)) return `Did not send ${named}`;
	if (part?.state === "output-error") return `Could not send ${named}`;
	return `Sending ${named}`;
}

/** The label of send_email's step; undefined for any other tool. */
export function emailLabel(name: string, part: Part): ToolLabel | undefined {
	if (name === SEND_EMAIL) return { title: sendEmailTitle(part), action: "write", icon: EMAIL_ICON };
	return undefined;
}
