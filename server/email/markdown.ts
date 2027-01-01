import { Lexer, type Token, type Tokens } from "marked";
import { ESPRESSO, escapeHtml, safeHref } from "./tokens.ts";

const MAX_REPLY_CODEPOINTS = 1600;
const MAX_REPLY_LINES = 24;
const MAX_REPLY_HTML_BYTES = 16_384;
const FALLBACK_PLAIN_CODEPOINTS = 400;

const L = ESPRESSO.light;
const F = ESPRESSO.font;
const R = ESPRESSO.radius;

export type MarkdownLimits = {
	maxCodePoints?: number;
	maxLines?: number;
	maxHtmlBytes?: number;
};

type RenderBudget = {
	remaining: number;
	truncated: boolean;
};

type RenderedBlock = {
	render: (isLast: boolean) => string;
};

/**
 * Renders assistant Markdown safely into email-safe inline HTML (`p`, `ul`, `ol`, `li`,
 * `strong`, `em`, `code`, `pre`, `h3`, `a`, `br`) using `marked.Lexer`. Raw HTML is always
 * escaped. Enforces code-point, line, and rendered-HTML byte budgets at complete token and
 * block boundaries so replies never leak cut delimiters or trigger Gmail's 102 KB clip.
 */
export function renderSafeMarkdown(markdown: string, limits?: MarkdownLimits): { html: string; truncated: boolean } {
	const maxCodePoints = limits?.maxCodePoints ?? MAX_REPLY_CODEPOINTS;
	const maxLines = limits?.maxLines ?? MAX_REPLY_LINES;
	const maxHtmlBytes = limits?.maxHtmlBytes ?? MAX_REPLY_HTML_BYTES;

	const cleaned = markdown.replaceAll("\0", "").replace(/\r\n/g, "\n").trim();
	if (cleaned === "") return { html: "", truncated: false };

	const rawLines = cleaned.split("\n");
	const lineTruncated = rawLines.length > maxLines;
	const capped = (lineTruncated ? rawLines.slice(0, maxLines) : rawLines).join("\n");
	// Normalize Unicode bullets and protect numeric `2**3` exponents from CommonMark `*` emphasis.
	const normalized = capped.replace(/^(\s*)•\s+/gm, "$1- ").replace(/(?<=\d)\*\*(?=\d)/g, "\\*\\*");
	const tokens = new Lexer({ gfm: true, breaks: true }).lex(normalized);

	const budget: RenderBudget = { remaining: maxCodePoints, truncated: lineTruncated || hasOpenCodeFence(capped) };
	return enforceByteBudget(renderBlocks(tokens, budget), tokens, budget.truncated, maxHtmlBytes);
}

function renderBlocks(tokens: readonly Token[], budget: RenderBudget): RenderedBlock[] {
	const blocks: RenderedBlock[] = [];
	for (const token of tokens) {
		if (budget.remaining <= 0) {
			if (token.type !== "space") budget.truncated = true;
			break;
		}
		const block = renderBlock(token, budget);
		if (block) blocks.push(block);
	}
	return blocks;
}

const BLOCK_RENDERERS: Readonly<Record<string, (token: Token, budget: RenderBudget) => RenderedBlock | null>> = {
	space: () => null,
	hr: () => null,
	code: (token, budget) => codeBlock(token as Tokens.Code, budget),
	heading: (token, budget) => headingBlock(token as Tokens.Heading, budget),
	list: (token, budget) => listBlock(token as Tokens.List, budget),
	paragraph: (token, budget) => paragraphBlock(renderInlineList((token as Tokens.Paragraph).tokens, budget, false)),
	blockquote: (token, budget) => paragraphBlock(renderInlineList((token as Tokens.Blockquote).tokens, budget, false)),
};

function renderBlock(token: Token, budget: RenderBudget): RenderedBlock | null {
	const handler = Object.hasOwn(BLOCK_RENDERERS, token.type) ? BLOCK_RENDERERS[token.type] : undefined;
	if (handler) return handler(token, budget);
	const raw = "raw" in token && typeof token.raw === "string" ? token.raw.trim() : "";
	if (raw === "") return null;
	return paragraphBlock(escapeHtml(takeText(raw, budget)).replace(/\n/g, "<br>"));
}

function codeBlock(code: Tokens.Code, budget: RenderBudget): RenderedBlock {
	const content = escapeHtml(takeText(code.text, budget));
	return {
		render: (isLast) =>
			`<pre class="e-code" style="margin:${isLast ? "0" : "0 0 10px 0"};padding:10px 12px;background-color:${L.surfaceBase};border:1px solid ${L.outlineGray2};border-radius:${R.sm};font-family:${F.mono};font-size:12.5px;line-height:18px;color:${L.inkGray9};white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere">${content}</pre>`,
	};
}

function headingBlock(heading: Tokens.Heading, budget: RenderBudget): RenderedBlock {
	const content = renderInlineList(heading.tokens, budget, false);
	return {
		render: (isLast) =>
			`<h3 class="e-heading e-reply-heading" style="margin:${isLast ? "0" : "0 0 8px 0"};font-family:${F.sans};font-size:15px;font-weight:600;line-height:22px;color:${L.inkGray9};word-break:break-word;overflow-wrap:anywhere">${content}</h3>`,
	};
}

function listBlock(list: Tokens.List, budget: RenderBudget): RenderedBlock {
	const items: string[] = [];
	for (const item of list.items) {
		if (budget.remaining <= 0) {
			budget.truncated = true;
			break;
		}
		items.push(`<li style="margin:0 0 4px 0;word-break:break-word;overflow-wrap:anywhere">${renderListItem(item, budget)}</li>`);
	}
	const listHtml = items.join("");
	if (list.ordered) {
		const startAttr = typeof list.start === "number" && list.start > 1 ? ` start="${list.start}"` : "";
		return {
			render: (isLast) =>
				`<ol${startAttr} class="e-text" style="margin:${isLast ? "0" : "0 0 10px 0"};padding:0 0 0 20px;font-family:${F.sans};font-size:14px;line-height:21px;color:${L.inkGray8};word-break:break-word;overflow-wrap:anywhere">${listHtml}</ol>`,
		};
	}
	return {
		render: (isLast) =>
			`<ul class="e-text" style="margin:${isLast ? "0" : "0 0 10px 0"};padding:0 0 0 18px;font-family:${F.sans};font-size:14px;line-height:21px;color:${L.inkGray8};word-break:break-word;overflow-wrap:anywhere">${listHtml}</ul>`,
	};
}

function paragraphBlock(html: string): RenderedBlock {
	return {
		render: (isLast) =>
			`<p class="e-text" style="margin:${isLast ? "0" : "0 0 10px 0"};font-family:${F.sans};font-size:14px;line-height:21px;color:${L.inkGray8};word-break:break-word;overflow-wrap:anywhere">${html}</p>`,
	};
}

function renderListItem(item: Tokens.ListItem, budget: RenderBudget): string {
	const parts: string[] = [];
	for (const child of item.tokens) {
		if (budget.remaining <= 0) {
			budget.truncated = true;
			break;
		}
		const children = childTokensOf(child);
		parts.push(children ? renderInlineList(children, budget, false) : renderInline(child, budget, false));
	}
	return parts.join("<br>");
}

function renderInlineList(tokens: readonly Token[], budget: RenderBudget, inheritColor: boolean): string {
	let out = "";
	for (const token of tokens) {
		if (budget.remaining <= 0) {
			budget.truncated = true;
			break;
		}
		out += renderInline(token, budget, inheritColor);
	}
	return out;
}

const INLINE_RENDERERS: Readonly<Record<string, (token: Token, budget: RenderBudget, inheritColor: boolean) => string>> = {
	codespan: (token, budget) => renderCodespan(token as Tokens.Codespan, budget),
	strong: (token, budget, inheritColor) => {
		const inner = renderInlineList((token as Tokens.Strong).tokens, budget, inheritColor);
		const attr = inheritColor ? `style="font-weight:600;color:inherit"` : `class="e-strong" style="font-weight:600;color:${L.inkGray9}"`;
		return inner === "" ? "" : `<strong ${attr}>${inner}</strong>`;
	},
	em: (token, budget, inheritColor) => {
		const inner = renderInlineList((token as Tokens.Em).tokens, budget, inheritColor);
		return inner === "" ? "" : `<em>${inner}</em>`;
	},
	link: (token, budget) => renderLink(token as Tokens.Link, budget),
	br: () => "<br>",
	escape: (token, budget) => escapeHtml(takeText((token as Tokens.Escape).text, budget)),
	html: (token, budget) => escapeHtml(takeText(token.raw, budget)),
	text: (token, budget, inheritColor) => {
		const textToken = token as Tokens.Text;
		if (textToken.tokens && textToken.tokens.length > 0) return renderInlineList(textToken.tokens, budget, inheritColor);
		return escapeHtml(takeText(textToken.text, budget)).replace(/\n/g, "<br>");
	},
};

function renderInline(token: Token, budget: RenderBudget, inheritColor: boolean): string {
	const handler = Object.hasOwn(INLINE_RENDERERS, token.type) ? INLINE_RENDERERS[token.type] : undefined;
	if (handler) return handler(token, budget, inheritColor);
	const text = "text" in token && typeof token.text === "string" ? token.text : token.raw;
	return escapeHtml(takeText(text, budget));
}

function renderCodespan(code: Tokens.Codespan, budget: RenderBudget): string {
	const rawLen = codePointLength(code.raw);
	const text = rawLen > budget.remaining ? takeText(code.text, budget) : consumeAndReturn(code.text, rawLen, budget);
	return `<code class="e-code" style="font-family:${F.mono};font-size:12.5px;background-color:${L.surfaceBase};border:1px solid ${L.outlineGray2};border-radius:4px;padding:1px 5px;color:${L.inkGray9};word-break:break-word;overflow-wrap:anywhere">${escapeHtml(text)}</code>`;
}

function renderLink(link: Tokens.Link, budget: RenderBudget): string {
	const rawLen = codePointLength(link.raw);
	if (rawLen > budget.remaining) {
		budget.truncated = true;
		const labelHtml = renderInlineList(link.tokens, budget, false);
		budget.remaining = 0;
		return labelHtml;
	}
	const href = safeHref(link.href);
	const extraRaw = Math.max(0, rawLen - codePointLength(link.text));
	budget.remaining = Math.max(0, budget.remaining - extraRaw);
	const labelHtml = renderInlineList(link.tokens, budget, href !== "#");
	if (href === "#") return labelHtml;
	return `<a class="e-link" href="${href}" target="_blank" rel="noopener noreferrer" style="color:${L.inkBlue7};text-decoration:underline;word-break:break-word;overflow-wrap:anywhere">${labelHtml}</a>`;
}

function enforceByteBudget(blocks: readonly RenderedBlock[], tokens: readonly Token[], wasTruncated: boolean, maxHtmlBytes: number): { html: string; truncated: boolean } {
	const accepted: RenderedBlock[] = [];
	let truncated = wasTruncated;
	let byteTotal = 0;
	for (const block of blocks) {
		const blockBytes = Buffer.byteLength(block.render(false), "utf8");
		if (accepted.length > 0 && byteTotal + blockBytes > maxHtmlBytes) {
			truncated = true;
			break;
		}
		accepted.push(block);
		byteTotal += blockBytes;
		if (byteTotal > maxHtmlBytes) {
			const fallbackText = sliceCodePoints(tokensToPlainText(tokens).trim(), FALLBACK_PLAIN_CODEPOINTS).text;
			return {
				html: `<p class="e-text" style="margin:0;font-family:${F.sans};font-size:14px;line-height:21px;color:${L.inkGray8};word-break:break-word;overflow-wrap:anywhere">${escapeHtml(fallbackText).replace(/\n/g, "<br>")}…</p>`,
				truncated: true,
			};
		}
	}
	return { html: accepted.map((block, idx) => block.render(idx === accepted.length - 1)).join(""), truncated };
}

function tokensToPlainText(tokens: readonly Token[]): string {
	return tokens.map(tokenToPlainText).join("");
}

function tokenToPlainText(token: Token): string {
	if (token.type === "space" || token.type === "br") return "\n";
	if (token.type === "list") return (token as Tokens.List).items.map((item) => `${tokensToPlainText(item.tokens)}\n`).join("");
	if (token.type === "html") return token.raw;
	if (token.type === "codespan" || token.type === "code" || token.type === "escape") {
		return (token as Tokens.Codespan | Tokens.Code | Tokens.Escape).text;
	}
	const children = childTokensOf(token);
	if (children) return tokensToPlainText(children);
	return "text" in token && typeof token.text === "string" ? token.text : token.raw;
}

function childTokensOf(token: Token): readonly Token[] | undefined {
	if (!("tokens" in token) || !Array.isArray(token.tokens) || token.tokens.length === 0) return undefined;
	return token.tokens;
}

function hasOpenCodeFence(text: string): boolean {
	let open = false;
	for (const line of text.split("\n")) {
		if (line.trimStart().startsWith("```")) open = !open;
	}
	return open;
}

function codePointLength(text: string): number {
	return Array.from(text).length;
}

function consumeAndReturn(text: string, amount: number, budget: RenderBudget): string {
	budget.remaining = Math.max(0, budget.remaining - amount);
	return text;
}

function takeText(text: string, budget: RenderBudget): string {
	const sliced = sliceCodePoints(text, budget.remaining);
	if (sliced.truncated) {
		budget.remaining = 0;
		budget.truncated = true;
	} else {
		budget.remaining -= sliced.consumed;
	}
	return sliced.text;
}

/** Truncates text at a Unicode code-point and whitespace boundary so surrogate pairs and words are not split. */
function sliceCodePoints(text: string, maxCodePoints: number): { text: string; truncated: boolean; consumed: number } {
	const cps = Array.from(text);
	if (cps.length <= maxCodePoints) return { text, truncated: false, consumed: cps.length };
	let end = Math.max(0, maxCodePoints);
	const minEnd = Math.floor(end * 0.75);
	while (end > minEnd && !/\s/.test(cps[end - 1] ?? "")) end--;
	return { text: cps.slice(0, end).join("").trimEnd(), truncated: true, consumed: maxCodePoints };
}
