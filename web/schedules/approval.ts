import type { ToolLabel, ToolLabeler } from "frappe-ui-ai-elements";
import { reactive } from "vue";
import { approvalSummary, CREATE_SCHEDULE, creditText, describeRule, LIST_SCHEDULES, type ScheduleRule, type SchedulePreview } from "../../shared/schedules";
import { client, unwrap } from "../api";

/**
 * The chat's schedule tools in a reply (server/schedules/tools.ts). list_schedules is a
 * line: "Checked your schedules". create_schedule waits on an approval card that says,
 * in plain English, what the person approves: the cadence, the zone, the next run and
 * the credits it uses, with the title and the prompt under Show details.
 *
 * The zone the model left out and the next run come from the server
 * (POST /api/schedules/preview), as create_schedule would work them out: the person's
 * saved zone, else UTC. Until it answers, the card says "your saved time zone".
 */
type Part = Parameters<ToolLabeler>[1];
type CreateInput = { title?: unknown; prompt?: unknown; rule?: unknown; timezone?: unknown; web?: unknown; notify?: unknown; model?: unknown; workspaceId?: unknown };

const ICON = "lucide-calendar-clock";
const running = (part: Part) => part?.state === "input-streaming" || part?.state === "input-available";

/** Previews by rule and zone; undefined while one loads, null when it failed. Reactive, so the card redraws when one arrives. */
const previews = reactive(new Map<string, SchedulePreview | null | undefined>());

function previewOf(rule: ScheduleRule, timezone: string | undefined): SchedulePreview | null | undefined {
	const key = JSON.stringify([rule, timezone ?? null]);
	if (!previews.has(key)) {
		previews.set(key, undefined);
		unwrap(client.api.schedules.preview.$post({ json: { rule, ...(timezone && { timezone }) } })).then(
			({ preview }) => previews.set(key, preview),
			() => previews.set(key, null),
		);
	}
	return previews.get(key);
}

/** A rule as the model gave it: only its shape is looked at here; the server checked it before it asked. */
function ruleOf(value: unknown): ScheduleRule | undefined {
	if (typeof value !== "object" || value === null || !("freq" in value)) return undefined;
	const freq = (value as { freq: unknown }).freq;
	return ["once", "hourly", "daily", "weekly", "monthly"].includes(freq as string) ? (value as ScheduleRule) : undefined;
}

const text = (value: unknown) => (typeof value === "string" ? value : undefined);

/** The card's words before the preview arrives, or when it could not load. */
function roughSummary(rule: ScheduleRule, timezone: string | undefined) {
	return [describeRule(rule), timezone ? timezone.replaceAll("_", " ") : "Your saved time zone", creditText(rule)].join(" · ");
}

function createLabel(part: Part): ToolLabel {
	const input = (part?.input ?? {}) as CreateInput;
	const title = text(input.title)?.trim();
	if (part?.state === "output-available") return { title: title ? `Created the Schedule “${title}”` : "Created a Schedule", action: "write", icon: ICON };
	if (part?.state !== "approval-requested") return { title: running(part) ? "Creating a Schedule" : "Create a Schedule", action: "write", icon: ICON };
	const rule = ruleOf(input.rule);
	if (!rule) return { title: "Create a Schedule", question: "Create this Schedule? It uses your daily credits.", action: "write", icon: ICON };
	const timezone = text(input.timezone);
	const preview = previewOf(rule, timezone);
	const summary = preview ? approvalSummary(rule, preview) : roughSummary(rule, timezone);
	return {
		title: "Create a Schedule",
		question: `Create this Schedule? ${summary}.`,
		action: "write",
		icon: ICON,
		// What Show details lists, and the line under the question (the title).
		input: {
			title,
			prompt: text(input.prompt),
			runs: summary,
			web: text(input.web) === "search" ? "Searches the web" : "No web search",
			email: text(input.notify) ?? "every_run",
			...(text(input.model) && { model: input.model }),
			...(text(input.workspaceId) && { workspaceId: input.workspaceId }),
			change: "Edit, pause or delete it later in Settings → Schedules.",
		},
	};
}

/** The label of a schedule tool's step or approval card; undefined for any other tool. */
export function scheduleLabel(name: string, part: Part): ToolLabel | undefined {
	if (name === LIST_SCHEDULES) return { title: running(part) ? "Checking your schedules" : "Checked your schedules", action: "read", icon: ICON };
	if (name === CREATE_SCHEDULE) return createLabel(part);
	return undefined;
}
