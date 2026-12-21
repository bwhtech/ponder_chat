<script setup lang="ts">
import { Button, Skeleton } from "frappe-ui";
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { dashboardsFeature } from "../account";
import { dialog } from "../dialogs";
import EmptyState from "../EmptyState.vue";
import { closePanel, viewWorkspaceChats, viewWorkspaceSources } from "../side-panel/panel";
import { toast } from "../toasts";
import { useThreads, useWorkspaceThreads } from "../threads";
import { forgetWorkspace, peekWorkspace, writeWorkspace } from "./cache";
import { rememberWorkspaceConnectors, type WorkspaceConnector } from "./connectors";
import type { WorkspaceDashboard } from "./dashboards";
import { openWorkspaceDialog } from "./dialogs";
import type { WorkspaceDocument } from "./documents";
import type { FirstMessage } from "./first-message";
import type { AboutHandle, ComposerHandle } from "./handles";
import { Poller } from "./poller";
import WorkspaceAbout from "./WorkspaceAbout.vue";
import WorkspaceChats from "./WorkspaceChats.vue";
import WorkspaceComposer from "./WorkspaceComposer.vue";
import WorkspaceDashboards from "./WorkspaceDashboards.vue";
import WorkspaceHeading from "./WorkspaceHeading.vue";
import WorkspaceSkeleton from "./WorkspaceSkeleton.vue";
import {
	canEdit,
	deleteWorkspace,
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

const { refresh: refreshThreads } = useThreads();
const detail = shallowRef<WorkspaceDetail>();
const missing = ref(false);
const loadError = ref("");
/** What the page shows before the workspace loads: the sidebar's row. */
const summary = computed(() => detail.value ?? workspaceByKey(props.slugOrId));
const workspaceId = computed(() => summary.value?.id ?? "");
const { chats, loaded: chatsLoaded } = useWorkspaceThreads(() => workspaceId.value);
/** A workspace made in this tab has no chats: its page need not wait for the list to say so. */
const madeHere = ref("");
/** The workspace, and whether the person has a chat in it, are known: the page can show. */
const ready = computed(() => Boolean(detail.value && (chatsLoaded.value || madeHere.value === detail.value.id)));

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
const composer = ref<ComposerHandle>();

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
	detail.value = made ?? peekWorkspace(props.slugOrId);
	madeHere.value = made?.id ?? "";
	missing.value = false;
	loadError.value = "";
	const seen = changes;
	try {
		const found = await openingWorkspace(props.slugOrId);
		if (mine !== asked) return;
		replaceWorkspaceKey(props.slugOrId, found.slug);
		if (seen !== changes) return void poller.start(0);
		if (JSON.stringify(found) !== JSON.stringify(detail.value)) detail.value = found;
	} catch (error) {
		if (mine !== asked) return;
		if (isGone(error)) gone();
		else if (!detail.value) loadError.value = (error as Error).message;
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
	detail.value = undefined;
	missing.value = true;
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
		if (current() && mine === asked && seen === changes && JSON.stringify(fresh) !== JSON.stringify(detail.value)) detail.value = fresh;
		return true;
	} catch (error) {
		if (!isGone(error)) return true;
		if (current() && mine === asked) gone();
		return false;
	}
}

function recheck() {
	if (document.visibilityState === "visible" && detail.value && !missing.value) void readAgain();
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
	detail.value = { ...detail.value, documents };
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
	detail.value = { ...detail.value, connectors };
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
	detail.value = { ...detail.value, dashboards };
}

async function updateHeading(change: { name: string } | { icon: string | null }) {
	const before = detail.value;
	if (!before) return;
	changes++;
	const field = "name" in change ? "name" : "icon";
	detail.value = { ...before, ...change };
	const pending = detail.value[field];
	try {
		const saved = await updateWorkspace(before.id, change);
		if (detail.value?.id === saved.id && detail.value[field] === pending) detail.value = { ...detail.value, [field]: saved[field] };
	} catch (error) {
		if (detail.value?.id === before.id && detail.value[field] === pending) detail.value = { ...detail.value, [field]: before[field] };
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
	detail.value = saved;
}

function askDelete() {
	const workspace = detail.value;
	if (!workspace) return;
	dialog.danger({
		title: "Delete this workspace?",
		message: `“${workspace.name}”, its instructions and its sources will be deleted. Chats in it are kept.`,
		onConfirm: async () => {
			await deleteWorkspace(workspace.id);
			void refreshThreads();
			toast.success(`Deleted “${workspace.name}”`);
			emit("deleted");
		},
	});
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
				@delete="askDelete"
			/>
			<div v-else class="flex min-w-0 flex-1 items-center justify-between gap-2">
				<div class="flex min-w-0 items-center gap-2">
					<Skeleton class="size-6 shrink-0 rounded-4" />
					<Skeleton class="h-4 w-44 max-w-full rounded-4" />
				</div>
				<div class="hidden shrink-0 items-center gap-1 sm:flex">
					<Skeleton class="h-7 w-14 rounded-full" />
					<Skeleton class="size-7 rounded-4" />
				</div>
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
		data-slot="workspace-view"
		@dragenter="pageDragEnter"
		@dragleave="pageDragLeave"
		@dragover="pageDragOver"
		@drop="pageDrop"
		class="scroll-fade-y scrollbar-thin min-h-0 flex-1 overflow-y-auto overscroll-y-contain [--scroll-fade-size:12px] sm:[scrollbar-gutter:stable_both-edges]"
	>
		<div
			class="mx-auto flex min-h-full w-full max-w-[1040px] flex-col gap-12 px-4 pb-[max(3.5rem,env(safe-area-inset-bottom))] pt-12 [container-type:inline-size] sm:gap-14 sm:px-6 sm:pt-14"
		>
			<!-- Centered hero stage: composer leads the workspace above the Bento Grid; z-20 so its $ skill menu opens over content below. -->
			<div ref="dock" class="relative z-20 mx-auto flex w-full max-w-[660px] flex-col items-center gap-5" data-slot="workspace-dock">
				<p class="text-center text-2xl font-semibold tracking-tight text-ink-gray-9" data-slot="workspace-prompt-heading">How can I help you today?</p>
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
				<Transition enter-from-class="opacity-0" enter-active-class="transition-opacity duration-200 ease-out-strong motion-reduce:transition-none">
					<WorkspaceSkeleton v-if="slow && !ready" />
				</Transition>
				<Transition enter-from-class="opacity-0" enter-active-class="transition-opacity duration-200 ease-out-strong motion-reduce:transition-none">
					<div
						v-if="ready && detail"
						:key="detail.id"
						class="grid grid-cols-1 items-start gap-8"
						:class="showAbout ? '[@container(min-width:740px)]:grid-cols-[minmax(0,1.3fr)_minmax(0,0.85fr)]' : 'mx-auto w-full max-w-[660px]'"
					>
						<div class="flex min-w-0 flex-col gap-8">
							<WorkspaceChats :chats="chats" :shared="isShared(detail)" :workspace-name="detail.name" @open="emit('openChat', $event)" @browse="browseChats($event)" />
							<WorkspaceDashboards v-if="showDashboards" :workspace="detail" :editable="canEdit(detail)" compact @changed="dashboardsChanged" @connector-added="connectorAdded" />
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
		</div>
	</div>
</template>
