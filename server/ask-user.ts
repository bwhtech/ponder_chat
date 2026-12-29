import { tool, type ToolSet } from "ai";
import { z } from "zod";
import { ASK_USER } from "../shared/ask-user.ts";

/**
 * ask_user: the model asks the person up to four questions on a card in the reply, and the
 * reply ends there (workflow/loop.ts). The card is frappe-ui-ai-elements' ToolQuestionnaire,
 * which reads this input. The page sends the answers as the call's output, and the next run
 * carries on the same message (workflow/replies.ts), as after an approval.
 *
 * It has no `execute`: only the person can answer it. A Schedule's run does not get it, as
 * nobody is there (workflow/reply-tools.ts). An address in an answer is not one the person
 * gave web_fetch: search/trusted-pages.ts reads their messages only.
 */
const option = z.object({
	value: z.string().trim().min(1).max(80).describe("A short id for the option, which you get back when they pick it."),
	label: z.string().trim().min(1).max(80),
	description: z.string().trim().max(160).optional().describe("What picking it means, when the label does not say."),
});

const question = z
	.object({
		id: z.string().trim().min(1).max(40).describe("Unique in this call. Names the answer."),
		header: z.string().trim().max(24).optional().describe('One or two words for the step, such as "Budget".'),
		question: z.string().trim().min(1).max(240),
		description: z.string().trim().max(240).optional(),
		kind: z.enum(["single", "multiple", "text", "number", "date", "boolean"]).describe("single and multiple need options."),
		options: z.array(option).min(2).max(8).optional().describe("The option you recommend goes first."),
		allowOther: z.boolean().optional().describe("Lets the person write an answer of their own beside the options."),
		required: z.boolean().optional().describe("True by default. False lets the person skip it."),
		placeholder: z.string().trim().max(80).optional(),
	})
	.refine(({ kind, options }) => (kind !== "single" && kind !== "multiple") || options, "A single or multiple question needs options.")
	.refine(({ options }) => !options || new Set(options.map(({ value }) => value)).size === options.length, "Each option needs a value of its own.");

export const askUserInput = z.object({
	title: z.string().trim().max(80).optional().describe("What the questions are for, in a few words."),
	questions: z
		.array(question)
		.min(1)
		.max(4)
		.refine((questions) => new Set(questions.map(({ id }) => id)).size === questions.length, "Each question needs an id of its own."),
});

const DESCRIPTION =
	"Ask the person up to four short questions on a card, when their answer would change what you do and you cannot find it in the chat or with your other tools. " +
	"The reply stops there, and goes on with their answers. A null answer means they skipped that question. " +
	"Never ask for a password, a key, a code or a card number.";

/** The section for the reply's instructions (workflow/reply-tools.ts). */
export const ASK_USER_GUIDANCE = `When a request can mean clearly different things and the wrong guess would waste the person's time, ask with ${ASK_USER} before you start, not in text. Ask only what changes the result, in one call, and put the option you recommend first. Do not ask what you can find out, or whether to go on: for small gaps, choose a sensible default and say what you assumed.`;

export function askUserTools(): ToolSet {
	return { [ASK_USER]: tool({ description: DESCRIPTION, inputSchema: askUserInput }) };
}
