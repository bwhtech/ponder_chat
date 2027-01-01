import { randomUUID } from "node:crypto";
import * as net from "node:net";
import * as tls from "node:tls";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Email } from "./Mailer.ts";

/**
 * Minimal zero-dependency SMTP client supporting Outlook / Microsoft 365, Gmail / Google
 * Workspace, and custom SMTP servers over STARTTLS (port 587), implicit TLS (port 465), or
 * plain TCP (`tls: "none"`).
 *
 * Negotiates AUTH PLAIN or AUTH LOGIN from the server's EHLO capabilities (Microsoft 365
 * advertises AUTH LOGIN; Gmail advertises both) and sends RFC 2045 base64-encoded UTF-8
 * MIME parts so subjects, curly quotes, long lines and leading dots are handled cleanly.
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

export const DEFAULT_SENDER_NAME = "Ponder Chat";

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
		if (this.reason === "auth") {
			return "The mail server did not accept these credentials. Check the email/username and password.";
		}
		if (this.reason === "unreachable") {
			return "Could not reach the SMTP server. Check the host, port and security setting, then try again.";
		}
		return this.status === undefined ? "The mail server could not send the email." : `The mail server could not send the email (${this.status}).`;
	}
}

/** Checks that the SMTP server accepts the credentials (connect, TLS if configured, EHLO, AUTH, QUIT). */
export function verifySmtp(config: SmtpConfig): Effect.Effect<void, SmtpError> {
	return Effect.tryPromise({
		try: () =>
			withSmtpSession(config, async (session) => {
				await authenticate(session, config);
				await session.quit();
			}),
		catch: toSmtpError,
	}).pipe(Effect.withSpan("Smtp.verify"));
}

/** Sends one email through the configured SMTP server. */
export function sendSmtp(config: SmtpConfig, email: Email): Effect.Effect<void, SmtpError> {
	const endpoint = email.attachments?.length && config.timeoutMs === undefined ? { ...config, timeoutMs: ATTACHMENT_TIMEOUT_MS } : config;
	return Effect.tryPromise({
		try: () =>
			withSmtpSession(endpoint, async (session) => {
				const from = sanitizeAddress(config.fromEmail);
				const to = sanitizeAddress(email.to);
				await authenticate(session, config);
				await expectCode(await session.command(`MAIL FROM:<${from}>`), [250], "rejected");
				await expectCode(await session.command(`RCPT TO:<${to}>`), [250, 251], "rejected");
				await expectCode(await session.command("DATA"), [354], "rejected");
				const message = buildMimeMessage(from, config.senderName, { ...email, to });
				await expectCode(await session.sendData(message), [250], "rejected");
				await session.quit();
			}),
		catch: toSmtpError,
	}).pipe(Effect.withSpan("Smtp.send"));
}

async function authenticate(session: SmtpSession, config: SmtpConfig) {
	const username = sanitizeUsername(config.username);
	const password = config.provider === "gmail" ? stripPasswordWhitespace(config.password) : config.password;
	if (!password) throw new SmtpError({ reason: "auth" });

	const ehlo = await session.command("EHLO ponder.local");
	await expectCode(ehlo, [250], "rejected");

	const mechanisms = advertisedAuth(ehlo.lines);
	// Prefer AUTH PLAIN when advertised; otherwise use AUTH LOGIN (e.g. Microsoft 365 / Outlook).
	if (mechanisms.has("PLAIN")) {
		const token = Buffer.from(`\0${username}\0${password}`, "utf8").toString("base64");
		const reply = await session.command(`AUTH PLAIN ${token}`);
		assertAuthenticated(reply);
		return;
	}

	const start = await session.command("AUTH LOGIN");
	if (start.code !== 334) throw new SmtpError({ reason: "auth", status: start.code });
	const userReply = await session.command(Buffer.from(username, "utf8").toString("base64"));
	if (userReply.code !== 334) throw new SmtpError({ reason: "auth", status: userReply.code });
	const passReply = await session.command(Buffer.from(password, "utf8").toString("base64"));
	assertAuthenticated(passReply);
}

function advertisedAuth(ehloLines: readonly string[]): Set<string> {
	const found = new Set<string>();
	for (const line of ehloLines) {
		const match = /^250[- ]AUTH(?: |=)(.+)$/i.exec(line);
		if (!match) continue;
		for (const part of match[1]!.trim().split(/\s+/)) found.add(part.toUpperCase());
	}
	return found;
}

function assertAuthenticated(reply: SmtpReply) {
	if (reply.code === 235) return;
	throw new SmtpError({ reason: "auth", status: reply.code });
}

function expectCode(reply: SmtpReply, allowed: readonly number[], reason: "auth" | "rejected") {
	if (!allowed.includes(reply.code)) throw new SmtpError({ reason, status: reply.code });
	return Promise.resolve();
}

function toSmtpError(error: unknown): SmtpError {
	if (error instanceof SmtpError) return error;
	return new SmtpError({ reason: "unreachable", cause: error });
}

/** Google shows App Passwords in four groups of four letters; spaces are stripped before authenticating. */
export function stripPasswordWhitespace(password: string) {
	return password.replace(/\s+/g, "");
}

/** Rejects control or angle-bracket characters that could inject SMTP commands or headers. */
function sanitizeAddress(address: string): string {
	const trimmed = address.trim();
	if (!trimmed || /[\r\n<>]/.test(trimmed)) throw new SmtpError({ reason: "rejected" });
	return trimmed;
}

function sanitizeUsername(username: string): string {
	const trimmed = username.trim();
	if (!trimmed || /[\r\n]/.test(trimmed)) throw new SmtpError({ reason: "auth" });
	return trimmed;
}

const MEDIA_TYPE_FORMAT = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i;

/** RFC 5321 allows 1,000 bytes a line, and a non-ASCII name goes out percent-encoded on one. */
const MAX_ENCODED_FILENAME = 900;

/**
 * Strips path separators, control characters and quotes so an attachment filename cannot inject MIME headers.
 * A name too long for its header line loses the end of its stem, never its extension.
 */
export function sanitizeAttachmentFilename(raw: string): string {
	const base = raw.split(/[\\/]/).pop() ?? "";
	const clean = base
		.replace(/[\x00-\x1f\x7f"\\]/g, "")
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

function encodeRfc5987(value: string): string {
	return encodeURIComponent(value).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

function asciiFilenameFallback(filename: string): string {
	const ascii = filename
		.replace(/[^\x20-\x7e]/g, "_")
		.replace(/[\\"]/g, "_")
		.trim();
	return ascii || "attachment";
}

function attachmentHeaders(filename: string, mediaType: string): string[] {
	const cleanName = sanitizeAttachmentFilename(filename);
	const cleanType = sanitizeMediaType(mediaType);
	const fallback = asciiFilenameFallback(cleanName);
	const nonAscii = !/^[\x20-\x7e]*$/.test(cleanName);
	const nameParam = nonAscii ? `=?UTF-8?B?${Buffer.from(cleanName, "utf8").toString("base64")}?=` : fallback;
	const disposition = nonAscii
		? `Content-Disposition: attachment; filename="${fallback}";\r\n filename*=UTF-8''${encodeRfc5987(cleanName)}`
		: `Content-Disposition: attachment; filename="${fallback}"`;
	return [`Content-Type: ${cleanType}; name="${nameParam}"`, disposition, "Content-Transfer-Encoding: base64"];
}

function bodyPart(email: Email): { headers: string[]; body: string } {
	if (email.html) {
		const boundary = `ponder_${randomUUID().replace(/-/g, "")}`;
		return {
			headers: [`Content-Type: multipart/alternative; boundary="${boundary}"`],
			body: [
				`--${boundary}`,
				"Content-Type: text/plain; charset=utf-8",
				"Content-Transfer-Encoding: base64",
				"",
				base64Lines(email.text),
				`--${boundary}`,
				"Content-Type: text/html; charset=utf-8",
				"Content-Transfer-Encoding: base64",
				"",
				base64Lines(email.html),
				`--${boundary}--`,
			].join("\r\n"),
		};
	}
	return {
		headers: ["Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64"],
		body: base64Lines(email.text),
	};
}

/** Builds an RFC 5322 MIME message with base64-encoded UTF-8 parts, optional attachments, and dot-stuffed lines. */
export function buildMimeMessage(from: string, senderName: string, email: Email): string {
	const domain = from.split("@")[1] || "localhost";
	const displayName = formatDisplayName(senderName || DEFAULT_SENDER_NAME);
	const headers = [
		`From: ${displayName} <${from}>`,
		`To: ${email.to}`,
		`Subject: ${encodeHeader(email.subject)}`,
		`Date: ${new Date().toUTCString()}`,
		`Message-ID: <${randomUUID()}@${domain}>`,
		"MIME-Version: 1.0",
	];

	const content = bodyPart(email);
	let body: string;
	if (email.attachments?.length) {
		const mixedBoundary = `ponder_mixed_${randomUUID().replace(/-/g, "")}`;
		headers.push(`Content-Type: multipart/mixed; boundary="${mixedBoundary}"`);
		const parts: string[] = [`--${mixedBoundary}`, ...content.headers, "", content.body];
		for (const attachment of email.attachments) {
			parts.push(`--${mixedBoundary}`, ...attachmentHeaders(attachment.filename, attachment.mediaType), "", base64BufferLines(attachment.content));
		}
		parts.push(`--${mixedBoundary}--`);
		body = parts.join("\r\n");
	} else {
		headers.push(...content.headers);
		body = content.body;
	}

	const raw = `${headers.join("\r\n")}\r\n\r\n${body}`;
	return dotStuff(raw);
}

/** Formats an RFC 5322 From display name, quoting specials or UTF-8 base64 encoding non-ASCII. */
export function formatDisplayName(raw: string): string {
	const clean = raw.replace(/[\r\n]+/g, " ").trim() || DEFAULT_SENDER_NAME;
	if (!/^[\x20-\x7e]*$/.test(clean)) return `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
	if (/[()<>@,;:\\".[\]]/.test(clean)) return `"${clean.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
	return clean;
}

/** RFC 2047 UTF-8 base64 encoding when a header value has non-ASCII characters; strips CR/LF always. */
function encodeHeader(value: string): string {
	const clean = value.replace(/[\r\n]+/g, " ").trim();
	if (/^[\x20-\x7e]*$/.test(clean)) return clean;
	return `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
}

function base64Lines(text: string): string {
	return base64BufferLines(Buffer.from(text, "utf8"));
}

function base64BufferLines(data: Buffer): string {
	const encoded = data.toString("base64");
	const lines: string[] = [];
	for (let i = 0; i < encoded.length; i += 76) lines.push(encoded.slice(i, i + 76));
	return lines.join("\r\n");
}

function dotStuff(message: string): string {
	return message
		.split("\r\n")
		.map((line) => (line.startsWith(".") ? `.${line}` : line))
		.join("\r\n");
}

type SmtpReply = { code: number; lines: string[] };

type SmtpSession = {
	command: (line: string) => Promise<SmtpReply>;
	sendData: (message: string) => Promise<SmtpReply>;
	quit: () => Promise<void>;
};

async function withSmtpSession<T>(server: SmtpEndpoint, run: (session: SmtpSession) => Promise<T>): Promise<T> {
	const timeoutMs = server.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	let socket = await connect(server, timeoutMs);
	let timer: ReturnType<typeof setTimeout> | undefined;
	const deadline = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			socket.destroy();
			reject(new SmtpError({ reason: "unreachable" }));
		}, timeoutMs);
	});
	// Prevent an unhandled rejection if `run` settles first and the timer is cleared.
	deadline.catch(() => undefined);

	const makeSession = (activeSocket: net.Socket, reader: ReplyReader): SmtpSession => ({
		command: async (line) => {
			await writeAll(activeSocket, `${line}\r\n`);
			return reader.next();
		},
		sendData: async (message) => {
			await writeAll(activeSocket, `${message}\r\n.\r\n`);
			return reader.next();
		},
		quit: async () => {
			try {
				await writeAll(activeSocket, "QUIT\r\n");
				await reader.next();
			} catch {
				// Best effort: the message or verification already completed.
			}
		},
	});

	try {
		return await Promise.race([
			(async () => {
				let reader = createReplyReader(socket);
				const greeting = await reader.next();
				if (greeting.code !== 220) throw new SmtpError({ reason: "unreachable", status: greeting.code });

				if (server.tls === "starttls") {
					const preTls = makeSession(socket, reader);
					const ehlo = await preTls.command("EHLO ponder.local");
					if (ehlo.code !== 250 || !ehlo.lines.some((line) => /\bSTARTTLS\b/i.test(line))) {
						throw new SmtpError({ reason: "unreachable", status: ehlo.code });
					}
					const starttls = await preTls.command("STARTTLS");
					if (starttls.code !== 220) throw new SmtpError({ reason: "unreachable", status: starttls.code });
					reader.detach();
					socket = await upgradeToTls(socket, server.host, timeoutMs);
					reader = createReplyReader(socket);
				}

				return await run(makeSession(socket, reader));
			})(),
			deadline,
		]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
		socket.destroy();
	}
}

function connect(server: SmtpEndpoint, timeoutMs: number): Promise<net.Socket> {
	return new Promise((resolve, reject) => {
		const onError = (error: Error) => {
			socket.destroy();
			reject(new SmtpError({ reason: "unreachable", cause: error }));
		};
		const onTimeout = () => {
			socket.destroy();
			reject(new SmtpError({ reason: "unreachable" }));
		};
		const socket: net.Socket =
			server.tls === "implicit"
				? tls.connect({ host: server.host, port: server.port, servername: server.host, rejectUnauthorized: true })
				: net.connect({ host: server.host, port: server.port });
		const readyEvent = server.tls === "implicit" ? "secureConnect" : "connect";
		socket.setTimeout(timeoutMs);
		socket.once("error", onError);
		socket.once("timeout", onTimeout);
		socket.once(readyEvent, () => {
			socket.off("error", onError);
			socket.off("timeout", onTimeout);
			resolve(socket);
		});
	});
}

function upgradeToTls(plainSocket: net.Socket, host: string, timeoutMs: number): Promise<tls.TLSSocket> {
	return new Promise((resolve, reject) => {
		const tlsSocket = tls.connect({ socket: plainSocket, servername: host, rejectUnauthorized: true });
		const onError = (error: Error) => {
			tlsSocket.destroy();
			reject(new SmtpError({ reason: "unreachable", cause: error }));
		};
		const onTimeout = () => {
			tlsSocket.destroy();
			reject(new SmtpError({ reason: "unreachable" }));
		};
		tlsSocket.setTimeout(timeoutMs);
		tlsSocket.once("error", onError);
		tlsSocket.once("timeout", onTimeout);
		tlsSocket.once("secureConnect", () => {
			tlsSocket.off("error", onError);
			tlsSocket.off("timeout", onTimeout);
			resolve(tlsSocket);
		});
	});
}

function writeAll(socket: net.Socket, chunk: string): Promise<void> {
	return new Promise((resolve, reject) => {
		socket.write(chunk, "utf8", (error) => {
			if (error) reject(new SmtpError({ reason: "unreachable", cause: error }));
			else resolve();
		});
	});
}

type ReplyReader = {
	next: () => Promise<SmtpReply>;
	detach: () => void;
};

/** Parses single-line and multi-line SMTP replies (RFC 5321: `XYZ-` continues, `XYZ ` ends). */
function createReplyReader(socket: net.Socket): ReplyReader {
	let buffer = "";
	let closed: Error | null = null;
	const replies: SmtpReply[] = [];
	const waiters: { resolve: (reply: SmtpReply) => void; reject: (error: Error) => void }[] = [];
	let pendingLines: string[] = [];

	const failAll = (error: Error) => {
		if (closed) return;
		closed = error;
		while (waiters.length) waiters.shift()!.reject(error);
	};

	const pushReply = (reply: SmtpReply) => {
		const waiter = waiters.shift();
		if (waiter) waiter.resolve(reply);
		else replies.push(reply);
	};

	const onData = (chunk: Buffer | string) => {
		buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
		let newline = buffer.indexOf("\n");
		while (newline !== -1) {
			const line = buffer.slice(0, newline).replace(/\r$/, "");
			buffer = buffer.slice(newline + 1);
			newline = buffer.indexOf("\n");
			if (!line) continue;
			pendingLines.push(line);
			const match = /^(\d{3})(?: (.*)|$)/.exec(line);
			if (match) {
				pushReply({ code: Number(match[1]), lines: pendingLines });
				pendingLines = [];
			}
		}
	};
	const onError = (error: Error) => failAll(new SmtpError({ reason: "unreachable", cause: error }));
	const onClose = () => failAll(new SmtpError({ reason: "unreachable" }));
	const onTimeout = () => {
		socket.destroy();
		failAll(new SmtpError({ reason: "unreachable" }));
	};

	socket.on("data", onData);
	socket.on("error", onError);
	socket.on("close", onClose);
	socket.on("timeout", onTimeout);

	return {
		next: (): Promise<SmtpReply> => {
			const ready = replies.shift();
			if (ready) return Promise.resolve(ready);
			if (closed) return Promise.reject(closed);
			return new Promise((resolve, reject) => waiters.push({ resolve, reject }));
		},
		detach: () => {
			socket.off("data", onData);
			socket.off("error", onError);
			socket.off("close", onClose);
			socket.off("timeout", onTimeout);
		},
	};
}
