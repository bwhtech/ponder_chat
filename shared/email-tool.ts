/**
 * Shared constants and helpers for the chat `send_email` tool
 * (server/email/tool.ts, server/email/tool-steps.ts, web/email/SendEmailPart.vue).
 */
export const SEND_EMAIL = "send_email";

/** At most 5 chat files per email. */
export const MAX_EMAIL_ATTACHMENTS = 5;
/** 15 MiB raw (~20 MiB base64), safely under Cloudflare, Gmail and Microsoft 365 25 MiB limits. */
export const MAX_EMAIL_ATTACHMENT_BYTES = 15 * 1024 * 1024;
export const MAX_EMAIL_SUBJECT = 200;
export const MAX_EMAIL_BODY = 20_000;
/** At most 10 chat emails per person per rolling hour. */
export const MAX_EMAILS_PER_HOUR = 10;

const FILE_URL_PREFIX = "/api/files/";

/** Accepts a bare file id (`abc123`) or a stored file URL (`/api/files/abc123`). */
export function normalizeFileId(raw: string): string {
	const trimmed = raw.trim();
	return trimmed.startsWith(FILE_URL_PREFIX) ? trimmed.slice(FILE_URL_PREFIX.length) : trimmed;
}
