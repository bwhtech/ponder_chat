import { isRecord } from "../json";
import { goToSignIn, openSignInWindow } from "../connectors/sign-in";
import type { FrappeSignInMessage } from "./api";

/**
 * A sign-in to a Frappe site, in a popup, as a connector's (connectors/sign-in.ts): the popup
 * opens in the click, so it is not blocked, then goes to the site's sign-in page. The
 * callback page (server/frappe/routes.ts) answers on a BroadcastChannel and to its opener.
 * On a phone, or when the popup is blocked, the sign-in uses this tab and comes back to
 * /?dashboards=<site>.
 */
const CHANNEL = "ponder-frappe";

export { openSignInWindow };

/** Sends the popup to the site's sign-in, and waits for its answer. Undefined when the popup closed first. */
export function signIn(popup: Window | null, site: string, url: string): Promise<FrappeSignInMessage | undefined> {
	goToSignIn(popup, url);
	if (!popup) return new Promise(() => undefined);
	const channel = new BroadcastChannel(CHANNEL);
	return new Promise((resolve) => {
		const done = (message: FrappeSignInMessage | undefined) => {
			clearInterval(poll);
			channel.close();
			removeEventListener("message", onMessage);
			resolve(message);
		};
		const onMessage = (event: MessageEvent) => {
			if (event.origin && event.origin !== location.origin) return;
			const data: unknown = event.data;
			if (isSignInMessage(data) && (!data.site || data.site === site)) done(data);
		};
		// The callback page posts, then closes: one more look gives its answer time to arrive.
		let closedOnce = false;
		const poll = setInterval(() => {
			if (!popup.closed) return void (closedOnce = false);
			if (closedOnce) done(undefined);
			closedOnce = true;
		}, 500);
		channel.addEventListener("message", onMessage);
		addEventListener("message", onMessage);
	});
}

function isSignInMessage(value: unknown): value is FrappeSignInMessage {
	return (
		isRecord(value) &&
		value.type === "ponder:frappe-sign-in" &&
		typeof value.ok === "boolean" &&
		[value.site, value.error].every((field) => field === undefined || typeof field === "string")
	);
}
