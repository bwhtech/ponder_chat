import type { ToolLabel, ToolLabeler } from "frappe-ui-ai-elements";
import { reactive } from "vue";
import { CREATE_SCHEDULE, LIST_SCHEDULES, type ScheduleRule, type SchedulePreview } from "../../shared/schedules";
import { client, unwrap } from "../api";
import { browserTimezone } from "./api";

/**
 * The chat's schedule tools in a reply (server/schedules/tools.ts). list_schedules is a
 * line: "Checked your schedules". create_schedule waits on a card of its own
 * (CreateSchedulePart.vue), which asks in one line and says when the schedule runs.
 *
 * The zone the model left out comes from the server (POST /api/schedules/preview), as
 * create_schedule would work it out: the person's saved zone, else the app's. The card sends the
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
