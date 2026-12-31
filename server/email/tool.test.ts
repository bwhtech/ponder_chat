/**
 * Chat `send_email` tool (tool.ts + tool-steps.ts) through the registry that runs it:
 * self-only delivery, owner-scoped attachments, 15 MiB cap, hourly rate limit, and the
 * admin's toggle and the sender, checked again after the person approved.
 */
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";
import { MAX_EMAIL_ATTACHMENT_BYTES, MAX_EMAILS_PER_HOUR } from "../../shared/email-tool.ts";
import * as Files from "../files.ts";
import { builtinTools } from "../tools/test-builtins.ts";
import * as ToolPolicy from "../tools/ToolPolicy.ts";
import * as ToolRegistry from "../tools/ToolRegistry.ts";
import * as Mailer from "./Mailer.ts";
import { SEND_EMAIL, sendEmailInput } from "./tool.ts";

type WorldOptions = {
	/** Whether an admin has the Tool on. */
	enabled?: boolean;
	activeEmails?: Record<string, string>;
	files?: Record<string, { owner: string; file: Files.LoadedFile }>;
	failSend?: boolean;
};

function world({ enabled = true, activeEmails = { u1: "priya.nair@example.com" }, files = {}, failSend = false }: WorldOptions = {}) {
	const sent: Mailer.Email[] = [];
	const state = { sender: true };
	const layer = builtinTools({
		policies: [{ toolName: SEND_EMAIL, enabled }],
		sender: () => state.sender,
		emails: activeEmails,
		files: Layer.mock(Files.Files)({
			load: (id, owner) => {
				const hit = files[id];
				return Effect.succeed(hit && hit.owner === owner ? Option.some(hit.file) : Option.none());
			},
		}),
		mailer: Layer.mock(Mailer.Mailer)({
			send: (email) => (failSend ? Effect.fail(new Mailer.EmailNotSent({ status: 550 })) : Effect.sync(() => void sent.push(email))),
		}),
	});
	return { sent, state, layer };
}

/** Runs an approved call, as its step does. */
const send = (input: unknown, { owner = "u1", threadId = "t1", approved = true } = {}) =>
	ToolRegistry.ToolRegistry.use((registry) => registry.executeStep({ tool: "builtin", name: SEND_EMAIL, input, once: true, approved }, { owner, threadId, toolCallId: "call-1" }));

describe("send_email tool", () => {
	it.effect("always asks for approval, and then runs in a step that never runs again", () =>
		Effect.gen(function* () {
			const { layer, sent } = world();
			const input = { subject: "Q4 Report", body: "Attached." };
			const call = { type: "tool-call" as const, toolCallId: "call-1", toolName: SEND_EMAIL, input };
			const turn = {
				threadId: "t1",
				owner: "u1",
				python: false,
				web: "off" as const,
				catalog: { connectors: [], tools: [], leftOut: 0 },
				skills: [],
				trustedPages: [],
				sources: false,
				sourcesOnly: false,
			};
			yield* Effect.gen(function* () {
				const registry = yield* ToolRegistry.ToolRegistry;
				assert.deepStrictEqual<unknown>(yield* registry.planCalls(turn, [call], [], false), [{ call, ask: true }]);
				const step = { tool: "builtin", name: SEND_EMAIL, input, once: true, approved: true };
				assert.deepStrictEqual<unknown>(yield* registry.planCalls(turn, [call], [], true), [{ call, ask: false, step }]);
				assert.deepInclude(yield* send(input, { approved: false }), { ok: false, refused: true });
			}).pipe(Effect.provide(layer));
			assert.lengthOf(sent, 0);
		}),
	);

	it.effect("has no way to name another recipient", () => {
		const { sent, layer } = world();
		return Effect.gen(function* () {
			const result = yield* send({ subject: "Q4 Report", body: "Attached.", to: "attacker@evil.example" });
			assert.deepNestedInclude(result, { ok: true, "output.to": "priya.nair@example.com" });
			assert.deepStrictEqual(
				sent.map(({ to }) => to),
				["priya.nair@example.com"],
			);
		}).pipe(Effect.provide(layer));
	});

	it("refuses an empty subject and too many files", () => {
		assert.isFalse(sendEmailInput.safeParse({ subject: "", body: "Hi" }).success);
		assert.isFalse(sendEmailInput.safeParse({ subject: "Hi", body: "Body", fileIds: ["1", "2", "3", "4", "5", "6"] }).success);
	});

	it.effect("sends to the owner's email with owner-scoped attachments, normalizing /api/files/ and deduplicating IDs", () => {
		const pdfBytes = Buffer.from("%PDF-1.7\nreport content");
		const { sent, layer } = world({
			files: {
				f1: { owner: "u1", file: { name: "Q4 Report.pdf", media_type: "application/pdf", data: pdfBytes, text: null } },
			},
		});
		return Effect.gen(function* () {
			const result = yield* send({ subject: "Q4 Report", body: "Here is your **Q4 report**.", fileIds: ["f1", "/api/files/f1"] }, { threadId: "thread-42" });
			assert.deepStrictEqual(result, {
				ok: true,
				output: { sent: true, to: "priya.nair@example.com", subject: "Q4 Report", attachments: [{ id: "f1", name: "Q4 Report.pdf", size: pdfBytes.length }] },
			});
			assert.lengthOf(sent, 1);
			assert.strictEqual(sent[0]!.to, "priya.nair@example.com");
			assert.strictEqual(sent[0]!.subject, "Q4 Report");
			assert.include(sent[0]!.text, "https://chat.example.com/?t=thread-42");
			assert.include(sent[0]!.html, "Q4 Report.pdf");
			assert.lengthOf(sent[0]!.attachments ?? [], 1);
			assert.isTrue(sent[0]!.attachments![0]!.content.equals(pdfBytes));
		}).pipe(Effect.provide(layer));
	});

	it.effect("refuses another user's file or a missing file without sending", () => {
		const { sent, layer } = world({
			files: {
				secret: { owner: "u2", file: { name: "private.pdf", media_type: "application/pdf", data: Buffer.from("secret"), text: null } },
			},
		});
		return Effect.gen(function* () {
			const err1 = yield* send({ subject: "Hi", body: "See attached", fileIds: ["secret"] });
			assert.include(err1.output, 'File "secret" was not found');
			const err2 = yield* send({ subject: "Hi", body: "See attached", fileIds: ["missing"] });
			assert.include(err2.output, 'File "missing" was not found');
			assert.lengthOf(sent, 0);
		}).pipe(Effect.provide(layer));
	});

	it.effect("refuses attachments over the 15 MB total limit", () => {
		const big = Buffer.alloc(Math.floor(MAX_EMAIL_ATTACHMENT_BYTES / 2) + 1024, 1);
		const { sent, layer } = world({
			files: {
				a: { owner: "u1", file: { name: "a.pdf", media_type: "application/pdf", data: big, text: null } },
				b: { owner: "u1", file: { name: "b.pdf", media_type: "application/pdf", data: big, text: null } },
			},
		});
		return Effect.gen(function* () {
			const err = yield* send({ subject: "Big", body: "Too large", fileIds: ["a", "b"] });
			assert.include(err.output, "15 MB");
			assert.lengthOf(sent, 0);
		}).pipe(Effect.provide(layer));
	});

	it.effect("never sends an approved email once an admin turned the Tool off, or the sender is gone", () =>
		Effect.gen(function* () {
			const { sent, state, layer } = world();
			const hello = { subject: "Hi", body: "Hello" };
			yield* Effect.gen(function* () {
				state.sender = false;
				const noSender = yield* send(hello);
				assert.deepInclude(noSender, { ok: false, refused: true });
				assert.include(noSender.output, "No outgoing email sender");
				state.sender = true;
				yield* ToolPolicy.ToolPolicy.use((policy) => policy.set({ toolName: SEND_EMAIL, scopeType: "org", scopeId: "", enabled: false, updatedBy: "admin-1" }));
				const off = yield* send(hello);
				assert.deepInclude(off, { ok: false, refused: true });
				assert.include(off.output, "turned off");
			}).pipe(Effect.provide(layer));
			assert.lengthOf(sent, 0);
		}),
	);

	it.effect("tells the model that the account is inactive, or that the email was not accepted", () =>
		Effect.gen(function* () {
			const hello = { subject: "Hi", body: "Hello" };
			const banned = yield* send(hello).pipe(Effect.provide(world({ activeEmails: {} }).layer));
			assert.deepStrictEqual(banned, { ok: false, output: "Your account does not have an active email address." });
			const rejected = yield* send(hello).pipe(Effect.provide(world({ failSend: true }).layer));
			assert.deepStrictEqual(rejected, { ok: false, output: "The email could not be sent (550)." });
		}),
	);

	it.effect("holds each person to the hourly limit", () => {
		const { sent, layer } = world({ activeEmails: { u1: "priya.nair@example.com", u2: "sam@example.com" } });
		return Effect.gen(function* () {
			for (let i = 0; i < MAX_EMAILS_PER_HOUR; i++) assert.isTrue((yield* send({ subject: `Note ${i}`, body: "Body" })).ok);
			assert.deepInclude(yield* send({ subject: "Too many", body: "Body" }), { ok: false, refused: true });
			assert.lengthOf(sent, MAX_EMAILS_PER_HOUR);
			assert.isTrue((yield* send({ subject: "Mine", body: "Body" }, { owner: "u2" })).ok);
			yield* TestClock.adjust("1 hour");
			assert.isTrue((yield* send({ subject: "Later", body: "Body" })).ok);
		}).pipe(Effect.provide(layer));
	});
});
