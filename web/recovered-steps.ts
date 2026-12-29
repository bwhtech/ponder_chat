import type { UIMessage } from "ai";
import { addressesIn, pageKey } from "../server/search/trusted-pages";

type WebStep = { state: string; input?: { url?: unknown }; output?: { error?: unknown } };

const stableCache = new WeakMap<UIMessage, { asked: UIMessage | undefined; result: UIMessage }>();

/**
 * A web search or page read that failed is left out of a reply once the reply goes on past
 * it (#74): the reply found its way round, and a list of what failed is noise. A page the
 * person named in their message stays, so they see it was not read when the answer comes
 * from elsewhere. A failure the reply ends on stays too.
 *
 * A Sources answer can take several attempts with different wording. Wait for the reply
 * to finish before showing a failure, and only show one if the last attempt failed.
 *
 * Non-streaming results are memoized by message reference so historical messages keep
 * stable object identities and preserve Vue's prop bailout on <MessageParts>.
 */
export function withoutRecoveredFailures(reply: UIMessage, asked: UIMessage | undefined, streaming = false): UIMessage {
	if (!streaming) {
		const cached = stableCache.get(reply);
		if (cached && cached.asked === asked) return cached.result;
	}
	const named = new Set(asked?.parts.flatMap((part) => (part.type === "text" ? addressesIn(part.text).map(pageKey) : [])));
	const last = reply.parts.findLastIndex((part) => part.type !== "step-start");
	const lastAsk = reply.parts.findLastIndex((part) => part.type === "tool-ask_sources");
	const parts = reply.parts.filter((part, index) => {
		if (part.type === "tool-ask_sources" && part.state === "output-error") return !streaming && index === lastAsk;
		return index >= last || !recoveredFailure(part, named);
	});
	const result = parts.length === reply.parts.length ? reply : { ...reply, parts };
	if (!streaming) stableCache.set(reply, { asked, result });
	return result;
}

function recoveredFailure(part: UIMessage["parts"][number], named: Set<string | null>) {
	if (part.type !== "tool-web_search" && part.type !== "tool-web_fetch") return false;
	const step = part as WebStep;
	if (step.state !== "output-error" && !(step.state === "output-available" && step.output?.error)) return false;
	return part.type === "tool-web_search" || typeof step.input?.url !== "string" || !named.has(pageKey(step.input.url));
}
