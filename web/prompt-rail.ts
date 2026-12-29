import type { UIMessage } from "ai";
import { Lexer, type Token, type Tokens } from "marked";

/** One mark on the rail: a message the person sent, and the reply it got. */
export interface RailItem {
	/** The person's message id: where a click on the mark scrolls to. */
	id: string;
	/** The ids of the turn's messages, the person's first: the mark is "in view" when any of them is. */
	turn: string[];
	/** The person's text. Raw: `previewText` makes it one line when the preview opens. */
	prompt: string;
	/** The reply's last text block, as Markdown, or "" while there is none. */
	reply: string;
}

/** A shorter chat fits on screen, so it gets no rail. */
export const RAIL_MIN_ITEMS = 3;
/** The space between two marks while the rail is shorter than its cap. */
export const RAIL_PITCH = 8;
/** Room the rail needs between the window's edge and the chat column (`hasRoom`). */
export const RAIL_GUTTER = 48;
/** The chat column (ChatView.vue): the rail sits in the space beside it. */
const COLUMN = 720;
/** The reply preview shows three lines: read no more of a long reply than that needs. */
const REPLY_PREVIEW_CHARS = 1_500;

const promptTextCache = new WeakMap<UIMessage, string>();
const replyTextCache = new WeakMap<UIMessage, string>();

/** The person's messages in order, each with the reply that followed it. */
export function railItems(messages: readonly UIMessage[]): RailItem[] {
	const items: RailItem[] = [];
	const lastIndex = messages.length - 1;
	for (let index = 0; index < messages.length; index++) {
		const message = messages[index]!;
		if (message.role === "user") {
			items.push({ id: message.id, turn: [message.id], prompt: cachedPromptText(message), reply: "" });
			continue;
		}
		const item = items.at(-1);
		if (!item) continue;
		item.turn.push(message.id);
		// Skip caching the final message in case it is actively streaming deltas in place.
		const reply = message.role === "assistant" ? (index < lastIndex ? cachedLastText(message) : lastText(message)) : "";
		if (reply) item.reply = reply;
	}
	return items;
}

function cachedPromptText(message: UIMessage) {
	const cached = promptTextCache.get(message);
	if (cached !== undefined) return cached;
	const text = promptText(message);
	promptTextCache.set(message, text);
	return text;
}

function cachedLastText(message: UIMessage) {
	const cached = replyTextCache.get(message);
	if (cached !== undefined) return cached;
	const text = lastText(message);
	replyTextCache.set(message, text);
	return text;
}

function promptText(message: UIMessage) {
	const text = message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
	if (text.trim()) return text;
	const files = message.parts.flatMap((part) => (part.type === "file" ? [part.filename ?? ""] : []));
	if (!files.length) return "";
	return files.every(Boolean) ? files.join(", ") : files.length === 1 ? "An attached file" : `${files.length} attached files`;
}

/** A reply's last block of text: the answer, after any "Let me look that up" before its steps. */
function lastText(message: UIMessage) {
	for (let index = message.parts.length - 1; index >= 0; index--) {
		const part = message.parts[index];
		if (part?.type === "text" && part.text.trim()) return part.text;
	}
	return "";
}

/** Text for one line of the preview: Markdown read as the reader sees it, spaces joined. */
export function previewText(markdown: string) {
	const text = tokensText(new Lexer().lex(markdown.slice(0, REPLY_PREVIEW_CHARS)));
	return text.replace(/\s+/g, " ").trim();
}

function tokensText(tokens: readonly Token[]): string {
	return tokens.map(tokenText).join("");
}

/** Blocks read as separate words; the text inside a block runs on. */
const BLOCKS = new Set(["heading", "paragraph", "blockquote", "list_item", "code"]);

function tokenText(token: Token): string {
	if (token.type === "list") return ` ${(token as Tokens.List).items.map(tokenText).join(" ")} `;
	if (token.type === "table") {
		const table = token as Tokens.Table;
		return ` ${[table.header, ...table.rows]
			.flat()
			.map((cell) => tokensText(cell.tokens))
			.join(" ")} `;
	}
	if (token.type === "image") return (token as Tokens.Image).text;
	if (token.type === "space" || token.type === "hr" || token.type === "br" || token.type === "html" || token.type === "def") return " ";
	const children = "tokens" in token ? token.tokens : undefined;
	const text = "text" in token ? String(token.text) : "";
	const inner = children?.length ? tokensText(children) : token.type === "codespan" || token.type === "code" ? text : decodeEntities(text);
	return BLOCKS.has(token.type) ? ` ${inner} ` : inner;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };

/** An entity written in prose reads as its character in the reply (marked keeps it); in code it shows as typed. */
function decodeEntities(text: string) {
	return text.replace(/&(amp|lt|gt|quot|#39);/g, (_, name: string) => ENTITIES[name] ?? "");
}

/** Where mark `index` of `count` sits on the rail, from the top, in percent. */
export function railTop(index: number, count: number) {
	return count < 2 ? 50 : (index / (count - 1)) * 100;
}

/** The mark nearest a pointer at `y` on a rail drawn from `top`, `height` tall. */
export function railIndex(input: { count: number; top: number; height: number; y: number }) {
	const { count, top, height, y } = input;
	if (count < 2 || height <= 0) return 0;
	const index = Math.round(((y - top) / height) * (count - 1));
	return Math.min(count - 1, Math.max(0, index));
}

/** The rail's height: one pitch per mark, capped to the chat area less some air. */
export function railHeight(count: number) {
	return `min(${Math.max(1, (count - 1) * RAIL_PITCH)}px, calc(100% - 8rem))`;
}

/** The space beside the chat column is wide enough for the rail. */
export function hasRoom(width: number) {
	return (width - COLUMN) / 2 >= RAIL_GUTTER;
}

/** How wide a mark draws, by its distance from the hovered one: a small fisheye. */
export function markScale(distance: number | null) {
	if (distance === 0) return "scale-x-100";
	if (distance === 1) return "scale-x-[0.667]";
	if (distance === 2) return "scale-x-[0.5]";
	return "scale-x-[0.417]";
}
