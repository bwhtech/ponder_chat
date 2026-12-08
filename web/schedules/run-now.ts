import { settings } from "../settings/state";
import { useThreads } from "../threads";
import { toast } from "../toasts";
import { loadSchedules, runSchedule, type ScheduleView } from "./api";

/**
 * Run now, from a schedule's row or its page: starts a run at once, in a new unread chat,
 * and says so with a link to the chat. A run that can't start says why: out of credits,
 * too many replies going, or what is gone (and Ponder paused the schedule). The list of
 * schedules and the chats load again either way, for the run's status and its chat.
 */
export async function runNow(schedule: ScheduleView) {
	const { open, refresh } = useThreads();
	try {
		const threadId = await runSchedule(schedule.id);
		toast.success(`Running “${schedule.title}”`, {
			description: "The answer opens in a new chat.",
			action: {
				label: "Open chat",
				onClick: () => {
					settings.open = false;
					void open(threadId);
				},
			},
		});
	} catch (error) {
		toast.error(error instanceof Error ? error.message : "The schedule could not run.");
	} finally {
		void refresh();
		void loadSchedules().catch(() => undefined);
	}
}
