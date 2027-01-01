/**
 * Polls one chain at a time: each poll is set after the answer to the last one. `stop` and
 * a new `start` end the chain at once, also while an answer is on its way, so that answer
 * can neither set another poll nor start a second chain beside the new one.
 *
 * Pauses while the tab is hidden (`document.hidden`) and catches up immediately when visible again.
 */
export class Poller {
	private chain = 0;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private paused = false;
	private listening = false;
	private readonly onVisibilityChange = () => {
		if (typeof document === "undefined") return;
		if (document.hidden) {
			if (this.timer !== undefined) {
				clearTimeout(this.timer);
				this.timer = undefined;
				this.paused = true;
			}
			return;
		}
		if (this.paused) {
			this.paused = false;
			this.schedule(this.chain, 0);
		}
	};

	/**
	 * `poll` gives the wait before the next poll, or null to stop. `current()` says whether
	 * its chain still runs: an answer that comes after a stop is not for the page any more.
	 */
	constructor(private readonly poll: (current: () => boolean) => Promise<number | null>) {}

	start(delay: number) {
		this.stop();
		if (typeof document !== "undefined" && !this.listening) {
			document.addEventListener("visibilitychange", this.onVisibilityChange);
			this.listening = true;
		}
		this.schedule(this.chain, delay);
	}

	stop() {
		this.chain++;
		clearTimeout(this.timer);
		this.timer = undefined;
		this.paused = false;
		if (this.listening && typeof document !== "undefined") {
			document.removeEventListener("visibilitychange", this.onVisibilityChange);
			this.listening = false;
		}
	}

	private schedule(chain: number, delay: number) {
		if (typeof document !== "undefined" && document.hidden) {
			this.paused = true;
			return;
		}
		const current = () => chain === this.chain;
		this.timer = setTimeout(() => {
			void this.tick(chain, current);
		}, delay);
	}

	private async tick(chain: number, current: () => boolean) {
		this.timer = undefined;
		if (!current()) return;
		if (typeof document !== "undefined" && document.hidden) {
			this.paused = true;
			return;
		}
		const next = await this.poll(current);
		if (current() && next !== null) this.schedule(chain, next);
	}
}
