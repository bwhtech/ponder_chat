import type { UIMessage } from "ai";
import { addressesIn, pageKey } from "../server/search/trusted-pages";
import { toolOfPart } from "./tool-lines";
import { webToolRegistry } from "./tools/builtins";

const stableCache = new WeakMap<UIMessage, { asked: UIMessage | undefined; revision: number; result: UIMessage }>();

/**
 * A web search or page read that failed is left out of a reply once the reply goes on past
 * it (#74): the reply found its way round, and a list of what failed is noise. A page the
 * person named in their message stays, so they see it was not read when the answer comes
 * from elsewhere. A failure the reply ends on stays too.
 *
 * A Sources answer can take several attempts with different wording. Wait for the reply
 * to finish before showing a failure, and only show one if the last attempt failed.
 *
 * Each Tool says which of its failures go (suppressRecoveredFailure, tools/builtins.ts).
 *
 * Non-streaming results are memoized by message reference so historical messages keep
 * stable object identities and preserve Vue's prop bailout on <MessageParts>.
 */
export function withoutRecoveredFailures(reply: UIMessage, asked: UIMessage | undefined, streaming = false): UIMessage {
	const { revision } = webToolRegistry.snapshot();
	if (!streaming) {
		const cached = stableCache.get(reply);
		if (cached && cached.asked === asked && cached.revision === revision) return cached.result;
	}
	const named = new Set(asked?.parts.flatMap((part) => (part.type === "text" ? addressesIn(part.text).map(pageKey) : [])));
	const last = reply.parts.findLastIndex((part) => part.type !== "step-start");
	const lastOfType = new Map(reply.parts.map((part, index) => [part.type, index]));
	const parts = reply.parts.filter((part, index) => {
		const suppress = toolOfPart(part)?.suppressRecoveredFailure;
		if (!suppress) return true;
		return !suppress(part, { named, streaming, endsReply: index >= last, lastCall: lastOfType.get(part.type) === index });
	});
	const result = parts.length === reply.parts.length ? reply : { ...reply, parts };
	if (!streaming) stableCache.set(reply, { asked, revision, result });
	return result;
}
