import { ref } from "vue";
import type { ScheduleNotify, ScheduleRule, ScheduleRunView, ScheduleView, ScheduleWeb } from "../../shared/schedules";
import { client, unwrap } from "../api";

/**
 * The person's schedules (server/schedules/), for Settings → Schedules: the list, the
 * zone the person's browser first gave (their default for a new one), and the changes.
 * Each change answers the schedule as the server now has it, with its next run.
 */
export type { ScheduleRule, ScheduleRunView, ScheduleView } from "../../shared/schedules";

export type ScheduleInput = {
	title: string;
	prompt: string;
	model: string;
	web: ScheduleWeb;
	workspaceId: string | null;
	rule: ScheduleRule;
	timezone: string;
	notify: ScheduleNotify;
	includeReplyEmail: boolean;
};

/** Undefined until loaded. */
export const schedules = ref<ScheduleView[] | undefined>();
/** Why the newest load failed. Empty while it loads and once it loads. */
export const schedulesError = ref("");
/** The person's saved zone; null before their first schedule. */
export const savedTimezone = ref<string | null>(null);

const api = client.api.schedules;
const one = (id: string) => ({ param: { id } });

/**
 * Zones that browsers still call by an old name (ICU's list), under the name people know:
 * a person in India reads "Asia/Kolkata", not "Asia/Calcutta". Both are the same zone, and
 * the server takes either (shared/schedules.ts, isTimeZone).
 */
const RENAMED: Record<string, string> = {
	"Asia/Calcutta": "Asia/Kolkata",
	"Asia/Katmandu": "Asia/Kathmandu",
	"Asia/Rangoon": "Asia/Yangon",
	"Asia/Saigon": "Asia/Ho_Chi_Minh",
	"Europe/Kiev": "Europe/Kyiv",
	"America/Buenos_Aires": "America/Argentina/Buenos_Aires",
};
const known = (zone: string) => RENAMED[zone] ?? zone;

/** This browser's IANA zone, such as "Asia/Kolkata". */
export const browserTimezone = () => known(Intl.DateTimeFormat().resolvedOptions().timeZone);

/** The zones to pick from: this runtime's own list, with the ones already in use added. */
export function timezoneOptions(...inUse: (string | null | undefined)[]) {
	const zones = new Set<string>(Intl.supportedValuesOf("timeZone").map(known));
	for (const zone of inUse) if (zone) zones.add(zone);
	return [...zones].sort().map((zone) => ({ label: zone.replaceAll("_", " "), value: zone }));
}

let newestLoad = 0;
export async function loadSchedules() {
	const load = ++newestLoad;
	schedulesError.value = "";
	try {
		const answer = await unwrap(api.$get(), "Your schedules could not load.");
		if (load !== newestLoad) return;
		schedules.value = answer.schedules;
		savedTimezone.value = answer.timezone;
	} catch (error) {
		if (load === newestLoad) schedulesError.value = error instanceof Error ? error.message : "Your schedules could not load.";
		throw error;
	}
}

/** Puts a changed schedule in the list, or adds it first. */
function keep(schedule: ScheduleView) {
	const list = schedules.value ?? [];
	schedules.value = list.some((each) => each.id === schedule.id) ? list.map((each) => (each.id === schedule.id ? schedule : each)) : [schedule, ...list];
	savedTimezone.value ??= browserTimezone();
	return schedule;
}

export async function createSchedule(input: ScheduleInput) {
	return keep((await unwrap(api.$post({ json: { ...input, browserTimezone: browserTimezone() } }))).schedule);
}

export async function updateSchedule(id: string, changes: Partial<ScheduleInput> & { enabled?: boolean }) {
	return keep((await unwrap(api[":id"].$patch({ ...one(id), json: { ...changes, browserTimezone: browserTimezone() } }))).schedule);
}

export async function deleteSchedule(id: string) {
	await unwrap(api[":id"].$delete(one(id)));
	schedules.value = schedules.value?.filter((each) => each.id !== id);
}

/** The runs a page of a schedule's history has. */
export const RUNS_PAGE = 20;

/**
 * A page of the schedule's runs, newest first, from `offset`; `nextOffset` is null on the
 * last page. The schedule comes with it, as the server now has it, and goes in the list.
 */
export async function loadScheduleRuns(id: string, offset = 0) {
	const answer = await unwrap(api[":id"].$get({ ...one(id), query: { limit: String(RUNS_PAGE), offset: String(offset) } }), "The runs could not load.");
	keep(answer.schedule);
	return { runs: answer.runs, nextOffset: answer.nextOffset };
}

/** Run now: the run starts at once, in a new chat, whose id this gives. Fails saying why it could not start. */
export async function runSchedule(id: string) {
	return (await unwrap(api[":id"].run.$post(one(id)), "The schedule could not run.")).run.threadId;
}

/** A schedule whose latest run has not settled yet. Settings loads the list again until it does (SettingsModal.vue). */
export const isRunning = (schedule: ScheduleView) => schedule.lastRunStatus === "claimed" || schedule.lastRunStatus === "started";
/** How often Settings loads the list again while a run goes. */
export const RUNNING_POLL_MS = 2000;

/** A schedule that needs the person: Ponder paused it, or a run waits for an approval. For the dot on the tab. */
export const needsAttention = (schedule: ScheduleView) => (!schedule.enabled && Boolean(schedule.pausedReason)) || schedule.lastRunStatus === "needs_approval";
