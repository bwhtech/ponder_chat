import type { ViewedFile } from "frappe-ui-ai-elements";
import { computed, nextTick, ref, shallowRef, type Ref } from "vue";
import type { ReplySources } from "../reply-sources";
import type { ThreadSummary } from "../threads";
import type { WorkspaceDocument } from "../workspaces/documents";

/**
 * The side panel at the right of the chat: one for the whole app. It shows a file (a PDF,
 * an image, a CSV), an artifact that a reply wrote (web/artifacts/), a workspace
 * document's Details (web/workspaces/DocumentDetails.vue), the page that an answer from
 * the workspace's documents cites (web/workspaces/SourcePage.vue), or everything a reply used
 * (ReplySourcesPanel.vue).
 */
export type { ViewedFile };

/** document: Markdown. slides: HTML sections. html: one web page that runs (web/artifacts/html.ts). */
export type ArtifactKind = "document" | "slides" | "html";

/** An artifact as the panel reads it. `writing` is true while the reply still streams it. */
export type Artifact = { id: string; kind: ArtifactKind; title: string; content: string; writing: boolean };

/**
 * A document's Details. `document` is the document as its row had it when Details opened;
 * `current` reads it from the workspace's list as that changes (a "Try again" on the row).
 * `onChanged` hands the row each change of status that Details see first.
 */
export type DocumentDetailsRequest = {
	workspaceId: string;
	document: WorkspaceDocument;
	current: () => WorkspaceDocument | undefined;
	onChanged: (document: WorkspaceDocument) => void;
};

/** A page of a workspace document that an answer cites, with the quote to mark on it. */
/** A Ready workspace document shown as its rendered pages (Word, Excel). */
export type DocumentPagesRequest = {
	workspaceId: string;
	documentId: string;
	name: string;
	mediaType: string;
	pages: number;
	downloadUrl: string;
};

/** A cited page, and each quote the answer takes from it. */
export type CitedPage = { workspaceId: string; sourceId: string; sourceName: string; page: number; quotes: string[] };

/**
 * A workspace's Sources list in the side panel (web/workspaces/SourcesPanel.vue): shows all
 * documents with search, status filters, and the live upload queue (Pending / Uploading / Failed).
 */
export type WorkspaceSourcesRequest = {
	workspaceId: string;
	workspaceName: string;
	editable: boolean;
	documents: () => readonly WorkspaceDocument[];
	onChanged: (documents: WorkspaceDocument[]) => void;
	onUpload: (files: File[]) => Promise<void>;
};

/**
 * A workspace's full Chats list in the side panel (web/workspaces/WorkspaceChatsPanel.vue):
 * searchable list of the person's own chats in this workspace.
 */
export type WorkspaceChatsRequest = {
	workspaceId: string;
	workspaceName: string;
	shared: boolean;
	chats: () => readonly ThreadSummary[];
	onOpen: (chatId: string) => void;
};

/** What one reply used, as its button had it (web/ReplySourcesButton.vue). */
export type ReplySourcesRequest = { messageId: string; sources: ReplySources; total: number; workspaceId: string | null };

export type PanelItem =
	| { type: "file"; key: string; file: ViewedFile }
	| { type: "document"; key: string; document: DocumentPagesRequest }
	| { type: "page"; key: string; page: CitedPage }
	| { type: "artifact"; key: string; artifact: Readonly<Ref<Artifact>> }
	| { type: "details"; key: string; details: DocumentDetailsRequest }
	| { type: "sources"; key: string; sources: WorkspaceSourcesRequest }
	| { type: "chats"; key: string; chats: WorkspaceChatsRequest }
	| { type: "reply-sources"; key: string; reply: ReplySourcesRequest };

const current = shallowRef<PanelItem | null>(null);
/** One-level return target when opening a file or Details from the Sources panel, or a cited page from a reply's sources. */
const backItem = shallowRef<Extract<PanelItem, { type: "sources" | "reply-sources" }> | null>(null);

/**
 * A Dashboard's chat drawer is open (DashboardChatDrawer.vue): what its chat opens (a file, an
 * artifact, a cited page) shows inside the drawer, over its chat, so the Dashboard stays in view.
 * The shell's side panel is not drawn meanwhile. Each item is the same as in the panel.
 */
export const panelInDrawer = ref(false);
// What had focus when the panel opened. On a phone the panel covers the page and takes focus;
// closing it gives focus back there.
let opener: HTMLElement | null = null;

/** `from` is where focus goes back on close, when that is not what has focus now, such as a menu's button. */
function show(item: PanelItem, from?: HTMLElement | null) {
	const list = listBehind(item);
	// A row's menu in the Sources list leaves with the list: focus goes back to what opened the list.
	if (from && !list) opener = from;
	else if (!current.value) opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
	if (list) {
		backItem.value = list;
	} else if (!opensFrom(backItem.value, item)) {
		backItem.value = null;
	}
	current.value = item;
}

/** The list on screen, when `item` is one of its rows' own. */
function listBehind(item: PanelItem) {
	const shown = current.value;
	return (shown?.type === "sources" || shown?.type === "reply-sources") && opensFrom(shown, item) ? shown : null;
}

function opensFrom(list: typeof backItem.value, item: PanelItem) {
	return list?.type === "reply-sources" ? item.type === "page" : item.type === "file" || item.type === "document" || item.type === "details";
}

/** What the panel shows, or null when it is closed. A computed, not readonly(): a deep proxy breaks the artifact's own computed. */
export const panelItem = computed(() => current.value);

/** Present when what shows was opened from a list in the panel: the workspace's Sources, or a reply's. */
export const panelBack = computed(() => backItem.value);

/** Returns to the list that what shows was opened from. */
export function returnToSources() {
	if (!backItem.value) return;
	current.value = backItem.value;
	backItem.value = null;
}

/** Opens the workspace's Sources browser and upload queue in the side panel. */
export function viewWorkspaceSources(sources: WorkspaceSourcesRequest, from?: HTMLElement | null) {
	show({ type: "sources", key: `sources:${sources.workspaceId}`, sources }, from);
}

/** Opens the workspace's searchable Chats list in the side panel. */
export function viewWorkspaceChats(chats: WorkspaceChatsRequest, from?: HTMLElement | null) {
	show({ type: "chats", key: `chats:${chats.workspaceId}`, chats }, from);
}

/** Everything a reply used, from the button under it. */
export function viewReplySources(reply: ReplySourcesRequest) {
	show({ type: "reply-sources", key: `reply-sources:${reply.messageId}`, reply });
}

export function viewFile(file: ViewedFile) {
	show({ type: "file", key: `file:${file.url}`, file });
}

/** A workspace document shown as its rendered pages (Word, Excel), from Sources or Details. */
export function viewDocumentPages(document: DocumentPagesRequest) {
	show({ type: "document", key: `document:${document.workspaceId}:${document.documentId}`, document });
}

/** The page a citation names, from the citation in the reply. */
export function viewCitedPage(page: CitedPage) {
	show({ type: "page", key: `page:${page.sourceId}:${page.page}:${page.quotes.join("\u0000")}`, page });
}

/** `key` names this version of the artifact, so its card in the chat can show that it is open. */
export function viewArtifact(key: string, artifact: Readonly<Ref<Artifact>>) {
	show({ type: "artifact", key, artifact });
}

/**
 * A document's Details, from its row's menu: `from` is the menu's button, as the menu item
 * that had focus is gone. The Details of another document take the panel's place.
 */
export function viewDocumentDetails(details: DocumentDetailsRequest, from: HTMLElement | null) {
	show({ type: "details", key: `details:${details.workspaceId}:${details.document.id}`, details }, from);
}

/**
 * Focus goes back to what opened the panel when it was lost with the panel (on the page, or
 * inside the panel), not when something else took it, such as a link that opened another chat.
 */
export function closePanel() {
	if (!current.value) return;
	current.value = null;
	backItem.value = null;
	const back = opener;
	opener = null;
	void nextTick(() => {
		const active = document.activeElement;
		const lost = !active || active === document.body || !active.isConnected || Boolean(active.closest("[data-slot=side-panel]"));
		if (lost && back?.isConnected) back.focus({ preventScroll: true });
	});
}

/** A file that is gone, such as a deleted document: returns to Sources if opened from there, else closes. */
export function closeFile(url: string) {
	if (current.value?.type !== "file" || current.value.file.url !== url) return;
	if (backItem.value) returnToSources();
	else closePanel();
}

/** A deleted document whose rendered pages were open: returns to Sources if opened from there, else closes. */
export function closeDocumentPages(documentId: string) {
	if (current.value?.type !== "document" || current.value.document.documentId !== documentId) return;
	if (backItem.value) returnToSources();
	else closePanel();
}

/** A deleted document: returns to Sources if opened from there, else closes. */
export function closeDocumentDetails(documentId: string) {
	if (current.value?.type !== "details" || current.value.details.document.id !== documentId) return;
	if (backItem.value) returnToSources();
	else closePanel();
}

/** PDFs, CSV and TSV files, text, Markdown and JSON, and the image types that browsers show. Other files open as a link. */
export function canView(mediaType: string, name = "") {
	return fileKind(mediaType, name) !== null;
}

export function fileKind(mediaType: string, name = ""): "pdf" | "image" | "table" | "text" | null {
	if (mediaType === "application/pdf" || /\.pdf$/i.test(name)) return "pdf";
	if (/^image\/(png|jpe?g|gif|webp|avif)$/.test(mediaType)) return "image";
	if (/^text\/(csv|tab-separated-values)$/.test(mediaType) || /\.(csv|tsv)$/i.test(name)) return "table";
	if (/^(text\/(plain|markdown)|application\/json)$/.test(mediaType) || /\.(txt|md|json)$/i.test(name)) return "text";
	return null;
}

/**
 * The chat's file viewer (frappe-ui-ai-elements' FileViewer, given in Shell.vue): a file the
 * panel can show opens there. Other files return false and open as a link.
 */
export function viewInPanel(file: ViewedFile) {
	if (!canView(file.mediaType, file.name)) return false;
	viewFile(file);
	return true;
}
