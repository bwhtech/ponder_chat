import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AUTO_MODEL_ID } from "../../shared/auto-model.ts";
import { describeRule, type ScheduleRule, type ScheduleRunStatus, type SchedulePreview } from "../../shared/schedules.ts";
import { Settings } from "../settings/Settings.ts";
import { nextRunFromNow } from "./rule.ts";
import { Schedules } from "./Schedules.ts";
import type { CreateScheduleInput } from "./tools.ts";

/**
 * What the chat's schedule tools do (tools.ts), each in its own step (steps.ts), as the
 * person whose reply it is. A Schedule made here has the same checks as one made in
 * Settings (Schedules.create): the rule, the zone, and the workspace the person can ask in.
 */

const MANAGE = "Edit, pause or delete Schedules in Settings → Schedules.";

/** What the model reads of a Schedule. */
export type ChatSchedule = {
	id: string;
	title: string;
	cadence: string;
	timezone: string;
	enabled: boolean;
	pausedReason: string | null;
	nextRunAt: string | null;
	lastRunAt: string | null;
	latestRunStatus: ScheduleRunStatus | null;
};

/** The zone a new Schedule runs in: the one the model gave, the person's saved zone, or the app's. */
const zoneFor = Effect.fn("Schedules.zoneFor")(function* (owner: string, given: string | undefined) {
	if (given) return { timezone: given, timezoneSource: "given" as const };
	const saved = yield* Schedules.use((schedules) => schedules.userTimezone(owner));
	if (Option.isSome(saved)) return { timezone: saved.value, timezoneSource: "saved" as const };
	return { timezone: (yield* Settings.use((settings) => settings.get)).timezone, timezoneSource: "fallback" as const };
});

/** What create_schedule would save, for its approval card: the zone and the next run. */
export const schedulePreview = Effect.fn("Schedules.preview")(function* (owner: string, input: { rule: ScheduleRule; timezone?: string }) {
	const zone = yield* zoneFor(owner, input.timezone);
	const next = yield* nextRunFromNow(input.rule, zone.timezone);
	return { ...zone, nextRunAt: Option.match(next, { onNone: () => null, onSome: (at) => DateTime.formatIso(at) }) } satisfies SchedulePreview;
});

/** list_schedules: the person's own Schedules, newest first, and their saved zone. */
export const listSchedulesForChat = Effect.fn("Schedules.listForChat")(function* (owner: string) {
	const schedules = yield* Schedules.use((service) => service.list(owner));
	const saved = yield* Schedules.use((service) => service.userTimezone(owner));
	return {
		schedules: schedules.map((schedule): ChatSchedule => ({
			id: schedule.id,
			title: schedule.title,
			cadence: describeRule(schedule.rule),
			timezone: schedule.timezone,
			enabled: schedule.enabled,
			pausedReason: schedule.pausedReason,
			nextRunAt: schedule.nextRunAt,
			lastRunAt: schedule.lastRunAt,
			latestRunStatus: schedule.lastRunStatus,
		})),
		timezone: Option.getOrNull(saved),
		manage: MANAGE,
	};
});

/** create_schedule, after the person approved it: saves the Schedule as the card showed it. */
export const createScheduleFromChat = Effect.fn("Schedules.createFromChat")(function* (owner: string, input: CreateScheduleInput) {
	const { timezone } = yield* zoneFor(owner, input.timezone);
	const notify = input.notify ?? "every_run";
	const schedule = yield* Schedules.use((service) =>
		service.create(owner, {
			title: input.title,
			prompt: input.prompt,
			rule: input.rule,
			timezone,
			model: input.model ?? AUTO_MODEL_ID,
			web: input.web ?? "off",
			workspaceId: input.workspaceId ?? null,
			notify,
			includeReplyEmail: notify === "every_run" && Boolean(input.includeReplyEmail),
		}),
	);
	return {
		id: schedule.id,
		title: schedule.title,
		cadence: describeRule(schedule.rule),
		timezone: schedule.timezone,
		nextRunAt: schedule.nextRunAt,
		includeReplyEmail: schedule.includeReplyEmail,
		manage: MANAGE,
	};
});
