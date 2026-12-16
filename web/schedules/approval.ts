import type { UIMessage } from "ai";
import type { ToolLabel, ToolLabeler } from "frappe-ui-ai-elements";
import { inject, provide, reactive, type InjectionKey } from "vue";
import { CREATE_SCHEDULE, LIST_SCHEDULES, type ScheduleRule, type SchedulePreview } from "../../shared/schedules";
import { client, unwrap } from "../api";
import { browserTimezone } from "./api";

/**
 * The chat's schedule tools in a reply (server/schedules/tools.ts). list_schedules is a
 * line: "Checked your schedules". create_schedule waits on a card of its own
 * (CreateSchedulePart.vue), which asks in one line and says when the schedule runs.
 *
 * The zone the model left out comes from the server (POST /api/schedules/preview), as
 * create_schedule would work it out: the person's saved zone, else UTC. The card sends the
 * browser's zone, which the server keeps as the person's when they have none yet.
 */
type Part = Parameters<ToolLabeler>[1];

export const SCHEDULE_ICON = "lucide-calendar-clock";
const running = (part: Part) => part?.state === "input-streaming" || part?.state === "input-available";

/** Previews by rule and zone; undefined while one loads, null when it failed. Reactive, so the card redraws when one arrives. */
const previews = reactive(new Map<string, SchedulePreview | null | undefined>());

export function previewOf(rule: ScheduleRule, timezone: string | undefined): SchedulePreview | null | undefined {
	const key = JSON.stringify([rule, timezone ?? null]);
	if (!previews.has(key)) {
		previews.set(key, undefined);
		unwrap(client.api.schedules.preview.$post({ json: { rule, ...(timezone && { timezone }), browserTimezone: browserTimezone() } })).then(
			({ preview }) => previews.set(key, preview),
			() => previews.set(key, null),
		);
	}
	return previews.get(key);
}

/** A rule as the model gave it: only its shape is looked at here; the server checked it before it asked. */
export function ruleOf(value: unknown): ScheduleRule | undefined {
	if (typeof value !== "object" || value === null || !("freq" in value)) return undefined;
	const freq = (value as { freq: unknown }).freq;
	return ["once", "hourly", "daily", "weekly", "monthly"].includes(freq as string) ? (value as ScheduleRule) : undefined;
}

export const textOf = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);

/** The step line of create_schedule, by where the call stands: "Created the schedule “Tea facts”". */
export function createTitle(part: Part): string {
	const title = textOf((part?.input as { title?: unknown } | undefined)?.title);
	const named = title ? `the schedule “${title}”` : "a schedule";
	if (part?.state === "output-available") return `Created ${named}`;
	if (part?.state === "output-denied" || (part?.state === "approval-responded" && part.approval.approved === false)) return `Did not create ${named}`;
	if (part?.state === "output-error") return `Could not create ${named}`;
	return `Creating ${named}`;
}

/** The label of a schedule tool's step; undefined for any other tool. */
export function scheduleLabel(name: string, part: Part): ToolLabel | undefined {
	if (name === LIST_SCHEDULES) return { title: running(part) ? "Checking your schedules" : "Checked your schedules", action: "read", icon: SCHEDULE_ICON };
	if (name === CREATE_SCHEDULE) return { title: createTitle(part), action: "write", icon: SCHEDULE_ICON };
	return undefined;
}

/**
 * frappe-ui-ai-elements draws every waiting approval as its own card, with a standing
 * line and the call's JSON, before it asks the app's renderers. A part marked as answered
 * automatically goes to the renderer, so create_schedule's card is CreateSchedulePart.vue.
 * Only the copy that is drawn is marked: the chat's own messages keep the approval as it is.
 */
export function withScheduleCards(message: UIMessage): UIMessage {
	const waits = (part: UIMessage["parts"][number]) => part.type === `tool-${CREATE_SCHEDULE}` && part.state === "approval-requested";
	if (!message.parts.some(waits)) return message;
	return {
		...message,
		parts: message.parts.map((part) => (part.type === `tool-${CREATE_SCHEDULE}` && part.state === "approval-requested" ? { ...part, approval: { ...part.approval, isAutomatic: true } } : part)),
	};
}

/** Answers an approval from a card the app draws itself (ChatView.vue gives it, through ToolContext.vue). */
export type AnswerApproval = (approvalId: string, approved: boolean) => void;
const ANSWER: InjectionKey<AnswerApproval> = Symbol("answer-approval");
export const provideAnswerApproval = (answer: AnswerApproval) => provide(ANSWER, answer);
export const useAnswerApproval = () => inject(ANSWER, () => undefined);
