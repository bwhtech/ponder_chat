<script setup lang="ts">
import WorkspaceIcon from "./icons/WorkspaceIcon.vue";
import type { UIMessage } from "ai";
import { Button, Dropdown } from "frappe-ui";
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import type { DashboardContextInput } from "../../shared/dashboards";
import { refreshCredits } from "../account";
import ChatView from "../ChatView.vue";
import { closePanel, panelInDrawer, panelItem } from "../side-panel/panel";
import ThreadSkeleton from "../ThreadSkeleton.vue";
import { threadForDrawer, useThreads, useWorkspaceThreads } from "../threads";
import { toast } from "../toasts";
import { contextPath, type WorkspaceDashboard } from "./dashboards";

/**
 * The chat beside a Dashboard (DashboardPage.vue): the workspace's real chat, with each message
 * telling the server which Dashboard and which page of it the person sees (`dashboardContext`,
 * for that turn only; the transcript shows nothing of it). It starts on a new chat; its menu
 * opens one of the person's chats in the workspace instead, and "Open full chat" takes the chat
 * to its own page once it is saved.
 *
 * On a wide screen (lg) it sits at the right of the Dashboard, which stays in view. A file, an
 * artifact or a cited page that the chat opens shows inside the drawer, over the chat, with
 * "Back to chat" (panelInDrawer, SidePanel.vue `embedded`). On a narrower screen it covers the
 * page, takes focus, and Escape or Close goes back to the Dashboard.
 *
 * The page mounts a new drawer for each Dashboard, so another Dashboard starts a new chat.
 */
const props = defineProps<{ workspace: { id: string; name: string }; dashboard: WorkspaceDashboard; currentPath: string | null }>();
const emit = defineEmits<{ close: [] }>();

// The side panel's code, the same chunk as the shell's: it loads the first time the chat opens something.
const SidePanel = defineAsyncComponent(() => import("../side-panel/SidePanel.vue"));

type ReadyThread = { kind: "new"; id: string } | { kind: "loaded"; id: string; messages: UIMessage[]; running: boolean; failed: boolean };
type DrawerThread = ReadyThread | { kind: "opening"; previous: ReadyThread };

const newThreadId = () => crypto.randomUUID().slice(0, 8);
const threadState = shallowRef<DrawerThread>({ kind: "new", id: newThreadId() });
const threadId = computed(() => (threadState.value.kind === "opening" ? threadState.value.previous.id : threadState.value.id));
const initialMessages = computed(() => (threadState.value.kind === "loaded" ? threadState.value.messages : []));
const running = computed(() => threadState.value.kind === "loaded" && threadState.value.running);
const failed = computed(() => threadState.value.kind === "loaded" && threadState.value.failed);
const opening = computed(() => threadState.value.kind === "opening");

const context = computed<DashboardContextInput>(() => {
	const path = contextPath(props.currentPath);
	return { dashboardId: props.dashboard.id, ...(path && { currentPath: path }) };
});

const { refresh, open: openThread } = useThreads();
const { chats } = useWorkspaceThreads(() => props.workspace.id);
/** The chat is on the server, or on its way there: it has a page of its own. */
const saved = computed(() => chats.value.some((chat) => chat.id === threadId.value));
const title = computed(() => chats.value.find((chat) => chat.id === threadId.value)?.title ?? "New chat");

function startNew() {
	asked++;
	closePanel();
	threadState.value = { kind: "new", id: newThreadId() };
}

// Each pick takes a number: a slower answer for a chat no longer wanted is dropped.
let asked = 0;
async function pick(id: string) {
	if (id === threadId.value) return;
	const mine = ++asked;
	const previous: ReadyThread = threadState.value.kind === "opening" ? threadState.value.previous : threadState.value;
	closePanel();
	threadState.value = { kind: "opening", previous };
	const thread = await threadForDrawer(id);
	if (mine !== asked) return;
	if (!thread) {
		threadState.value = previous;
		return void toast.error("That chat could not load.");
	}
	threadState.value = { kind: "loaded", id, messages: thread.messages, running: thread.running, failed: Boolean(thread.failed) };
}

const chatMenu = computed(() => [
	{ label: "New chat", icon: "lucide-square-pen", onClick: startNew },
	...(chats.value.length
		? [
				{
					group: "Chats in this workspace",
					options: chats.value.slice(0, 30).map((chat) => ({ label: chat.title, selected: chat.id === threadId.value, onClick: () => void pick(chat.id) })),
				},
			]
		: []),
]);

/** A reply finished: the chat's place in the lists and the credits left may have changed. */
function onSaved() {
	void refresh();
	void refreshCredits();
}

/** The chat on its own page (`?t=<id>`): the Dashboard closes. A new tab keeps the link. */
function openFull(event: MouseEvent) {
	if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
	event.preventDefault();
	void openThread(threadId.value);
}

/** Below lg the drawer covers the page and Escape returns to the Dashboard. */
const covering = matchMedia("(max-width: 1023.98px)");
const root = ref<HTMLElement>();
onMounted(() => {
	panelInDrawer.value = true;
	// Wait for the desktop drawer to move into its splitter panel. On touch screens
	// the composer normally skips autofocus, but opening Chat explicitly asks to type.
	void nextTick(() => {
		const prompt = root.value?.querySelector<HTMLTextAreaElement>('[data-slot="prompt-input-textarea"] textarea:enabled');
		(prompt ?? root.value)?.focus({ preventScroll: true });
	});
});
onBeforeUnmount(() => {
	closePanel();
	panelInDrawer.value = false;
});

/** Escape goes back to the Dashboard where the drawer covers it. A preview open in it goes back to the chat first (SidePanel.vue). */
function onKeydown(event: KeyboardEvent) {
	if (event.key !== "Escape" || event.defaultPrevented || panelItem.value || !covering.matches) return;
	if ((event.target as HTMLElement | null)?.closest("[role=menu], [role=listbox], [role=dialog]")) return;
	emit("close");
}

// Another chat in the drawer: what its predecessor opened goes.
watch(threadId, () => closePanel());
</script>

<template>
	<aside
		ref="root"
		class="fixed inset-0 z-30 flex flex-col bg-surface-base pb-[env(safe-area-inset-bottom,0px)] pl-[env(safe-area-inset-left,0px)] pr-[env(safe-area-inset-right,0px)] pt-[env(safe-area-inset-top,0px)] outline-none lg:static lg:z-auto lg:min-w-0 lg:flex-1 lg:p-0"
		tabindex="-1"
		:aria-label="`Chat about ${dashboard.title}`"
		data-slot="dashboard-chat-drawer"
		@keydown="onKeydown"
	>
		<header class="flex min-h-12 shrink-0 items-center gap-1 border-b border-outline-gray-1 pl-2 pr-2" data-slot="dashboard-chat-header">
			<Dropdown :options="chatMenu" align="start">
				<template #trigger>
					<Button variant="ghost" class="min-w-0 max-w-full !justify-start" :aria-label="`Chat: ${title}. Choose another chat`" data-slot="dashboard-chat-switcher">
						<span class="truncate text-base-medium text-ink-gray-9">{{ title }}</span>
						<template #suffix><span class="lucide-chevron-down size-4 shrink-0 text-ink-gray-5" aria-hidden="true" /></template>
					</Button>
				</template>
			</Dropdown>
			<div class="ml-auto flex shrink-0 items-center gap-0.5 [@media(pointer:coarse)]:gap-3">
				<Button
					variant="ghost"
					icon="lucide-square-pen"
					aria-label="New chat"
					title="New chat"
					class="touch-target !text-ink-gray-6"
					:disabled="!saved"
					data-slot="dashboard-chat-new"
					@click="startNew"
				/>
				<a
					v-if="saved"
					:href="`/?t=${encodeURIComponent(threadId)}`"
					class="drawer-icon touch-target"
					aria-label="Open full chat"
					title="Open full chat"
					data-slot="dashboard-chat-open-full"
					@click="openFull"
				>
					<span class="lucide-maximize-2 size-4" aria-hidden="true" />
				</a>
				<Button
					variant="ghost"
					icon="lucide-x"
					aria-label="Close chat"
					title="Close chat"
					class="touch-target !text-ink-gray-6"
					data-slot="dashboard-chat-close"
					@click="emit('close')"
				/>
			</div>
		</header>
		<!-- Which Dashboard the chat sees: it goes with each message, not in the transcript. -->
		<p class="flex min-h-8 shrink-0 items-center gap-1.5 border-b border-outline-gray-1 bg-surface-gray-1 px-4 text-xs text-ink-gray-6" data-slot="dashboard-chat-context">
			<WorkspaceIcon :name="dashboard.icon" fallback="lucide-layout-dashboard" class="size-3.5 shrink-0 text-ink-gray-5" />
			<span class="min-w-0 truncate"
				>Viewing: <span class="font-medium text-ink-gray-8">{{ dashboard.title }}</span></span
			>
		</p>

		<div class="relative flex min-h-0 flex-1 flex-col">
			<!-- The chat stays mounted under a preview, so a reply keeps streaming and its place is kept. -->
			<div class="flex min-h-0 flex-1 flex-col" :class="{ hidden: panelItem }" :inert="panelItem ? true : undefined">
				<ThreadSkeleton v-if="opening" />
				<ChatView
					v-else
					:key="threadId"
					:thread-id="threadId"
					:initial-messages="initialMessages"
					:running="running"
					:failed="failed"
					:workspace-id="workspace.id"
					:dashboard-context="context"
					@saved="onSaved"
					@refused="refreshCredits"
				/>
			</div>
			<div v-if="panelItem" class="flex min-h-0 flex-1 flex-col" data-slot="dashboard-chat-preview">
				<SidePanel embedded />
			</div>
		</div>
	</aside>
</template>

<style scoped>
/* A link styled as frappe-ui's ghost icon Button, as the side panel's (SidePanel.vue). */
.drawer-icon {
	display: flex;
	flex-shrink: 0;
	align-items: center;
	justify-content: center;
	width: 1.75rem;
	height: 1.75rem;
	border-radius: 0.5rem;
	color: var(--ink-gray-6);
	transition: background-color 150ms ease;
}
@media (hover: hover) and (pointer: fine) {
	.drawer-icon:hover {
		background: var(--surface-gray-3);
	}
}
.drawer-icon:active {
	background: var(--surface-gray-4);
}
.drawer-icon:focus-visible {
	outline: none;
	box-shadow: 0 0 0 2px var(--outline-gray-3);
}
</style>
