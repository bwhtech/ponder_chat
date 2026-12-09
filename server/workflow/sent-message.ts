import type { UIMessage } from "ai";
import { URL_PREFIX } from "../files.ts";

/**
 * What a person's new message may carry (replies.ts). The page sends files as links to
 * the person's uploads (files.ts); the server reads them into each model call
 * (file-context.ts). Any other link would make the server, or the AI SDK on it, fetch
 * whatever it points at on every call: a link to a huge file could take all its memory.
 */
export const MAX_FILES_PER_MESSAGE = 20;

const STORED_FILE = new RegExp(`^${URL_PREFIX}[A-Za-z0-9_-]+$`);

/** Why the message can't be sent, or undefined. The reason is plain text for the page. */
export function refusedMessage(message: UIMessage | undefined): string | undefined {
	if (message?.role !== "user") return undefined;
	const files = message.parts.filter((part) => part.type === "file");
	if (files.length > MAX_FILES_PER_MESSAGE) return `A message can have at most ${MAX_FILES_PER_MESSAGE} files.`;
	if (files.some((part) => !STORED_FILE.test(part.url))) return "Attach files from your device. Links to files elsewhere can't be attached.";
	return undefined;
}
