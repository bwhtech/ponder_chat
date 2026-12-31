import { isAuto } from "../../shared/auto-model";
import { cadenceText, CREATE_SCHEDULE, describeRule, LIST_SCHEDULES } from "../../shared/schedules";
import { openSettings } from "../settings/state";
import type { ApprovalCardSpec, ApprovalRenderContext, WebTool } from "../tools/registry";
import { browserTimezone, savedTimezone } from "./api";
import { createTitle, listTitle, previewOf, ruleOf, SCHEDULE_ICON, textOf } from "./approval";

/**
 * How the schedule tools (server/schedules/tools.ts) show in a reply. create_schedule's card
 * says when the schedule runs and what it does beyond a plain one, and once it is saved its
 * line opens it in Settings.
 */
type Input = Record<string, unknown>;

const previewFor = (input: Input) => {
	const rule = ruleOf(input.rule);
	return rule && previewOf(rule, textOf(input.timezone));
};

/** The time of a one-time schedule is already behind us: the server would save a schedule that never runs. */
const passed = (input: Input) => (previewFor(input)?.nextRunAt === null ? "That time has passed. Ask for a later one." : undefined);

function when(input: Input): string {
	const rule = ruleOf(input.rule);
	if (!rule) return "";
	// The zone only when it is not the person's own, as in the list.
	const zone = previewFor(input)?.timezone ?? textOf(input.timezone);
	return zone && zone !== (savedTimezone.value ?? browserTimezone()) ? cadenceText(rule, zone) : describeRule(rule);
}

/** What the schedule does that a plain one does not: nothing to read when it is all defaults. */
function options(input: Input, { modelName, workspaceName }: ApprovalRenderContext): string[] {
	const workspace = workspaceName(input.workspaceId);
	const model = textOf(input.model);
	return [
		input.web === "search" && "Searches the web",
		workspace && `Runs in “${workspace}”`,
		model && model !== "auto" && !isAuto(model) && modelName(model),
		input.notify === "failures_only" && "Emails when a run needs you",
		input.notify === "off" && "No emails",
		input.includeReplyEmail === true && (input.notify === undefined || input.notify === "every_run") && "Includes the answer in the email",
	].filter((option): option is string => Boolean(option));
}

const card: ApprovalCardSpec = {
	icon: SCHEDULE_ICON,
	question: (input) => {
		const title = textOf(input.title);
		return title ? `Create the schedule “${title}”?` : "Create this schedule?";
	},
	settledTitle: createTitle,
	subtitle: when,
	meta: options,
	blockedReason: passed,
	details: (input) => {
		const markdown = textOf(input.prompt);
		return markdown ? { showLabel: "Show prompt", hideLabel: "Hide prompt", markdown } : undefined;
	},
	settledDetail: (part) => {
		const input = (part.input ?? {}) as Input;
		return passed(input) ?? when(input);
	},
	resultAction: ({ id }) => (typeof id === "string" ? { label: "Open schedule", onClick: () => openSettings("schedules", id) } : undefined),
	slots: { subtitle: "schedule-when", meta: "schedule-options", details: "schedule-prompt" },
};

export const scheduleTools: readonly WebTool[] = [
	{ name: LIST_SCHEDULES, display: "folding", label: (part) => ({ title: listTitle(part), action: "read", icon: SCHEDULE_ICON }) },
	{ name: CREATE_SCHEDULE, display: "standing", approvalCard: card, label: (part) => ({ title: createTitle(part), action: "write", icon: SCHEDULE_ICON }) },
];
