<script setup lang="ts">
import { Button, Skeleton } from "frappe-ui";
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { dashboardsFeature } from "../account";
import EmptyState from "../EmptyState.vue";
import { phone } from "../phone";
import { closePanel, viewWorkspaceChats, viewWorkspaceSources } from "../side-panel/panel";
import { toast } from "../toasts";
import { useThreads, useWorkspaceThreads } from "../threads";
import { forgetWorkspace, peekWorkspace, writeWorkspace } from "./cache";
import { rememberWorkspaceConnectors, type WorkspaceConnector } from "./connectors";
import { sidebarChange } from "./dashboard-actions";
import type { WorkspaceDashboard } from "./dashboards";
import { openWorkspaceDialog } from "./dialogs";
import type { WorkspaceDocument } from "./documents";
import type { FirstMessage } from "./first-message";
import type { AboutHandle, WorkspaceComposerHandle } from "./handles";
import { Poller } from "./poller";
import WorkspaceAbout from "./WorkspaceAbout.vue";
import WorkspaceChats from "./WorkspaceChats.vue";
import WorkspaceComposer from "./WorkspaceComposer.vue";
import WorkspaceDashboards from "./WorkspaceDashboards.vue";
import WorkspaceHeading from "./WorkspaceHeading.vue";
import WorkspaceSkeleton from "./WorkspaceSkeleton.vue";
import {
	canEdit,
	fetchWorkspace,
	isGone,
	isShared,
	loadWorkspaces,
	openingWorkspace,
	replaceWorkspaceKey,
	takeMadeWorkspace,
	updateWorkspace,
	workspaceByKey,
	type WorkspaceDetail,
} from "./store";

/**
 * A workspace (`?w=<slug>`), arranged as a centered-stage Bento Grid: an aligned header with the
 * workspace title and header people avatar menu, a centered hero composer ("How can I help you
 * today?"), and a container-queried two-column grid below — Your chats and Dashboards on the
 * left, and one unified context card (Instructions, Sources, Connectors) on the right.
 *
 * A workspace opened before on this page, or fetched as the person pointed at its row, shows at
 * once from memory (cache.ts), with no fade, as a chat does; the server is asked then, and its
 * answer replaces what shows, in place. Each version the page shows is kept there for the next
 * visit. A workspace the server no longer has for the person is not found, and leaves memory.
 *
 * It renders its own header, as the main area's first child, so the hairline under it follows
 * this page's scroller (style.css).
 */
const props = defineProps<{ slugOrId: string }>();
const emit = defineEmits<{ openChat: [id: string]; ask: [message: FirstMessage]; deleted: []; newChat: [] }>();

type PageState = { kind: "loading" } | { kind: "ready"; workspace: WorkspaceDetail } | { kind: "missing" } | { kind: "error"; message: string };

const { listLoaded: sidebarListLoaded } = useThreads();
const pageState = shallowRef<PageState>({ kind: "loading" });
const detail = computed(() => (pageState.value.kind === "ready" ? pageState.value.workspace : undefined));
const missing = computed(() => pageState.value.kind === "missing");
const loadError = computed(() => (pageState.value.kind === "error" ? pageState.value.message : ""));
const setDetail = (workspace: WorkspaceDetail) => {
	pageState.value = { kind: "ready", workspace };
};
/** What the page shows before the workspace loads: the sidebar's row. */
const summary = computed(() => detail.value ?? workspaceByKey(props.slugOrId));
const workspaceId = computed(() => summary.value?.id ?? "");
const { chats, loaded: chatsLoaded, failed: chatsFailed, retry: retryChats } = useWorkspaceThreads(() => workspaceId.value);
const retryingChats = ref(false);
async function retryChatList() {
	retryingChats.value = true;
	try {
		await retryChats();
	} finally {
		retryingChats.value = false;
	}
}
/** A workspace made in this tab has no chats: its page need not wait for the list to say so. */
const madeHere = ref("");
/** The workspace is known: the page can show. Its chats may still be on their way (`chatsPending`). */
const ready = computed(() => Boolean(detail.value));
/** The person's chats here are still being asked for: "Your chats" holds their place, and the rest of the page is usable. */
const chatsPending = computed(() => Boolean(detail.value && !chatsLoaded.value && madeHere.value !== detail.value.id));

const showAbout = computed(() => {
	const workspace = detail.value;
	if (!workspace) return false;
	return canEdit(workspace) || Boolean(workspace.instructions.trim()) || workspace.documents.length > 0 || (workspace.connectors?.length ?? 0) > 0;
});
const showDashboards = computed(() => {
	const workspace = detail.value;
	if (!workspace || !dashboardsFeature.value.enabled) return false;
	return workspace.dashboards.length > 0 || canEdit(workspace);
});

/**
 * A load that takes longer than a moment shows a skeleton of the column (WorkspaceSkeleton.vue)
 * until it is ready. A quick one, such as a workspace fetched as the person pointed at its row,
 * just fades in, with no skeleton flashing before it.
 */
const SKELETON_DELAY_MS = 200;
const slow = ref(false);
let slowTimer: ReturnType<typeof setTimeout> | undefined;
watch(
	ready,
	(now) => {
		clearTimeout(slowTimer);
		slow.value = false;
		if (!now) slowTimer = setTimeout(() => (slow.value = true), SKELETON_DELAY_MS);
	},
	{ immediate: true },
);
onBeforeUnmount(() => clearTimeout(slowTimer));

/** The message box container: drags over it attach to the question instead of uploading to Sources. */
const dock = ref<HTMLElement | null>(null);
const composer = ref<WorkspaceComposerHandle>();

/**
 * On a phone, once the message box has scrolled away, a bar at the bottom, under the thumb,
 * that looks like it asks in this workspace: a tap goes back to the box at once and puts focus
 * in it, in the tap, so the keyboard opens. One jump, not a smooth scroll that focus would
 * fight on iOS.
 */
const scroller = ref<HTMLElement | null>(null);
const dockInView = ref(true);
let dockObserver: IntersectionObserver | undefined;
watch([scroller, dock], ([root, target]) => {
	dockObserver?.disconnect();
	dockInView.value = true;
	if (!root || !target || typeof IntersectionObserver !== "function") return;
	dockObserver = new IntersectionObserver(([entry]) => (dockInView.value = entry?.isIntersecting ?? true), { root });
	dockObserver.observe(target);
});
onBeforeUnmount(() => dockObserver?.disconnect());
const showAskShortcut = computed(() => phone.value && ready.value && !dockInView.value);
/** What the person typed before scrolling away, on one line: the bar shows it is kept. */
const askDraft = computed(() => composer.value?.draft.trim().replace(/\s+/g, " ") ?? "");
function askHere() {
	scroller.value?.scrollTo({ top: 0, behavior: "auto" });
	composer.value?.focus();
}

/**
 * Files dropped anywhere else on the page are uploaded to Sources for a person who can edit,
 * once the page is ready. Otherwise (still loading, or they can only ask) the drop is refused,
 * so the browser does not open the file in place of the app. The context card and the message
 * box take their own drops first (they mark the event handled).
 */
const aboutUpload = ref<AboutHandle>();
const hasFiles = (event: DragEvent) => Boolean(event.dataTransfer?.types.includes("Files"));
function dropTarget() {
	if (!ready.value || !detail.value || !canEdit(detail.value)) return undefined;
	return aboutUpload.value;
}
const dragDepth = ref(0);
const dragOverBox = ref(false);
const pageDragging = computed(() => dragDepth.value > 0 && !dragOverBox.value && Boolean(dropTarget()));
function pageDragEnter(event: DragEvent) {
	if (hasFiles(event)) dragDepth.value++;
}
function pageDragLeave(event: DragEvent) {
	if (hasFiles(event)) dragDepth.value = Math.max(0, dragDepth.value - 1);
}
function pageDragOver(event: DragEvent) {
	if (!hasFiles(event) || !event.dataTransfer) return;
	dragOverBox.value = event.target instanceof Node && Boolean(dock.value?.contains(event.target));
	if (event.defaultPrevented) return;
	event.preventDefault();
	event.dataTransfer.dropEffect = dropTarget() ? "copy" : "none";
}
function pageDrop(event: DragEvent) {
	dragDepth.value = 0;
	if (!hasFiles(event) || event.defaultPrevented) return;
	event.preventDefault();
	const files = Array.from(event.dataTransfer?.files ?? []);
	if (files.length) void dropTarget()?.upload(files);
}

// Each load takes a number: the answer for a workspace no longer open is dropped.
let asked = 0;
// Each change made on this page takes a number too: a load or poll asked for before it is older.
let changes = 0;
watch(
	() => props.slugOrId,
	(key) => (detail.value?.slug === key ? undefined : load()),
	{ immediate: true },
);

async function load() {
	const mine = ++asked;
	const made = takeMadeWorkspace(props.slugOrId);
	const cached = made ?? peekWorkspace(props.slugOrId);
	pageState.value = cached ? { kind: "ready", workspace: cached } : { kind: "loading" };
	madeHere.value = made?.id ?? "";
	const seen = changes;
	try {
		const found = await openingWorkspace(props.slugOrId);
		if (mine !== asked) return;
		replaceWorkspaceKey(props.slugOrId, found.slug);
		if (seen !== changes) return void poller.start(0);
		if (JSON.stringify(found) !== JSON.stringify(detail.value)) setDetail(found);
	} catch (error) {
		if (mine !== asked) return;
		if (isGone(error)) gone();
		else if (pageState.value.kind !== "ready") pageState.value = { kind: "error", message: (error as Error).message };
	}
}

/**
 * Deleted, or not shared with the person (any more), as a load, a poll or a check says: the
 * page says it is not found, and what it showed goes, from memory too, with the side panel,
 * which only shows this workspace's files and Details here.
 */
function gone() {
	const shown = detail.value?.id ?? workspaceId.value;
	if (shown) forgetWorkspace(shown);
	poller.stop();
	pageState.value = { kind: "missing" };
	closePanel();
	void loadWorkspaces();
}

/**
 * Reads the workspace again, as a poll or a check: its answer replaces what shows, unless a
 * change made here since is newer. False when the workspace is gone; a read that fails for
 * another reason (offline) changes nothing.
 */
async function readAgain(current: () => boolean = () => true) {
	const mine = asked;
	const seen = changes;
	try {
		const fresh = await fetchWorkspace(workspaceId.value);
		if (current() && mine === asked && seen === changes && JSON.stringify(fresh) !== JSON.stringify(detail.value)) setDetail(fresh);
		return true;
	} catch (error) {
		if (!isGone(error)) return true;
		if (current() && mine === asked) gone();
		return false;
	}
}

function recheck() {
	if (document.visibilityState === "visible" && pageState.value.kind === "ready") void readAgain();
}
addEventListener("online", recheck);
document.addEventListener("visibilitychange", recheck);
onBeforeUnmount(() => {
	removeEventListener("online", recheck);
	document.removeEventListener("visibilitychange", recheck);
});

watch(detail, (now) => {
	if (!now) return;
	writeWorkspace(now);
	rememberWorkspaceConnectors(now.id, now.connectors ?? []);
});

const POLL_FIRST_MS = 2000;
const POLL_MAX_MS = 10_000;
const POLL_PROGRESS_MAX_MS = 3000;
const poller = new Poller(poll);
let pollDelay = POLL_FIRST_MS;
const reading = computed(() => Boolean(detail.value?.documents.some((document: WorkspaceDocument) => document.status === "reading")));
const counting = computed(() => Boolean(detail.value?.documents.some((document: WorkspaceDocument) => document.status === "reading" && document.progress)));
watch(reading, (now) => (now ? startPolling() : poller.stop()), { immediate: true });
onBeforeUnmount(() => poller.stop());

function startPolling() {
	pollDelay = POLL_FIRST_MS;
	poller.start(pollDelay);
}

async function poll(current: () => boolean) {
	const mine = asked;
	if (!(await readAgain(current))) return null;
	if (!current() || mine !== asked || !reading.value) return null;
	pollDelay = Math.min(counting.value ? POLL_PROGRESS_MAX_MS : POLL_MAX_MS, pollDelay * 1.5);
	return pollDelay;
}

function documentsChanged(documents: WorkspaceDocument[]) {
	if (!detail.value) return;
	changes++;
	setDetail({ ...detail.value, documents });
	if (reading.value) startPolling();
}

/** Opens the workspace's Sources list and live upload queue in the right-hand side panel. */
function browseSources(from: HTMLElement | null = null) {
	const workspace = detail.value;
	if (!workspace) return;
	viewWorkspaceSources(
		{
			workspaceId: workspace.id,
			workspaceName: workspace.name,
			editable: canEdit(workspace),
			documents: () => detail.value?.documents ?? [],
			onChanged: documentsChanged,
			onUpload: async (files) => {
				await dropTarget()?.upload(files);
			},
		},
		from,
	);
}

/** Opens the workspace's searchable Chats list in the right-hand side panel. */
function browseChats(from: HTMLElement | null = null) {
	const workspace = detail.value;
	if (!workspace) return;
	viewWorkspaceChats(
		{
			workspaceId: workspace.id,
			workspaceName: workspace.name,
			shared: isShared(workspace),
			chats: () => chats.value,
			onOpen: (id) => {
				closePanel();
				emit("openChat", id);
			},
		},
		from,
	);
}

function connectorsChanged(connectors: WorkspaceConnector[]) {
	if (!detail.value) return;
	changes++;
	setDetail({ ...detail.value, connectors });
}

function connectorAdded(connector: WorkspaceConnector) {
	if (!detail.value) return;
	const current = detail.value.connectors ?? [];
	const exists = current.some((each) => each.id === connector.id);
	connectorsChanged(exists ? current.map((each) => (each.id === connector.id ? connector : each)) : [...current, connector]);
}

function dashboardsChanged(dashboards: WorkspaceDashboard[]) {
	if (!detail.value) return;
	changes++;
	setDetail({ ...detail.value, dashboards });
}

// A Dashboard or Connector added, changed or removed from the sidebar's menus.
watch(sidebarChange, (change) => {
	if (!change || change.workspaceId !== detail.value?.id) return;
	changes++;
	void readAgain();
});

async function updateHeading(change: { name: string } | { icon: string | null }) {
	const before = detail.value;
	if (!before) return;
	changes++;
	const field = "name" in change ? "name" : "icon";
	setDetail({ ...before, ...change });
	const pending = detail.value[field];
	try {
		const saved = await updateWorkspace(before.id, change);
		if (detail.value?.id === saved.id && detail.value[field] === pending) setDetail({ ...detail.value, [field]: saved[field] });
	} catch (error) {
		if (detail.value?.id === before.id && detail.value[field] === pending) setDetail({ ...detail.value, [field]: before[field] });
		toast.error((error as Error).message);
	}
}

function editInstructions() {
	if (detail.value) openWorkspaceDialog({ kind: "instructions", workspace: detail.value, onSaved: savedHere });
}

function share() {
	if (detail.value) openWorkspaceDialog({ kind: "share", workspace: detail.value, onSaved: sharedHere, onGone: () => void load() });
}

function sharedHere(saved: WorkspaceDetail) {
	if (saved.access !== "none") return savedHere(saved);
	forgetWorkspace(saved.id);
	toast.success(`You left “${saved.name}”`);
	emit("deleted");
}

function savedHere(saved: WorkspaceDetail) {
	changes++;
	setDetail(saved);
}
</script>

<template>
	<header data-slot="chat-header" class="workspace-header-grid flex min-h-12 shrink-0 border-b border-outline-gray-1">
		<slot name="rail" />
		<div class="workspace-gutter-match flex min-w-0 items-center gap-2 md:col-start-2">
			<slot name="start" />
			<h1 v-if="missing || loadError" class="min-w-0 flex-1 truncate text-lg-semibold text-ink-gray-9 md:sr-only">Workspace</h1>
			<WorkspaceHeading
				v-else-if="summary"
				:workspace="summary"
				:detail="detail"
				:ready="Boolean(detail)"
				@rename="updateHeading({ name: $event })"
				@icon="updateHeading({ icon: $event })"
				@share="share"
			/>
			<div v-else class="flex min-w-0 flex-1 items-center justify-between gap-2">
				<div class="flex min-w-0 items-center gap-2">
					<Skeleton class="size-6 shrink-0 rounded-4" />
					<Skeleton class="h-4 w-44 max-w-full rounded-4" />
				</div>
				<Skeleton class="hidden h-7 w-14 shrink-0 rounded-full sm:block" />
			</div>
			<slot name="end" />
		</div>
	</header>

	<div v-if="missing || loadError" class="min-h-0 flex-1 overflow-y-auto sm:[scrollbar-gutter:stable_both-edges]">
		<div class="mx-auto flex min-h-full w-full max-w-[720px] items-center justify-center px-4 pb-12 sm:px-5">
			<EmptyState v-if="missing" icon="lucide-circle-alert" title="No workspace here" body="It was deleted, or it isn't shared with you.">
				<Button variant="solid" theme="gray" label="New chat" @click="emit('newChat')" />
			</EmptyState>
			<EmptyState v-else icon="lucide-circle-alert" title="This workspace could not load" :body="loadError" alert>
				<Button variant="solid" theme="gray" label="Try again" @click="load" />
			</EmptyState>
		</div>
	</div>

	<div
		v-else
		ref="scroller"
		data-slot="workspace-view"
		@dragenter="pageDragEnter"
		@dragleave="pageDragLeave"
		@dragover="pageDragOver"
		@drop="pageDrop"
		class="scroll-fade-y scrollbar-thin min-h-0 flex-1 overflow-y-auto overscroll-y-contain [--scroll-fade-size:12px] max-sm:scroll-pb-[calc(3.75rem+max(0.75rem,env(safe-area-inset-bottom)))] sm:[scrollbar-gutter:stable_both-edges]"
	>
		<div
			class="mx-auto flex min-h-full w-full max-w-[1040px] flex-col gap-8 px-4 pb-[max(3.5rem,env(safe-area-inset-bottom))] pt-4 [container-type:inline-size] sm:gap-14 sm:px-6 sm:pt-14"
		>
			<!-- Centered hero stage: composer leads the workspace above the Bento Grid; z-20 so its $ skill menu opens over content below. -->
			<div ref="dock" class="relative z-20 mx-auto flex w-full max-w-[680px] flex-col items-center gap-5" data-slot="workspace-dock">
				<p class="text-center text-2xl font-semibold tracking-tight text-ink-gray-9 max-sm:sr-only" data-slot="workspace-prompt-heading">How can I help you today?</p>
				<WorkspaceComposer
					ref="composer"
					class="w-full"
					elevated
					:key="workspaceId"
					:workspace-id="workspaceId"
					:name="summary?.name ?? ''"
					:disabled="!workspaceId || !ready"
					@ask="emit('ask', $event)"
				/>
			</div>

			<!-- Isolated at z-0 so no row controls can paint over the composer's menus. -->
			<div class="relative z-0 isolate flex-1" :aria-busy="!ready || undefined">
				<p v-if="!ready" class="sr-only" role="status">Loading workspace…</p>
				<!-- The skeleton fades out over the page fading in, out of the flow, so nothing cuts or jumps. -->
				<Transition
					enter-from-class="opacity-0"
					enter-active-class="transition-opacity duration-200 ease-out-strong motion-reduce:transition-none"
					leave-active-class="absolute inset-x-0 top-0 transition-opacity duration-100 ease-out-strong motion-reduce:transition-none"
					leave-to-class="opacity-0"
				>
					<WorkspaceSkeleton v-if="slow && !ready" :more-chats="chats.length > 3" />
				</Transition>
				<Transition enter-from-class="opacity-0" enter-active-class="transition-opacity duration-200 ease-out-strong motion-reduce:transition-none">
					<div
						v-if="ready && detail"
						:key="detail.id"
						class="grid grid-cols-1 items-start gap-8"
						:class="showAbout ? '[@container(min-width:740px)]:grid-cols-[minmax(0,1.3fr)_minmax(0,0.85fr)]' : 'mx-auto w-full max-w-[680px]'"
					>
						<div class="flex min-w-0 flex-col gap-8">
							<WorkspaceChats
								:chats="chats"
								:shared="isShared(detail)"
								:workspace-name="detail.name"
								:failed="chatsFailed"
								:loading="chatsPending"
								:loading-rows="sidebarListLoaded ? 1 : 3"
								:retrying="retryingChats"
								@retry="retryChatList"
								@open="emit('openChat', $event)"
								@browse="browseChats($event)"
							/>
							<WorkspaceDashboards
								v-if="showDashboards"
								:workspace="detail"
								:editable="canEdit(detail)"
								@changed="dashboardsChanged"
								@connector-added="connectorAdded"
								@connectors-changed="connectorsChanged"
							/>
						</div>
						<WorkspaceAbout
							v-if="showAbout"
							ref="aboutUpload"
							:workspace="detail"
							:dragging="pageDragging"
							@instructions="editInstructions"
							@documents="documentsChanged"
							@browse-sources="browseSources($event)"
							@connectors="connectorsChanged"
						/>
					</div>
				</Transition>
			</div>

			<!-- Phone: Ask, under the thumb, once the box has scrolled away. Sticky in the page's flow, so at the end it sits under the last section, not over it.
			     Rows scroll under it behind a fade, as under a tab bar. -->
			<div
				class="pointer-events-none sticky bottom-0 z-30 -mx-4 -mb-[max(3.5rem,env(safe-area-inset-bottom))] -mt-6 px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-6 sm:hidden"
				data-slot="workspace-ask-bar"
			>
				<!-- Its height is always kept, so the page's length does not change as it comes and goes. -->
				<div class="relative h-12">
					<Transition
						enter-from-class="translate-y-2 opacity-0 motion-reduce:translate-y-0"
						enter-active-class="transition-[opacity,transform] duration-200 ease-out-strong motion-reduce:transition-opacity"
						leave-to-class="translate-y-2 opacity-0 motion-reduce:translate-y-0"
						leave-active-class="transition-[opacity,transform] duration-150 ease-out-strong motion-reduce:transition-opacity"
					>
						<div v-if="showAskShortcut" class="absolute inset-0">
							<span
								class="absolute -inset-x-4 -bottom-[max(0.75rem,env(safe-area-inset-bottom))] -top-6 bg-gradient-to-t from-surface-base from-60% to-transparent"
								aria-hidden="true"
							/>
							<button
								type="button"
								class="pointer-events-auto relative flex h-12 w-full select-none items-center gap-2.5 rounded-full border border-outline-gray-2 bg-surface-base px-4 text-left text-base shadow-sm transition-transform duration-150 ease-out-strong [-webkit-tap-highlight-color:transparent] [touch-action:manipulation] active:scale-[0.98] active:duration-0 motion-reduce:transition-none dark:bg-surface-gray-1"
								:aria-label="askDraft ? `Edit your draft in ${summary?.name ?? 'this workspace'}` : `Ask in ${summary?.name ?? 'this workspace'}`"
								data-slot="workspace-ask-shortcut"
								@click="askHere"
							>
								<!-- A draft is kept, not sent: the pencil says a tap goes back to edit it. -->
								<span class="size-4 shrink-0 text-ink-gray-5" :class="askDraft ? 'lucide-pencil-line' : 'lucide-message-circle'" aria-hidden="true" />
								<span class="min-w-0 flex-1 truncate" :class="askDraft ? 'text-ink-gray-8' : 'text-ink-gray-6'">{{
									askDraft || `Ask in ${summary?.name ?? "this workspace"}`
								}}</span>
							</button>
						</div>
					</Transition>
				</div>
			</div>
		</div>
	</div>
</template>
