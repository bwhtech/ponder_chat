import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";
import { mergeThread } from "./thread-merge.ts";

const user = (id: string, text = id, metadata?: unknown): UIMessage => ({ id, role: "user", parts: [{ type: "text", text }], ...(metadata !== undefined && { metadata }) });
const reply = (id: string, text = id, ...parts: UIMessage["parts"]): UIMessage => ({ id, role: "assistant", parts: [{ type: "step-start" }, { type: "text", text, state: "done" }, ...parts] });
const call = (toolCallId: string, state: string, extra: object = {}) =>
	({ type: "dynamic-tool", toolName: "connector_call", toolCallId, input: {}, state, ...extra }) as unknown as UIMessage["parts"][number];
const ids = (messages: UIMessage[] | undefined) => messages?.map((message) => message.id);

describe("mergeThread", () => {
	it("a new message goes after the saved thread", () => {
		const saved = [user("u1"), reply("a1")];
		expect(ids(mergeThread(saved, [user("u1"), reply("a1"), user("u2")], "a1"))).toEqual(["u1", "a1", "u2"]);
	});

	it("a new chat's first message", () => {
		expect(ids(mergeThread([], [user("u1")], undefined))).toEqual(["u1"]);
	});

	it("a page that is behind is refused: its message would delete what another tab sent", () => {
		const saved = [user("u1"), reply("a1"), user("u2"), reply("a2")];
		expect(mergeThread(saved, [user("u1"), reply("a1"), user("u3")], "a2")).toBeUndefined();
	});

	it("the saved copy wins over the page's copy of an earlier message", () => {
		const saved = [user("u1", "what I wrote"), reply("a1", "the full reply"), user("u2"), reply("a2")];
		const merged = mergeThread(saved, [user("u1", "edited"), reply("a1", "cut short"), user("u2"), reply("a2"), user("u3")], "a2");
		expect(merged?.[0]).toEqual(saved[0]);
		expect(merged?.[1]).toEqual(saved[1]);
	});

	it("the reply this message stops, not saved yet: left out, and the next merge takes the saved copy", () => {
		const page = [user("u1"), reply("msg-r1", "streamed so far"), user("u2")];
		expect(ids(mergeThread([user("u1")], page, "msg-r1"))).toEqual(["u1", "u2"]);
		const saved = [user("u1"), reply("msg-r1", "what the run wrote up to the cancel")];
		const merged = mergeThread(saved, page, "msg-r1");
		expect(ids(merged)).toEqual(["u1", "msg-r1", "u2"]);
		expect(merged?.[1]).toEqual(saved[1]);
	});

	it("an older reply that wrote nothing, never saved, is left out", () => {
		const empty: UIMessage = { id: "msg-r0", role: "assistant", parts: [{ type: "step-start" }] };
		expect(ids(mergeThread([user("u1"), user("u2"), reply("a2")], [user("u1"), empty, user("u2"), reply("a2"), user("u3")], "a2"))).toEqual(["u1", "u2", "a2", "u3"]);
	});

	it("a reply with text that the saved thread does not have is a page that is behind", () => {
		expect(mergeThread([user("u1"), user("u2"), reply("a2")], [user("u1"), reply("gone"), user("u2"), reply("a2"), user("u3")], "a2")).toBeUndefined();
	});

	it("Retry: the reply after the person's last message goes, and its web choice is the page's", () => {
		const saved = [user("u1"), reply("a1"), user("u2", "u2", { web: "off" }), reply("a2")];
		const merged = mergeThread(saved, [user("u1"), reply("a1"), user("u2", "u2", { web: "search", keep: "off" })], "a2");
		expect(ids(merged)).toEqual(["u1", "a1", "u2"]);
		expect(merged?.[2]?.metadata).toEqual({ web: "search", keep: "off" });
	});

	it("an edit: the person's last message takes the page's text, and the reply after it goes", () => {
		const merged = mergeThread([user("u1"), reply("a1"), user("u2", "what I wrote"), reply("a2")], [user("u1"), reply("a1"), user("u2", "what I meant")], "a2");
		expect(ids(merged)).toEqual(["u1", "a1", "u2"]);
		expect(merged?.[2]?.parts).toEqual([{ type: "text", text: "what I meant" }]);
	});

	it("a Retry from a page that is behind is refused", () => {
		const saved = [user("u1"), reply("a1"), user("u2"), reply("a2")];
		expect(mergeThread(saved, [user("u1")], "a2")).toBeUndefined();
	});

	it("an answer to an approval that waits in the saved reply is taken", () => {
		const asked = reply("msg-r1", "May I?", call("c1", "approval-requested", { approval: { id: "p1" } }));
		const answered = reply("msg-r1", "May I?", call("c1", "approval-responded", { approval: { id: "p1", approved: true } }));
		const merged = mergeThread([user("u1"), asked], [user("u1"), answered], "msg-r1");
		expect(merged?.[1]).toEqual(answered);
	});

	it("answers to questions are taken, and the questions stay as they were asked", () => {
		const ask = (state: string, extra: object = {}) => ({ type: "tool-ask_user", toolCallId: "c1", state, ...extra }) as unknown as UIMessage["parts"][number];
		const asked = reply("msg-r1", "Two questions", ask("input-available", { input: { questions: ["Days?"] } }));
		const answered = reply("msg-r1", "Two questions", ask("output-available", { input: { questions: ["Changed"] }, output: { answers: { days: 3 } } }));
		const merged = mergeThread([user("u1"), asked], [user("u1"), answered], "msg-r1");
		expect(merged?.[1]?.parts.at(-1)).toMatchObject({ state: "output-available", input: { questions: ["Days?"] }, output: { answers: { days: 3 } } });
	});

	it("a call the saved thread settled keeps its saved outcome", () => {
		const done = reply("a1", "Done", call("c1", "output-available", { output: "ok" }));
		const stale = reply("a1", "Done", call("c1", "approval-responded", { approval: { id: "p1", approved: false } }));
		const merged = mergeThread([user("u1"), done, user("u2"), reply("a2")], [user("u1"), stale, user("u2"), reply("a2"), user("u3")], "a2");
		expect(merged?.[1]).toEqual(done);
	});

	it("an earlier reply with a call the page never saw is a page that is behind", () => {
		const saved = [user("u1"), reply("a1", "a1", call("c1", "output-available", { output: "ok" })), user("u2"), reply("a2")];
		expect(mergeThread(saved, [user("u1"), reply("a1"), user("u2"), reply("a2"), user("u3")], "a2")).toBeUndefined();
	});

	it("a new message closes the calls that the stopped reply left open, those the page never saw too", () => {
		const saved = [user("u1"), reply("msg-r1", "Working", call("c1", "input-available"), call("c2", "input-available"))];
		const page = [user("u1"), reply("msg-r1", "Working", call("c1", "output-error", { errorText: "cut off" })), user("u2")];
		const merged = mergeThread(saved, page, "msg-r1");
		expect(ids(merged)).toEqual(["u1", "msg-r1", "u2"]);
		expect(merged?.[1]?.parts.slice(2).map((part) => ("state" in part ? part.state : part.type))).toEqual(["output-error", "output-error"]);
	});
});
