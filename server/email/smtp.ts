import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import nodemailer from "nodemailer";
import { DEFAULT_APP_NAME } from "../branding/Branding.ts";
import type { Email } from "./Mailer.ts";

/**
 * Outgoing SMTP transport backed by `nodemailer`, supporting Outlook / Microsoft 365,
 * Gmail / Google Workspace, and custom SMTP servers over STARTTLS (port 587), implicit
 * TLS (port 465), or plain TCP (`tls: "none"`).
 */
export const EMAIL_PROVIDERS = ["outlook", "gmail", "custom"] as const;
export type EmailProvider = (typeof EMAIL_PROVIDERS)[number];

export const SMTP_SECURITIES = ["starttls", "implicit", "none"] as const;
export type SmtpSecurity = (typeof SMTP_SECURITIES)[number];

export type SmtpEndpoint = {
	readonly host: string;
	readonly port: number;
	readonly tls: SmtpSecurity;
	readonly timeoutMs?: number;
};

export const PROVIDER_SERVERS: Record<Exclude<EmailProvider, "custom">, { readonly host: string; readonly port: number; readonly tls: SmtpSecurity }> = {
	outlook: { host: "smtp.office365.com", port: 587, tls: "starttls" },
	gmail: { host: "smtp.gmail.com", port: 587, tls: "starttls" },
};

export const DEFAULT_SENDER_NAME = DEFAULT_APP_NAME;

export type SmtpConfig = {
	readonly provider: EmailProvider;
	readonly host: string;
	readonly port: number;
	readonly tls: SmtpSecurity;
	readonly fromEmail: string;
	readonly username: string;
	readonly password: string;
	readonly senderName: string;
	readonly timeoutMs?: number;
};

const DEFAULT_TIMEOUT_MS = 15_000;
const ATTACHMENT_TIMEOUT_MS = 30_000;
const MEDIA_TYPE_FORMAT = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i;
/** RFC 5321 allows 1,000 bytes a line, and a non-ASCII name goes out percent-encoded on one. */
const MAX_ENCODED_FILENAME = 900;

/**
 * Why the SMTP server did not accept the connection, credentials or message. Never holds
 * the password or raw server replies that might echo an address.
 */
export class SmtpError extends Schema.TaggedError<SmtpError>()("SmtpError", {
	reason: Schema.Literals(["auth", "rejected", "unreachable"]),
	status: Schema.optional(Schema.Number),
	cause: Schema.optional(Schema.Defect()),
}) {
	override get message() {
		switch (this.reason) {
			case "auth":
				return "The mail server did not accept these credentials. Check the email/username and password.";
			case "unreachable":
				return "Could not reach the SMTP server. Check the host, port and security setting, then try again.";
			case "rejected":
				return this.status === undefined ? "The mail server could not send the email." : `The mail server could not send the email (${this.status}).`;
		}
	}
}

/** Checks that the SMTP server accepts the credentials (connect, TLS if configured, EHLO, AUTH, QUIT). */
export function verifySmtp(config: SmtpConfig): Effect.Effect<void, SmtpError> {
	return Effect.tryPromise({
		try: async () => {
			const transport = createTransport(config, config.timeoutMs ?? DEFAULT_TIMEOUT_MS);
			try {
				await transport.verify();
			} finally {
				transport.close();
			}
		},
		catch: toSmtpError,
	}).pipe(Effect.withSpan("Smtp.verify"));
}

/** Sends one email through the configured SMTP server. */
export function sendSmtp(config: SmtpConfig, email: Email): Effect.Effect<void, SmtpError> {
	const hasAttachments = (email.attachments?.length ?? 0) > 0;
	const timeoutMs = config.timeoutMs ?? (hasAttachments ? ATTACHMENT_TIMEOUT_MS : DEFAULT_TIMEOUT_MS);
	return Effect.tryPromise({
		try: async () => {
			const from = sanitizeAddress(config.fromEmail);
			const to = sanitizeAddress(email.to);
			const senderName = cleanHeaderLine(config.senderName) || DEFAULT_SENDER_NAME;
			const subject = cleanHeaderLine(email.subject);
			const transport = createTransport(config, timeoutMs);
			try {
				await transport.sendMail({
					from: { name: senderName, address: from },
					to,
					subject,
					text: email.text,
					...(email.html !== "" && { html: email.html }),
					textEncoding: "base64",
					...(email.attachments &&
						email.attachments.length > 0 && {
							attachments: email.attachments.map((file) => ({
								filename: sanitizeAttachmentFilename(file.filename),
								contentType: sanitizeMediaType(file.mediaType),
								content: file.content,
							})),
						}),
				});
			} finally {
				transport.close();
			}
		},
		catch: toSmtpError,
	}).pipe(Effect.withSpan("Smtp.send"));
}

/** Google shows App Passwords in four groups of four letters; spaces are stripped before authenticating. */
export function stripPasswordWhitespace(password: string): string {
	return password.replace(/\s+/g, "");
}

/**
 * Strips path separators, control characters and quotes so an attachment filename cannot inject MIME headers.
 * A name too long for its header line loses the end of its stem, never its extension.
 */
export function sanitizeAttachmentFilename(raw: string): string {
	const base = raw.split(/[\\/]/).pop() ?? "";
	const clean = stripControlChars(base)
		.replace(/["\\]/g, "")
		.replace(/\p{Surrogate}/gu, "")
		.replace(/\s+/g, " ")
		.trim();
	const extension = /\.[a-z0-9]{1,10}$/i.exec(clean)?.[0] ?? "";
	const stem = Array.from(clean.slice(0, clean.length - extension.length)).slice(0, MAX_ENCODED_FILENAME);
	while (encodeRfc5987(stem.join("") + extension).length > MAX_ENCODED_FILENAME) stem.pop();
	return stem.join("").trim() + extension || "attachment";
}

/** Keeps a valid `type/subtype` media type, falling back to `application/octet-stream` if malformed. */
export function sanitizeMediaType(raw: string): string {
	const type = raw.split(";")[0]?.trim().toLowerCase() ?? "";
	return MEDIA_TYPE_FORMAT.test(type) ? type : "application/octet-stream";
}

function createTransport(config: SmtpConfig, timeoutMs: number) {
	const user = sanitizeUsername(config.username);
	const pass = config.provider === "gmail" ? stripPasswordWhitespace(config.password) : config.password;
	if (pass === "") throw new SmtpError({ reason: "auth" });
	return nodemailer.createTransport({
		host: config.host,
		port: config.port,
		name: "ponder.local",
		secure: config.tls === "implicit",
		requireTLS: config.tls === "starttls",
		ignoreTLS: config.tls === "none",
		auth: { user, pass },
		connectionTimeout: timeoutMs,
		greetingTimeout: timeoutMs,
		socketTimeout: timeoutMs,
		tls: { rejectUnauthorized: true },
	});
}

function toSmtpError(error: unknown): SmtpError {
	if (error instanceof SmtpError) return error;
	const code = stringField(error, "code");
	const command = stringField(error, "command");
	const status = numberField(error, "responseCode");
	if (code === "EAUTH" || command === "AUTH" || status === 535 || status === 534) {
		return new SmtpError({ reason: "auth", status, cause: error });
	}
	if (code === "EENVELOPE" || code === "EMESSAGE" || code === "EDATA" || (status !== undefined && status >= 400 && status < 600)) {
		return new SmtpError({ reason: "rejected", status, cause: error });
	}
	return new SmtpError({ reason: "unreachable", status, cause: error });
}

function stringField(value: unknown, key: string): string | undefined {
	if (!Predicate.isObject(value) || !Predicate.hasProperty(value, key)) return undefined;
	const field = value[key];
	return typeof field === "string" ? field : undefined;
}

function numberField(value: unknown, key: string): number | undefined {
	if (!Predicate.isObject(value) || !Predicate.hasProperty(value, key)) return undefined;
	const field = value[key];
	return typeof field === "number" ? field : undefined;
}

/** Rejects control or angle-bracket characters that could inject SMTP commands or headers. */
function sanitizeAddress(address: string): string {
	const trimmed = address.trim();
	if (trimmed === "" || /[\r\n<>]/.test(trimmed)) throw new SmtpError({ reason: "rejected" });
	return trimmed;
}

function sanitizeUsername(username: string): string {
	const trimmed = username.trim();
	if (trimmed === "" || /[\r\n]/.test(trimmed)) throw new SmtpError({ reason: "auth" });
	return trimmed;
}

function cleanHeaderLine(value: string): string {
	return value.replace(/[\r\n]+/g, " ").trim();
}

function stripControlChars(value: string): string {
	let result = "";
	for (const char of value) {
		const code = char.charCodeAt(0);
		if (code >= 0x20 && code !== 0x7f) result += char;
	}
	return result;
}

function encodeRfc5987(value: string): string {
	return encodeURIComponent(value).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}
