import type { UIMessage } from "ai";
import { brandName } from "./brand";
import { isMessages, isRecord } from "./json";
import { toast } from "./toasts";
import { isAuto } from "../shared/auto-model";
import { modelName } from "./models";
import { CITATION_PART, type CitationPart } from "./cite/citations";

/**
 * A chat as a Markdown file, made in the browser from the saved thread: what the person
 * and Ponder wrote, with the model of each reply. Attached files and files that Python
 * made are listed by name; searches, pages read and Python code are summed up in a line
 * or a code block. Nothing is sent anywhere.
 */
export async function downloadThreadMarkdown(id: string, title: string) {
	try {
		const response = await fetch(`/api/threads/${encodeURIComponent(id)}`, { cache: "no-store" });
		if (!response.ok) throw new Error(String(response.status));
		const thread: unknown = await response.json();
		if (!isRecord(thread) || !isMessages(thread.messages)) throw new Error("Not a thread.");
		download(`${fileName(title)}.md`, threadMarkdown(title, thread.messages));
	} catch {
		toast.error("The chat could not be exported. Try again.");
	}
}

export function threadMarkdown(title: string, messages: UIMessage[]) {
	const sections = messages.map((message) => {
		const heading = message.role === "user" ? "## You" : `## ${brandName.value}${replyModel(message)}`;
		return [heading, ...message.parts.map(partMarkdown).filter(Boolean)].join("\n\n");
	});
	return `# ${title}\n\n${sections.join("\n\n---\n\n")}\n`;
}

/** A quote from an earlier reply, as a blockquote, with the person's comment under it. */
function citationMarkdown(citation: CitationPart["data"]): string {
	const quote = citation.text
		.trim()
		.split("\n")
		.map((line) => `> ${line}`)
		.join("\n");
	return citation.comment ? `${quote}\n\n${citation.comment}` : quote;
}

type Part = UIMessage["parts"][number];
type ToolPart = { type: string; state?: string; input?: Record<string, unknown>; output?: Record<string, unknown> };

function partMarkdown(part: Part): string {
	if (part.type === "text") return part.text.trim();
	if (part.type === "file") return `📎 ${part.filename ?? "Attached file"}`;
	if (part.type === CITATION_PART) return citationMarkdown((part as CitationPart).data);
	if (!part.type.startsWith("tool-")) return "";
	const tool = part as unknown as ToolPart;
	const name = part.type.slice("tool-".length);
	if (name === "web_search") return `> Searched the web for “${String(tool.input?.query ?? "")}”`;
	if (name === "web_fetch") return `> Read ${String(tool.output?.url ?? tool.input?.url ?? "a page")}`;
	if (name === "run_python") return pythonMarkdown(tool);
	if (name === "send_email" && tool.output?.sent === true) {
		const subject = String(tool.input?.subject ?? "").trim();
		const attachments = (tool.output?.attachments as { name?: string }[] | undefined) ?? [];
		const names = attachments.map((file) => file.name).filter((item): item is string => Boolean(item));
		return names.length ? `> Sent email “${subject}” (${names.join(", ")})` : `> Sent email “${subject}”`;
	}
	return "";
}

function pythonMarkdown(tool: ToolPart) {
	const code = String(tool.input?.code ?? "").trim();
	const files = (tool.output?.files as { name: string }[] | undefined) ?? [];
	return ["> Ran Python", code && "```python\n" + code + "\n```", files.length ? files.map((file) => `📎 ${file.name}`).join("\n") : ""].filter(Boolean).join("\n\n");
}

function replyModel(message: UIMessage) {
	const { model: id, answeredBy } = (message.metadata ?? {}) as { model?: string; answeredBy?: string };
	if (id && isAuto(id)) return answeredBy ? ` (${modelName(answeredBy) ?? answeredBy})` : "";
	return id ? ` (${modelName(id) ?? id})` : "";
}

function fileName(title: string) {
	return (
		title
			.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
			.replace(/\s+/g, " ")
			.trim()
			.slice(0, 80) || "Chat"
	);
}

function download(name: string, text: string) {
	const url = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
	const link = Object.assign(document.createElement("a"), { href: url, download: name });
	link.click();
	setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
