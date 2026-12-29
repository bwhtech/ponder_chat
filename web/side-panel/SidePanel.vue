<script setup lang="ts">
import { Button, TabButtons } from "frappe-ui";
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { slideCount } from "../artifacts/slides";
import { panelHeader } from "./header";
import { panelStandIn } from "./look";
import { closePanel, fileKind, panelBack, panelItem, returnToSources } from "./panel";
import PdfPagesPlaceholder from "./PdfPagesPlaceholder.vue";
import DocumentDetailsPlaceholder from "../workspaces/DocumentDetailsPlaceholder.vue";
import { workspaceUploadQueue } from "../workspaces/upload";
import "./slide.css";

/**
 * The panel at the right of the chat, for a file, an artifact or a workspace document's
 * Details. On a wide screen it sits beside the chat; on a narrower one it covers the page.
 * Mount it once, in the shell's row. Each viewer loads on demand when its item type opens,
 * not with the panel shell. The first time, the panel slides in, unless its stand-in
 * (PanelPlaceholder.vue) already has while this code loaded. While pdf.js or Details load,
 * their skeleton shows at once (no delay).
 *
 * `embedded`: inside a Dashboard's chat drawer (DashboardChatDrawer.vue), over its chat. It
 * fills the drawer, takes focus as it opens, and "Back to chat" (or Escape) closes it, in
 * place of ×.
 */
const props = defineProps<{ embedded?: boolean }>();
const DocumentView = defineAsyncComponent(() => import("../artifacts/DocumentView.vue"));
const HtmlView = defineAsyncComponent(() => import("../artifacts/HtmlView.vue"));
const PresentMode = defineAsyncComponent(() => import("../artifacts/PresentMode.vue"));
const SlidesView = defineAsyncComponent(() => import("../artifacts/SlidesView.vue"));
const TableView = defineAsyncComponent(() => import("./TableView.vue"));
const TextView = defineAsyncComponent(() => import("./TextView.vue"));
const PdfPages = defineAsyncComponent({ loader: () => import("./PdfPages.vue"), loadingComponent: PdfPagesPlaceholder, delay: 0 });
const DocumentPages = defineAsyncComponent({ loader: () => import("./DocumentPages.vue"), loadingComponent: PdfPagesPlaceholder, delay: 0 });
const DocumentDetails = defineAsyncComponent({ loader: () => import("../workspaces/DocumentDetails.vue"), loadingComponent: DocumentDetailsPlaceholder, delay: 0 });
const SourcesPanel = defineAsyncComponent(() => import("../workspaces/SourcesPanel.vue"));
const WorkspaceChatsPanel = defineAsyncComponent(() => import("../workspaces/WorkspaceChatsPanel.vue"));
const SourcePage = defineAsyncComponent(() => import("../workspaces/SourcePage.vue"));
const ReplySourcesPanel = defineAsyncComponent(() => import("./ReplySourcesPanel.vue"));

const item = panelItem;
const details = computed(() => (item.value?.type === "details" ? item.value.details : null));
const sources = computed(() => (item.value?.type === "sources" ? item.value.sources : null));
const chats = computed(() => (item.value?.type === "chats" ? item.value.chats : null));
const replySources = computed(() => (item.value?.type === "reply-sources" ? item.value.reply : null));
const sourcesPanel = ref<{ pick: () => void; stopSelecting: () => boolean }>();
const sourcesUploads = workspaceUploadQueue(() => sources.value?.workspaceId ?? "");
// Details show their log when the Log button in the header is on; each item starts with it off.
const logOpen = ref(false);
const artifact = computed(() => (item.value?.type === "artifact" ? item.value.artifact.value : null));
const file = computed(() => (item.value?.type === "file" ? item.value.file : null));
const documentPages = computed(() => (item.value?.type === "document" ? item.value.document : null));
const citedPage = computed(() => (item.value?.type === "page" ? item.value.page : null));
const kind = computed(() => (file.value ? fileKind(file.value.mediaType, file.value.name) : null));
const rows = ref<number | null>(null);
const presenting = ref(false);
// A web page shows its preview or its code. While the reply writes it, only the code.
const pageView = ref<"preview" | "code">("preview");
const pageViews = [
	{ value: "preview", label: "Preview" },
	{ value: "code", label: "Code" },
];
// Below lg the panel covers the page, and the page behind it is inert (Shell.vue): focus moves
// into the panel, so the keyboard and screen readers start there, also when an item opens from a
// row in the panel, which leaves with its list. Beside the chat it stays put.
const aside = ref<HTMLElement>();
const covers = matchMedia("(max-width: 1023.98px)");
watch(
	() => item.value?.key,
	(open) => open && (props.embedded || covers.matches) && void nextTick(() => aside.value?.focus({ preventScroll: true })),
	{ immediate: true },
);
watch(item, () => {
	rows.value = null;
	presenting.value = false;
	pageView.value = "preview";
	logOpen.value = false;
});
const canPresent = computed(() => artifact.value?.kind === "slides" && !artifact.value.writing && slideCount(artifact.value.content) > 0);

const header = computed(() => panelHeader(item.value, rows.value));
const copied = ref(false);
let copiedTimer: ReturnType<typeof setTimeout> | undefined;

async function copy() {
	if (!artifact.value) return;
	await navigator.clipboard.writeText(artifact.value.content).catch(() => undefined);
	copied.value = true;
	clearTimeout(copiedTimer);
	copiedTimer = setTimeout(() => (copied.value = false), 2000);
}

/** Escape closes the panel, unless something else uses the key: a field, a menu, a dialog, or Sources while selecting. */
function onKeydown(event: KeyboardEvent) {
	if (event.key !== "Escape" || event.defaultPrevented || !item.value || presenting.value) return;
	const target = event.target as HTMLElement | null;
	if (target?.closest("input, textarea, select, [contenteditable], dialog, [role=dialog], [role=menu]")) return;
	if (sources.value && sourcesPanel.value?.stopSelecting()) return;
	closePanel();
}
// Immediate: the panel's code first loads after its first item is set.
watch(item, (open) => (open ? addEventListener("keydown", onKeydown) : removeEventListener("keydown", onKeydown)), { immediate: true });
onBeforeUnmount(() => {
	removeEventListener("keydown", onKeydown);
	clearTimeout(copiedTimer);
});
</script>

<template>
	<Transition
		:name="embedded ? undefined : 'side-panel'"
		:appear="embedded || !panelStandIn.shown"
		:enter-from-class="embedded ? 'translate-x-2 opacity-0 motion-reduce:translate-x-0' : undefined"
		:enter-active-class="embedded ? 'transition-[opacity,transform] duration-200 ease-out-strong motion-reduce:transition-opacity' : undefined"
	>
		<aside
			v-if="item"
			ref="aside"
			data-slot="side-panel"
			:data-embedded="embedded || undefined"
			:aria-label="header.label"
			tabindex="-1"
			:class="
				embedded
					? 'outline-none flex min-h-0 flex-1 flex-col bg-surface-base'
					: 'outline-none fixed inset-0 z-30 flex flex-col bg-surface-base pb-[env(safe-area-inset-bottom,0px)] pl-[env(safe-area-inset-left,0px)] pr-[env(safe-area-inset-right,0px)] pt-[env(safe-area-inset-top,0px)] lg:static lg:z-auto lg:min-w-0 lg:flex-1 lg:p-0'
			"
		>
			<header class="flex min-h-12 shrink-0 items-center gap-2 border-b border-outline-gray-1 pr-2" :class="embedded ? 'pl-2' : 'pl-4 sm:pl-5'">
				<Button
					v-if="embedded"
					variant="ghost"
					icon-left="lucide-arrow-left"
					label="Back to chat"
					class="touch-target shrink-0"
					data-slot="drawer-preview-back"
					@click="closePanel"
				/>
				<Button
					v-else-if="panelBack"
					variant="ghost"
					icon="lucide-arrow-left"
					tooltip="Back to Sources"
					aria-label="Back to Sources"
					class="touch-target -ml-1.5 shrink-0"
					data-slot="panel-back"
					@click="returnToSources"
				/>
				<span v-if="!embedded && !panelBack" :class="[header.icon, header.ink, 'size-4 shrink-0']" aria-hidden="true" />
				<h2 class="min-w-0 truncate text-base-medium text-ink-gray-9" :title="header.title">{{ header.title }}</h2>
				<span v-if="header.meta" class="shrink-0 whitespace-nowrap text-sm text-ink-gray-5">{{ header.meta }}</span>
				<div class="ml-auto flex shrink-0 items-center gap-0.5 pl-2 [@media(pointer:coarse)]:gap-4">
					<TabButtons v-if="artifact?.kind === 'html' && !artifact.writing" v-model="pageView" :options="pageViews" class="mr-1" />
					<Button v-if="canPresent" variant="ghost" icon-left="lucide-play" label="Present" class="mr-1" @click="presenting = true" />
					<!-- Beside a page with no sources yet, the page's own Upload files card is the one that shows. -->
					<Button
						v-if="sources?.editable"
						variant="ghost"
						icon-left="lucide-upload"
						label="Upload"
						class="touch-target mr-1"
						:class="{ 'lg:hidden': !sources.documents().length && !sourcesUploads.items.value.length }"
						:loading="sourcesUploads.activeCount.value > 0"
						data-slot="sources-panel-upload"
						@click="sourcesPanel?.pick()"
					/>
					<Button
						v-if="details"
						:variant="logOpen ? 'subtle' : 'ghost'"
						icon-left="lucide-scroll-text"
						label="Log"
						:aria-expanded="logOpen"
						class="touch-target mr-1"
						data-slot="document-log-toggle"
						@click="logOpen = !logOpen"
					/>
					<Button
						v-if="artifact"
						variant="ghost"
						:icon="copied ? 'lucide-check' : 'lucide-copy'"
						:tooltip="copied ? 'Copied' : header.copyLabel"
						:aria-label="header.copyLabel"
						:disabled="artifact.writing"
						class="touch-target"
						@click="copy"
					/>
					<a
						v-if="header.download"
						:href="header.download.url"
						:download="header.download.name"
						:aria-label="`Download ${header.download.name}`"
						title="Download"
						class="panel-icon touch-target"
					>
						<span class="lucide-download size-4" aria-hidden="true" />
					</a>
					<a v-if="file" :href="file.url" target="_blank" rel="noreferrer noopener" aria-label="Open in a new tab" title="Open in a new tab" class="panel-icon touch-target">
						<span class="lucide-external-link size-4" aria-hidden="true" />
					</a>
					<Button v-if="!embedded" variant="ghost" icon="lucide-x" tooltip="Close (Esc)" aria-label="Close" class="touch-target" @click="closePanel" />
				</div>
			</header>

			<div :key="item.key" class="min-h-0 flex-1 overflow-auto overscroll-contain" :class="header.inset ? 'bg-surface-gray-1' : ''">
				<DocumentDetails v-if="details" :request="details" :log-open="logOpen" />
				<SourcesPanel v-else-if="sources" ref="sourcesPanel" :request="sources" />
				<WorkspaceChatsPanel v-else-if="chats" :request="chats" />
				<ReplySourcesPanel v-else-if="replySources" :request="replySources" />
				<SourcePage v-else-if="citedPage" :page="citedPage" />
				<DocumentPages v-else-if="documentPages" :document="documentPages" />
				<DocumentView v-else-if="artifact?.kind === 'document'" :artifact="artifact" />
				<SlidesView v-else-if="artifact?.kind === 'slides'" :artifact="artifact" class="p-4 sm:p-6" />
				<HtmlView v-else-if="artifact" :artifact="artifact" :view="pageView" />
				<PdfPages v-else-if="file && kind === 'pdf'" :url="file.url" :name="file.name" />
				<TableView v-else-if="file && kind === 'table'" :url="file.url" :name="file.name" :media-type="file.mediaType" @rows="rows = $event" />
				<TextView v-else-if="file && kind === 'text'" :url="file.url" :name="file.name" :media-type="file.mediaType" />
				<div v-else-if="file" class="flex min-h-full items-center justify-center p-4 sm:p-6">
					<img :src="file.url" :alt="file.name" class="max-h-[calc(100dvh-7rem)] max-w-full rounded-4 object-contain" />
				</div>
			</div>
			<PresentMode v-if="presenting && artifact" :artifact="artifact" @close="presenting = false" />
		</aside>
	</Transition>
</template>

<style scoped>
/* A link styled as frappe-ui's ghost icon Button, for downloads, which need a real link. */
.panel-icon {
	display: flex;
	flex-shrink: 0;
	align-items: center;
	justify-content: center;
	width: 1.75rem;
	height: 1.75rem;
	border-radius: 0.5rem;
	color: var(--ink-gray-7);
	transition: background-color 150ms ease;
}
/* Only where a fine pointer can hover, as frappe-ui's hover:, so a tap does not leave it grey. */
@media (hover: hover) and (pointer: fine) {
	.panel-icon:hover {
		background: var(--surface-gray-3);
	}
}
.panel-icon:active {
	background: var(--surface-gray-4);
}
.panel-icon:focus-visible {
	outline: none;
	box-shadow: 0 0 0 2px var(--outline-gray-3);
}
</style>
