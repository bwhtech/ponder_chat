import { slideCount, standaloneDeck } from "../artifacts/slides";
import { count } from "../numbers";
import { ARTIFACT_LOOK, FILE_LOOK, officeLook, sourceLook } from "./look";
import { fileKind, type Artifact, type DocumentPagesRequest, type PanelItem, type ViewedFile } from "./panel";

/** What the panel's header shows for the item it holds: icon, title, a short detail and the download. */
export type PanelHeader = {
	title: string;
	/** The panel's name for screen readers: its title, or "Details of “notes.md”". */
	label: string;
	icon: string;
	ink: string;
	meta: string;
	copyLabel: string;
	download: { url: string; name: string } | null;
	/** Pages and slides sit on a gray ground; a document and a table on the page's own. */
	inset: boolean;
};

export function panelHeader(item: PanelItem | null, rows: number | null): PanelHeader {
	if (item?.type === "artifact") return artifactHeader(item.artifact.value);
	if (item?.type === "file") return fileHeader(item.file, rows);
	if (item?.type === "document") return documentHeader(item.document);
	if (item?.type === "details") return detailsHeader(item.details.document.name, item.details.document.mediaType);
	if (item?.type === "sources") return sourcesHeader(item.sources.workspaceName);
	if (item?.type === "chats") return chatsHeader(item.chats.workspaceName, item.chats.chats().length);
	if (item?.type === "reply-sources")
		return {
			title: "Sources of this reply",
			label: "Sources of this reply",
			icon: "lucide-globe",
			ink: "text-ink-gray-6",
			meta: count(item.reply.total),
			copyLabel: "",
			download: null,
			inset: false,
		};
	if (item?.type === "page")
		return {
			title: item.page.sourceName,
			label: `Page ${item.page.page} of “${item.page.sourceName}”`,
			...sourceLook(item.page.sourceName),
			meta: `Page ${item.page.page}`,
			copyLabel: "",
			download: null,
			inset: true,
		};
	return { title: "", label: "", icon: "", ink: "", meta: "", copyLabel: "", download: null, inset: false };
}

/** A workspace's Sources list in the side panel. The panel itself says how many there are. */
function sourcesHeader(workspaceName: string): PanelHeader {
	return {
		title: "Sources",
		label: workspaceName ? `Sources in “${workspaceName}”` : "Sources",
		icon: "lucide-files",
		ink: "text-ink-gray-6",
		meta: "",
		copyLabel: "",
		download: null,
		inset: false,
	};
}

/** A workspace's Chats list in the side panel. */
function chatsHeader(workspaceName: string, total: number): PanelHeader {
	return {
		title: "Your chats",
		label: workspaceName ? `Chats in “${workspaceName}”` : "Your chats",
		icon: "lucide-message-circle",
		ink: "text-ink-gray-6",
		meta: total > 0 ? total.toLocaleString() : "",
		copyLabel: "",
		download: null,
		inset: false,
	};
}

/** A workspace document's Details: its name and its file's icon, and "Details" beside them, so they are not taken for the file. */
function detailsHeader(name: string, mediaType: string): PanelHeader {
	return {
		title: name,
		label: `Details of “${name}”`,
		...(officeLook(name, mediaType) ?? FILE_LOOK[fileKind(mediaType, name) ?? "text"]),
		meta: "Details",
		copyLabel: "",
		download: null,
		inset: false,
	};
}

/** A workspace document shown as its rendered pages (Word, Excel), with its page count and original-file download. */
function documentHeader(document: DocumentPagesRequest): PanelHeader {
	return {
		title: document.name,
		label: document.name,
		...sourceLook(document.name, document.mediaType),
		meta: plural(document.pages, "page"),
		copyLabel: "",
		download: { url: document.downloadUrl, name: document.name },
		inset: true,
	};
}

/** For the card in the reply (artifacts/ArtifactPart.vue). */
export { ARTIFACT_LOOK };

function artifactHeader(artifact: Artifact): PanelHeader {
	const title = artifact.title || "Untitled";
	return {
		title,
		...ARTIFACT_LOOK[artifact.kind],
		// After the look, whose label is the kind's name ("Slides").
		label: title,
		meta: artifact.writing ? "Writing…" : artifactMeta(artifact),
		copyLabel: artifact.kind === "document" ? "Copy Markdown" : "Copy HTML",
		// Made only once the reply finished writing it, not on every streamed word.
		download: artifact.writing ? null : artifactFile(artifact, title),
		inset: artifact.kind === "slides",
	};
}

function artifactMeta(artifact: Artifact) {
	if (artifact.kind === "slides") return plural(slideCount(artifact.content), "slide");
	if (artifact.kind === "document") return plural(wordCount(artifact.content), "word");
	return "";
}

function artifactFile(artifact: Artifact, title: string) {
	const name = fileName(title);
	if (artifact.kind === "slides") return { url: dataUrl("text/html", standaloneDeck(artifact.content, title)), name: `${name}.html` };
	if (artifact.kind === "html") return { url: dataUrl("text/html", artifact.content), name: `${name}.html` };
	return { url: dataUrl("text/markdown", artifact.content), name: `${name}.md` };
}

function fileHeader(file: ViewedFile, rows: number | null): PanelHeader {
	const kind = fileKind(file.mediaType, file.name);
	return {
		title: file.name,
		label: file.name,
		...FILE_LOOK[kind ?? "image"],
		meta: kind === "table" && rows !== null ? plural(rows, "row") : "",
		copyLabel: "",
		download: { url: file.url, name: file.name },
		inset: kind === "pdf",
	};
}

function plural(total: number, noun: string) {
	return `${count(total)} ${noun}${total === 1 ? "" : "s"}`;
}

function wordCount(text: string) {
	return text.split(/\s+/).filter((word) => /\w/.test(word)).length;
}

/** A name a file system accepts, from the artifact's title. */
function fileName(title: string) {
	return (
		title
			.replace(/[\\/:*?"<>|]+/g, " ")
			.replace(/\s+/g, " ")
			.trim()
			.slice(0, 80) || "artifact"
	);
}

function dataUrl(type: string, text: string) {
	return `data:${type};charset=utf-8,${encodeURIComponent(text)}`;
}
