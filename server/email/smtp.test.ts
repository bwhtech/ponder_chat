/**
 * SMTP client (smtp.ts) against a local fake SMTP server on loopback:
 * AUTH PLAIN (Gmail), AUTH LOGIN (Outlook / Microsoft 365), configurable sender display
 * name in From headers, UTF-8 MIME encoding, auth failures, rejections and timeouts.
 */
import * as net from "node:net";
import { afterEach, assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { buildMimeMessage, formatDisplayName, sendSmtp, type SmtpConfig, type SmtpEndpoint, stripPasswordWhitespace, verifySmtp } from "./smtp.ts";

type FakeOptions = {
	authLine?: string;
	authReply?: string;
	rcptReply?: string;
	dataReply?: string;
	hangAfterGreeting?: boolean;
};

type Captured = {
	commands: string[];
	auth: { method: "PLAIN" | "LOGIN"; user: string; pass: string } | null;
	data: string;
};

const servers: { server: net.Server; sockets: Set<net.Socket> }[] = [];

afterEach(async () => {
	while (servers.length) {
		const { server, sockets } = servers.pop()!;
		for (const socket of sockets) socket.destroy();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});

async function startFakeSmtp(options: FakeOptions = {}): Promise<{ server: SmtpEndpoint; captured: Captured }> {
	const captured: Captured = { commands: [], auth: null, data: "" };
	const sockets = new Set<net.Socket>();
	const tcp = net.createServer((socket) => {
		sockets.add(socket);
		socket.once("close", () => sockets.delete(socket));
		let buffer = "";
		let readingData = false;
		let loginStep: "idle" | "user" | "pass" = "idle";
		let loginUser = "";
		let dataLines: string[] = [];
		socket.write("220 smtp.test ESMTP ready\r\n");
		if (options.hangAfterGreeting) return;

		socket.on("data", (chunk) => {
			buffer += chunk.toString("utf8");
			let newline = buffer.indexOf("\r\n");
			while (newline !== -1) {
				const line = buffer.slice(0, newline);
				buffer = buffer.slice(newline + 2);
				newline = buffer.indexOf("\r\n");

				if (readingData) {
					if (line === ".") {
						readingData = false;
						captured.data = dataLines.join("\r\n");
						socket.write(`${options.dataReply ?? "250 2.0.0 OK"}\r\n`);
					} else {
						dataLines.push(line.startsWith("..") ? line.slice(1) : line);
					}
					continue;
				}

				if (loginStep === "user") {
					loginUser = Buffer.from(line, "base64").toString("utf8");
					loginStep = "pass";
					socket.write("334 UGFzc3dvcmQ6\r\n");
					continue;
				}
				if (loginStep === "pass") {
					const pass = Buffer.from(line, "base64").toString("utf8");
					loginStep = "idle";
					captured.auth = { method: "LOGIN", user: loginUser, pass };
					socket.write(`${options.authReply ?? "235 2.7.0 Authentication successful"}\r\n`);
					continue;
				}

				captured.commands.push(line);
				if (line.startsWith("EHLO ")) {
					const authLine = options.authLine ?? "250-AUTH PLAIN LOGIN";
					socket.write(`250-smtp.test at your service\r\n${authLine}\r\n250 SMTPUTF8\r\n`);
				} else if (line.startsWith("AUTH PLAIN ")) {
					const decoded = Buffer.from(line.slice("AUTH PLAIN ".length), "base64").toString("utf8");
					const [, user = "", pass = ""] = decoded.split("\0");
					captured.auth = { method: "PLAIN", user, pass };
					socket.write(`${options.authReply ?? "235 2.7.0 Accepted"}\r\n`);
				} else if (line === "AUTH LOGIN") {
					loginStep = "user";
					socket.write("334 VXNlcm5hbWU6\r\n");
				} else if (line.startsWith("MAIL FROM:")) {
					socket.write("250 2.1.0 OK\r\n");
				} else if (line.startsWith("RCPT TO:")) {
					socket.write(`${options.rcptReply ?? "250 2.1.5 OK"}\r\n`);
				} else if (line === "DATA") {
					readingData = true;
					dataLines = [];
					socket.write("354 Go ahead\r\n");
				} else if (line === "QUIT") {
					socket.write("221 2.0.0 closing connection\r\n");
					socket.end();
				} else {
					socket.write("500 5.5.1 Unrecognized command\r\n");
				}
			}
		});
	});
	servers.push({ server: tcp, sockets });
	await new Promise<void>((resolve) => tcp.listen(0, "127.0.0.1", () => resolve()));
	const address = tcp.address();
	if (!address || typeof address === "string") throw new Error("Expected TCP address");
	return { server: { host: "127.0.0.1", port: address.port, tls: "none", timeoutMs: 2_000 }, captured };
}

function configOf(server: SmtpEndpoint, overrides: Partial<SmtpConfig> = {}): SmtpConfig {
	return {
		provider: "gmail",
		host: server.host,
		port: server.port,
		tls: server.tls,
		timeoutMs: server.timeoutMs,
		fromEmail: "team@gmail.com",
		username: "team@gmail.com",
		password: "abcd efgh ijkl mnop",
		senderName: "",
		...overrides,
	};
}

describe("SMTP client", () => {
	it.effect("verifies Gmail credentials via AUTH PLAIN and strips spaces from App Passwords", () =>
		Effect.gen(function* () {
			const { server, captured } = yield* Effect.promise(() => startFakeSmtp());
			yield* verifySmtp(configOf(server));
			assert.deepStrictEqual(captured.auth, { method: "PLAIN", user: "team@gmail.com", pass: "abcdefghijklmnop" });
			assert.strictEqual(captured.commands[0], "EHLO ponder.local");
			assert.include(captured.commands, "QUIT");
		}),
	);

	it.effect("uses AUTH LOGIN when server advertises LOGIN only (Microsoft 365 / Outlook) and preserves password", () =>
		Effect.gen(function* () {
			const { server, captured } = yield* Effect.promise(() => startFakeSmtp({ authLine: "250-AUTH LOGIN XOAUTH2" }));
			yield* sendSmtp(
				configOf(server, {
					provider: "outlook",
					fromEmail: "bot@company.org",
					username: "bot@company.org",
					password: "my pass 123",
					senderName: "Company AI",
				}),
				{ to: "ada@example.org", subject: "123456 is your OTP for Company AI.", text: "Hello", html: "<p>Hello</p>" },
			);
			assert.deepStrictEqual(captured.auth, { method: "LOGIN", user: "bot@company.org", pass: "my pass 123" });
			assert.include(captured.data, "From: Company AI <bot@company.org>");
			assert.include(captured.data, "Subject: 123456 is your OTP for Company AI.");
		}),
	);

	it.effect("sends multipart text + html email with UTF-8 subject and default Ponder Chat sender name", () =>
		Effect.gen(function* () {
			const { server, captured } = yield* Effect.promise(() => startFakeSmtp());
			yield* sendSmtp(configOf(server), {
				to: "ada@example.org",
				subject: "“Morning brief” finished",
				text: "Hello\nWorld",
				html: "<p>Hello <b>World</b></p>",
			});
			assert.include(captured.commands, "MAIL FROM:<team@gmail.com>");
			assert.include(captured.commands, "RCPT TO:<ada@example.org>");
			assert.include(captured.data, "From: Ponder Chat <team@gmail.com>");
			assert.include(captured.data, "Subject: =?UTF-8?B?");
			assert.include(captured.data, Buffer.from("Hello\nWorld", "utf8").toString("base64"));
			assert.include(captured.data, Buffer.from("<p>Hello <b>World</b></p>", "utf8").toString("base64"));
		}),
	);

	it.effect("reports auth failure on 535 without leaking the password", () =>
		Effect.gen(function* () {
			const { server } = yield* Effect.promise(() => startFakeSmtp({ authReply: "535 5.7.8 Username and Password not accepted." }));
			const error = yield* Effect.flip(verifySmtp(configOf(server, { password: "wrong-secret-password" })));
			assert.strictEqual(error._tag, "SmtpError");
			assert.strictEqual(error.reason, "auth");
			assert.strictEqual(error.status, 535);
			assert.notInclude(error.message, "wrong-secret-password");
		}),
	);

	it.effect("reports rejection when RCPT TO is refused", () =>
		Effect.gen(function* () {
			const { server } = yield* Effect.promise(() => startFakeSmtp({ rcptReply: "550 5.1.1 The email account does not exist." }));
			const error = yield* Effect.flip(
				sendSmtp(configOf(server), { to: "nobody@example.org", subject: "Hi", text: "Test", html: "" }),
			);
			assert.strictEqual(error.reason, "rejected");
			assert.strictEqual(error.status, 550);
		}),
	);

	it.effect("times out as unreachable when the server hangs", () =>
		Effect.gen(function* () {
			const { server } = yield* Effect.promise(() => startFakeSmtp({ hangAfterGreeting: true }));
			const error = yield* Effect.flip(verifySmtp(configOf({ ...server, timeoutMs: 150 })));
			assert.strictEqual(error.reason, "unreachable");
		}),
	);

	it("sanitizes headers, quotes special display names, and encodes non-ASCII display names", () => {
		const message = buildMimeMessage("team@example.org", "Acme, Inc.", {
			to: "ada@example.org",
			subject: "Line1\r\nBcc: evil@example.org",
			text: "Plain only",
			html: "",
		});
		assert.include(message, 'From: "Acme, Inc." <team@example.org>');
		assert.notInclude(message, "\r\nBcc:");
		assert.include(message, "Subject: Line1 Bcc: evil@example.org");
		assert.strictEqual(formatDisplayName("Café AI"), `=?UTF-8?B?${Buffer.from("Café AI", "utf8").toString("base64")}?=`);
		assert.strictEqual(stripPasswordWhitespace(" abcd efgh\tijkl\nmnop "), "abcdefghijklmnop");
	});
});
