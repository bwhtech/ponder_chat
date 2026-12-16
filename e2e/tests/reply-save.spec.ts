import { randomUUID } from "node:crypto";
import { durableServer } from "../durability.ts";
import type { ReceivedSpan } from "../fake/script.ts";
import { expect, jsonOf, test, type Thread } from "../fixtures.ts";

/**
 * Saving a reply (server/workflow/reply.ts) replays the run's stream. A tool call's input
 * and the text come in many small pieces. The AI SDK clones the whole message at each
 * one, and parses the whole input so far at each input piece, so a long reply saved in
 * time quadratic in its length and held the server. The save now joins the pieces first
 * (server/workflow/join-deltas.ts).
 *
 * Runs on its own server (durableServer) because streaming 10,000 tool-input pieces at
 * delayMs: 0 saturates the server's event loop inside the OpenRouter provider's partial
 * JSON check and would starve sibling tests sharing the main server.
 *
 * The reply is asked for through the API, and no page reads it: the browser's copy of the
 * SDK pays the same cost, and only the server's save is under test.
 */
const { setUp } = durableServer(9, "reply_save");

test("a reply with a 400 KB tool input in 10,000 pieces, then a long answer, saves in a few seconds at most", async ({ page, fake }, testInfo) => {
	test.setTimeout(120_000);
	await setUp(page, fake, testInfo.title);
	const content = Array.from({ length: 80_000 }, (_, i) => `note${i % 97}`)
		.join(" ")
		.slice(0, 400_000);
	const answer = `SAVE-DONE ${Array.from({ length: 20_000 }, (_, i) => `word${i}`).join(" ")} SAVE-END`;
	await fake.chat({
		match: "SAVE-BIG",
		// The fake streams a tool call's arguments 40 characters at a time: about 10,000 pieces.
		// Then a long answer, in pieces of one to three words: about 7,000 text deltas after the input.
		steps: [
			{ toolCalls: [{ name: "write_artifact", input: { id: "big", kind: "document", title: "Big", content } }], delayMs: 0 },
			{ text: answer, delayMs: 0 },
		],
	});

	const threadId = randomUUID().slice(0, 8);
	const message = { id: randomUUID(), role: "user", parts: [{ type: "text", text: "SAVE-BIG write it all down" }] };
	// A named model: Auto's window is the smallest of its models, and the fake gives GLM 5.3 a small one.
	const data = { id: threadId, messages: [message], model: "deepseek/deepseek-v4.1-flash" };
	const response = await page.request.post("/api/chat", { data, timeout: 90_000 });
	expect(response.ok(), await response.text()).toBe(true);
	const runId = response.headers()["x-workflow-run-id"];

	// The reply is saved whole: the artifact's input and the answer after it.
	await expect
		.poll(async () => JSON.stringify((await jsonOf<Thread>(await page.request.get(`/api/threads/${threadId}`))).messages ?? []), { timeout: 60_000 })
		.toContain("SAVE-DONE");
	const saved = JSON.stringify((await jsonOf<Thread>(await page.request.get(`/api/threads/${threadId}`))).messages);
	expect(saved).toContain(content.slice(-200));
	expect(saved).toContain("word19999 SAVE-END");

	let root: ReceivedSpan | undefined;
	await expect
		.poll(async () => (root = (await fake.spans()).spans.find((span) => span.name === "invoke_agent ponder" && span.attributes["workflow.run.id"] === runId)), { timeout: 15_000 })
		.toBeTruthy();
	// Spans are exported in batches, so the save's may come after the root's.
	let save: ReceivedSpan | undefined;
	await expect.poll(async () => (save = (await fake.spans()).spans.find((span) => span.traceId === root!.traceId && span.name === "reply.save")), { timeout: 15_000 }).toBeTruthy();
	// Before the join, this save took about 20 seconds, and the server answered nothing meanwhile.
	// The span also covers the database writes, which took the save to 1.2 seconds on a loaded CI runner, so the limit is 5.
	expect(save?.durationMs).toBeLessThan(5_000);
});
