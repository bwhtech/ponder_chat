import { tool, type ToolSet } from "ai";
import * as Schema from "effect/Schema";
import { z } from "zod";
import { CREATE_SCHEDULE, isTimeZone, LIST_SCHEDULES, SCHEDULE_NOTIFY, SCHEDULE_WEB_MODES } from "../../shared/schedules.ts";
import type { StepRequest } from "../workflow/tool-outcomes.ts";
import { Rule } from "./rule.ts";

export { CREATE_SCHEDULE, LIST_SCHEDULES };

/**
 * The chat's schedule tools: list_schedules reads the person's schedules, and
 * create_schedule saves a new one once the person approves the card (web/schedules/approval.ts).
 * Editing, pausing and deleting stay in Settings → Schedules for now.
 *
 * Made in the reply's steps, never its workflow code (reply-tools.ts). Both read or write
 * the database, so each call gives a StepRequest and runs in a step of its own
 * (tool-steps.ts, through steps.ts): a model call that runs again never creates a schedule twice.
 * The rule and the zone are checked here, before the person is asked, and again by Schedules.create.
 */

/** The section for the reply's instructions (reply-tools.ts). */
export const SCHEDULE_GUIDANCE = `You can set up a Schedule: a prompt that Ponder runs for the person at a set time or on a cadence, each run in a new chat of its own. Create one with ${CREATE_SCHEDULE} when the person asks for something to happen later or again, such as "every Monday at 9 AM, summarise…". Use ${LIST_SCHEDULES} to see their Schedules. Always call them Schedules.

A Schedule's prompt runs later in a new, empty chat, with none of this conversation: write it fully self-contained. Put in it everything the run needs (the topic, names, links, the format of the answer), and never refer to "the file above", "what we just discussed" or earlier messages. Leave out timezone to use the person's saved time zone; give one only when the person names a place or zone, and ask when you are not sure. By default a Schedule's email only says the run finished with a link to the chat; set includeReplyEmail to true only when the person asks to get the answer or message itself in the email. Before you create it, say in one sentence when it will run. The person approves it on a card before it is saved. To edit, pause or delete a Schedule, the person goes to Settings → Schedules.`;

const hour = z.number().int().min(0).max(23).describe("Hour, 0-23, in the Schedule's time zone.");
const minute = z.number().int().min(0).max(59).describe("Minute, 0-59.");
const until = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/, "until is a date such as 2026-12-18.")
	.optional()
	.describe(
		'The last day it runs, such as 2026-12-18, in the Schedule\'s time zone. Give it when the person asks for a period ("for 10 days", "until Friday"); leave out to never stop.',
	);
const isRule = Schema.is(Rule);

const ruleInput = z
	.discriminatedUnion("freq", [
		z.object({
			freq: z.literal("once"),
			runAt: z
				.string()
				.regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "runAt is a wall-clock time such as 2026-12-08T19:00.")
				.describe("Wall-clock date and time in the Schedule's time zone, such as 2026-12-08T19:00. In the future."),
		}),
		z.object({ freq: z.literal("hourly"), minute, until }),
		z.object({ freq: z.literal("daily"), hour, minute, until }),
		z.object({
			freq: z.literal("weekly"),
			byweekday: z.array(z.number().int().min(0).max(6)).min(1).max(7).describe("Days of the week: 0 is Sunday, 1 Monday … 6 Saturday."),
			hour,
			minute,
			until,
		}),
		z.object({
			freq: z.literal("monthly"),
			bymonthday: z.number().int().min(1).max(31).describe("Day of the month, 1-31. A day past the month's end runs on its last day."),
			hour,
			minute,
			until,
		}),
	])
	// The server's own rule, so a date that does not exist (30 February) is refused here too.
	.refine((rule) => isRule(rule), "That date does not exist.")
	.describe("When it runs, as wall-clock time in the Schedule's time zone.");

export const createScheduleInput = z.object({
	title: z.string().trim().min(1).max(120).describe('A short name for the Schedule, such as "Weekly AI digest".'),
	prompt: z.string().trim().min(1).max(8000).describe("The prompt each run sends, fully self-contained: it runs in a new chat with none of this conversation."),
	rule: ruleInput,
	timezone: z
		.string()
		.max(100)
		.refine(isTimeZone, "Give an IANA time zone, such as Asia/Kolkata or America/New_York.")
		.optional()
		.describe("IANA time zone, such as Asia/Kolkata. Leave out to use the person's saved time zone."),
	model: z.string().min(1).max(200).optional().describe("The model id for the runs. Leave out for Auto."),
	web: z.enum(SCHEDULE_WEB_MODES).optional().describe('"search" lets each run search the web; "off" by default. Deep research is not available for Schedules.'),
	workspaceId: z.string().max(100).optional().describe("A workspace id, for runs that use its Sources. Leave out for none."),
	notify: z.enum(SCHEDULE_NOTIFY).optional().describe("When to email the person about a run: every_run (default), failures_only or off."),
	includeReplyEmail: z
		.boolean()
		.optional()
		.describe(
			"Whether a finished run's email includes the reply text. False by default (the email only links to the chat). Set true only when the person asks for the answer or message itself in the email; applies only when notify is every_run.",
		),
});
export type CreateScheduleInput = z.infer<typeof createScheduleInput>;

const inItsStep = (stepRequest: StepRequest["stepRequest"]): StepRequest => ({ stepRequest });

/** list_schedules and create_schedule. The owner comes from the reply, never from the model (loop.ts). */
export function scheduleTools(): ToolSet {
	return {
		[LIST_SCHEDULES]: tool({
			description:
				"List the person's Schedules: each one's title, when it runs, its time zone, whether it is on or paused, its next run and how its latest run went. Also gives the person's saved time zone.",
			inputSchema: z.object({}),
			// No needsApproval, not even one that answers false: the reply loop would then take an approval for it (ToolCalls.canApprove).
			execute: async () => inItsStep({ tool: "list_schedules" }),
		}),
		[CREATE_SCHEDULE]: tool({
			description:
				'Create a Schedule: a self-contained prompt that Ponder runs for the person at a time or on a cadence, each run in a new chat. The person approves it on a card first. A repeat over a period ("every day for 10 days") is one Schedule with an end date, never one Schedule per day. Editing, pausing and deleting happen in Settings → Schedules.',
			inputSchema: createScheduleInput,
			needsApproval: () => true,
			execute: async (input) => inItsStep({ tool: "create_schedule", input }),
		}),
	};
}
