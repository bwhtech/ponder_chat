<script setup lang="ts">
import WorkspaceIcon from "./icons/WorkspaceIcon.vue";
import { Button, Dropdown, LoadingIndicator, Skeleton } from "frappe-ui";
import { SplitterGroup, SplitterPanel, SplitterResizeHandle } from "reka-ui";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import type { DashboardLaunchBlockReason } from "../../shared/dashboards";
import { dashboardsFeature } from "../account";
import { Breadcrumbs } from "../breadcrumbs";
import { dialog } from "../dialogs";
import EmptyState from "../EmptyState.vue";
import { toast } from "../toasts";
import { authenticateWorkspaceOAuth, changeWorkspaceConnectorSettings, type WorkspaceConnector } from "./connectors";
import DashboardChatDrawer from "./DashboardChatDrawer.vue";
import { blockedCopy, deleteDashboard, embedTabs, frameMessage, getDashboard, launchDashboard, rememberDashboard, type WorkspaceDashboard } from "./dashboards";
import { openWorkspaceDialog } from "./dialogs";
import { peekWorkspace } from "./cache";
import { canEdit, isGone, openingWorkspace, replaceDashboardKey, showWorkspace, workspaceByKey, workspaceHref, type WorkspaceDetail } from "./store";

/**
 * A Dashboard, full width (`?w=<workspace>&d=<dashboard>`, Shell.vue): its Frappe page in a
 * frame from the embed host (docs/adr/0002), under a header with the way back to its
 * workspace, Reload, Open in Frappe, Edit and Delete for editors, and Chat, which opens the
 * workspace's chat beside it (DashboardChatDrawer.vue), closed at first.
 *
 * Each person sees the page with their own sign-in to the Dashboard's Connector (ADR 0001). A
 * Dashboard that can't open for them says why, with the one thing that fixes it: sign in (the
 * Connector's own popup), turn the Connector on, or try again. When its site takes the sign-in
 * only for MCP tools (`scope_restricted`), it offers the page on the site itself.
 *
 * The frame says which page it shows (`ponder:dashboard-route`): Open in Frappe and the chat
 * follow it. When the site refuses the sign-in (`ponder:dashboard-auth-required`), the frame
 * goes and the fix shows. Only messages from the embed host, from this frame, count.
 *
 * The embed host has one session for the browser: when another tab opens a Dashboard of
 * another Frappe site, this frame would show that site's pages, so it goes, and "Reload this
 * dashboard" launches it again (dashboards.ts, embedTabs). The page mounts again for another
 * Dashboard (Shell.vue keys it), so its chat starts anew.
 */
const props = defineProps<{ workspaceKey: string; dashboardKey: string }>();
const emit = defineEmits<{ newChat: [] }>();

const summary = computed(() => workspaceByKey(props.workspaceKey));
const detail = shallowRef<WorkspaceDetail | undefined>(peekWorkspace(props.workspaceKey));
const workspace = computed(() => detail.value ?? summary.value);
const editable = computed(() => Boolean(workspace.value && canEdit(workspace.value)));
const byKey = (each: { id: string; slug: string }) => each.slug === props.dashboardKey || each.id === props.dashboardKey;
const dashboard = shallowRef<WorkspaceDashboard | undefined>(detail.value?.dashboards.find(byKey));
/** The title and icon the sidebar has, before the Dashboard itself loads. */
const heading = computed(() => dashboard.value ?? summary.value?.dashboards.find(byKey));

type Phase =
	| { kind: "loading" }
	| { kind: "missing" }
	| { kind: "failed"; message: string }
	| { kind: "blocked"; reason: DashboardLaunchBlockReason; message: string }
	| { kind: "paused" }
	| { kind: "frame"; launchUrl: string; embedOrigin: string };
const phase = shallowRef<Phase>({ kind: "loading" });
/** The page the frame shows: its path, query and hash on the Frappe site. */
const currentPath = ref<string | null>(null);
const frame = ref<HTMLIFrameElement>();
const tabs = embedTabs();

const openInFrappe = computed(() => (dashboard.value ? `${dashboard.value.frappeOrigin}${currentPath.value ?? dashboard.value.path}` : null));
const blocked = computed(() =>
	phase.value.kind === "blocked" && dashboard.value ? { ...blockedCopy(phase.value.reason, dashboard.value.connectorName), message: phase.value.message } : null,
);

// Each load or launch takes a number: an answer for one asked before the last is dropped.
let asked = 0;

async function workspaceId() {
	if (summary.value) return summary.value.id;
	const found = await openingWorkspace(props.workspaceKey);
	detail.value = found;
	return found.id;
}

/** Reads the Dashboard as the person sees it, then opens it, unless their connection says it can't. */
async function load() {
	const mine = ++asked;
	phase.value = { kind: "loading" };
	try {
		const id = await workspaceId();
		void openingWorkspace(props.workspaceKey).then(
			(found) => mine === asked && (detail.value = found),
			() => undefined,
		);
		const found = await getDashboard(id, props.dashboardKey);
		if (mine !== asked) return;
		dashboard.value = found;
		replaceDashboardKey(props.dashboardKey, found.slug);
		if (found.status === "not_connected" || found.status === "disabled" || found.status === "needs_sign_in") return block(found.status);
		await launch(mine);
	} catch (error) {
		if (mine !== asked) return;
		if (isGone(error)) return gone();
		phase.value = { kind: "failed", message: (error as Error).message };
	}
}

/** A launch URL, good once for a minute, into the frame; or why it can't open. */
async function launch(mine = ++asked) {
	const shown = dashboard.value;
	const id = summary.value?.id ?? detail.value?.id;
	if (!shown || !id) return load();
	phase.value = { kind: "loading" };
	try {
		const result = await launchDashboard(id, shown.id);
		if (mine !== asked) return;
		if (!result.ok) return block(result.reason, result.message);
		currentPath.value = shown.path;
		tabs.launched(result.frappeOrigin);
		phase.value = { kind: "frame", launchUrl: result.launchUrl, embedOrigin: result.embedOrigin };
	} catch (error) {
		if (mine !== asked) return;
		if (isGone(error)) return gone();
		phase.value = { kind: "failed", message: (error as Error).message };
	}
}

function block(reason: DashboardLaunchBlockReason, message?: string) {
	tabs.release();
	const name = dashboard.value?.connectorName ?? "the connector";
	phase.value = { kind: "blocked", reason, message: message ?? blockedCopy(reason, name).body };
}

function gone() {
	tabs.release();
	chatOpen.value = false;
	phase.value = { kind: "missing" };
}

/** Reload: the Dashboard's own page again, with a new launch. */
function reload() {
	void launch();
}

/** The Dashboard's Connector, as the workspace lists it for this person. */
function connectorOf(shown: WorkspaceDashboard): WorkspaceConnector | undefined {
	return detail.value?.connectors?.find((each) => each.id === shown.sharedConnectorId);
}

/** Sign in with the Connector's own popup, opened in this click; the Dashboard opens once it is done. */
function signIn() {
	const shown = dashboard.value;
	const id = summary.value?.id ?? detail.value?.id;
	if (!shown || !id) return;
	const connector = connectorOf(shown) ?? { id: shown.sharedConnectorId, name: shown.connectorName, connectionId: null };
	void authenticateWorkspaceOAuth(id, connector, { onUpdated: () => undefined }).then((done) => done && void load());
}

const turningOn = ref(false);
async function turnOn() {
	const shown = dashboard.value;
	const id = summary.value?.id ?? detail.value?.id;
	if (!shown || !id) return;
	turningOn.value = true;
	try {
		await changeWorkspaceConnectorSettings(id, shown.sharedConnectorId, { enabled: true });
		await load();
	} catch (error) {
		toast.error((error as Error).message);
	} finally {
		turningOn.value = false;
	}
}

function act() {
	const action = blocked.value?.action;
	if (action === "sign-in") signIn();
	else if (action === "turn-on") void turnOn();
	else void load();
}

/** Messages from the frame: only from the embed host, and from this frame. */
function onMessage(event: MessageEvent) {
	const shown = phase.value;
	if (shown.kind !== "frame") return;
	const message = frameMessage(event, shown.embedOrigin || dashboardsFeature.value.embedOrigin, frame.value?.contentWindow);
	if (!message) return;
	if (message.kind === "route") currentPath.value = message.path;
	else block(message.reason);
}
addEventListener("message", onMessage);
onBeforeUnmount(() => removeEventListener("message", onMessage));

// Another tab opened a Dashboard of another site: this frame would now show that site's pages.
watch(
	() => tabs.paused.value,
	(paused) => {
		if (paused && phase.value.kind === "frame") phase.value = { kind: "paused" };
	},
);

/**
 * Back on the tab, or a frame that failed to load: the Dashboard is read again, so one the
 * person lost meanwhile (removed from the workspace, the Dashboard deleted) closes.
 */
async function recheck() {
	const shown = dashboard.value;
	const id = summary.value?.id ?? detail.value?.id;
	if (document.visibilityState !== "visible" || !shown || !id || phase.value.kind === "missing") return;
	try {
		const fresh = await getDashboard(id, shown.id);
		dashboard.value = fresh;
	} catch (error) {
		if (isGone(error)) gone();
	}
}
document.addEventListener("visibilitychange", recheck);
onBeforeUnmount(() => document.removeEventListener("visibilitychange", recheck));

function edit() {
	const shown = dashboard.value;
	const id = summary.value?.id ?? detail.value?.id;
	if (!shown || !id) return;
	openWorkspaceDialog({
		kind: "dashboard",
		workspace: detail.value ?? { id, connectors: [] },
		dashboard: shown,
		onSaved: (saved) => {
			const moved = saved.path !== shown.path || saved.sharedConnectorId !== shown.sharedConnectorId;
			dashboard.value = saved;
			if (moved) void load();
		},
		onConnectorAdded: (connector) => {
			if (detail.value) detail.value = { ...detail.value, connectors: [...(detail.value.connectors ?? []).filter((each) => each.id !== connector.id), connector] };
		},
	});
}

function askDelete() {
	const shown = dashboard.value;
	const id = summary.value?.id ?? detail.value?.id;
	const slug = workspace.value?.slug ?? props.workspaceKey;
	if (!shown || !id) return;
	dialog.danger({
		title: "Delete this dashboard?",
		message: `“${shown.title}” leaves this workspace for everyone. Chats in the workspace are kept, those asked from it too.`,
		onConfirm: async () => {
			await deleteDashboard(id, shown.id);
			toast.success(`Deleted “${shown.title}”`);
			showWorkspace(slug);
		},
	});
}

const menu = computed(() => [
	{ label: "Edit", icon: "lucide-pencil", onClick: edit },
	{ label: "Delete", icon: "lucide-trash-2", theme: "red" as const, onClick: askDelete },
]);

const crumbs = computed(() => {
	const shown = workspace.value;
	if (!shown) return null;
	return { parent: { label: shown.name, href: workspaceHref(shown.slug), onClick: () => showWorkspace(shown.slug) }, current: heading.value?.title };
});

/** The chat beside the Dashboard: closed at first. Below lg it covers the page, which then takes no focus or clicks. */
const chatOpen = ref(false);
const chatToggle = ref<{ $el?: HTMLElement }>();
const wide = matchMedia("(min-width: 1024px)");
const beside = ref(wide.matches);

// Observe after Reka mounts so it measures the new desktop width before restoring the chat panel.
let viewport: ResizeObserver | undefined;
onMounted(() => {
	viewport = new ResizeObserver(() => (beside.value = wide.matches));
	viewport.observe(document.documentElement);
});
onBeforeUnmount(() => viewport?.disconnect());
const covered = computed(() => chatOpen.value && !beside.value);

// Reopen at the last desktop width on this dashboard. A full-screen chat never changes it.
const split = computed(() => chatOpen.value && beside.value);
const chatPanel = shallowRef<HTMLElement>();
let chatWidth: number | undefined;
const initialChatWidth = () => chatWidth ?? Math.min(600, Math.max(380, window.innerWidth * 0.38));

function rememberWidth(width: number) {
	if (wide.matches) chatWidth = width;
}

function closeChat() {
	chatOpen.value = false;
	void nextTick(() => chatToggle.value?.$el?.focus({ preventScroll: true }));
}

/** The sidebar's tree follows the Dashboard as it loads or is saved: a new title shows there too. */
watch(dashboard, (now) => {
	if (now && summary.value) rememberDashboard(summary.value.id, now);
});

void load();
onBeforeUnmount(() => {
	asked++;
	tabs.release();
});
</script>

<template>
	<!-- Keep the frame mounted across layout changes. Its launch URL works only once. -->
	<SplitterGroup direction="horizontal" :keyboard-resize-by="2" class="min-h-0 min-w-0 flex-1" data-slot="dashboard-page">
		<SplitterPanel id="dashboard-main" :order="1" :min-size="40" class="flex min-w-0 flex-col" :inert="covered || undefined">
			<header data-slot="chat-header" class="flex min-h-12 shrink-0 border-b border-outline-gray-1">
				<div class="flex min-w-0 flex-1 items-center gap-2 px-4 sm:px-5">
					<slot name="start" />
					<nav class="flex min-w-0 flex-1" aria-label="Breadcrumb" data-slot="dashboard-breadcrumb">
						<h1 class="sr-only">{{ heading?.title ?? "Dashboard" }}</h1>
						<Breadcrumbs v-if="crumbs && crumbs.current" class="-ml-0.5 [&_a>span]:truncate [&_a]:min-w-0 [&_a]:max-w-[50%]" :items="[crumbs.parent, { label: crumbs.current }]">
							<template #prefix="{ item }">
								<WorkspaceIcon v-if="!item.href && heading?.icon" :name="heading.icon" class="mr-1.5 size-4 shrink-0 text-ink-gray-6" />
							</template>
						</Breadcrumbs>
						<!-- Loading: "Workspace / bar", drawn here, so the trail does not jump when the title comes. -->
						<div v-else class="flex min-w-0 items-center text-lg-medium leading-tighter">
							<span class="truncate px-0.5 py-1 text-ink-gray-5">{{ workspace?.name ?? "" }}</span>
							<span class="mx-0.5 text-base text-ink-gray-4" aria-hidden="true">/</span>
							<span class="flex h-[1lh] items-center px-0.5"><Skeleton class="h-4 w-40 max-w-full rounded-4" /></span>
						</div>
					</nav>
					<div v-if="phase.kind !== 'missing'" class="flex shrink-0 items-center gap-0.5 [@media(pointer:coarse)]:gap-3">
						<Button
							variant="ghost"
							icon="lucide-rotate-ccw"
							aria-label="Reload dashboard"
							title="Reload dashboard"
							class="touch-target !text-ink-gray-6"
							:disabled="!dashboard || phase.kind === 'loading'"
							data-slot="dashboard-reload"
							@click="reload"
						/>
						<a
							v-if="openInFrappe"
							:href="openInFrappe"
							target="_blank"
							rel="noopener noreferrer"
							class="dashboard-icon touch-target"
							aria-label="Open in Frappe"
							title="Open in Frappe"
							data-slot="dashboard-open-in-frappe"
						>
							<span class="lucide-external-link size-4" aria-hidden="true" />
						</a>
						<Dropdown v-if="editable && dashboard" :options="menu" align="end">
							<template #trigger>
								<Button variant="ghost" icon="lucide-ellipsis" aria-label="Dashboard actions" class="touch-target !text-ink-gray-6" data-slot="dashboard-menu" />
							</template>
						</Dropdown>
						<Button
							ref="chatToggle"
							:variant="chatOpen ? 'subtle' : 'ghost'"
							icon-left="lucide-message-square"
							label="Chat"
							class="touch-target ml-1"
							:aria-pressed="chatOpen"
							:disabled="!dashboard"
							data-slot="dashboard-chat-toggle"
							@click="chatOpen ? closeChat() : (chatOpen = true)"
						/>
					</div>
					<slot name="end" />
				</div>
			</header>

			<div class="relative min-h-0 flex-1 bg-surface-gray-1" data-slot="dashboard-body" :data-phase="phase.kind">
				<!-- The sandbox leaves out top navigation: a Frappe page can never take the Ponder tab to another address. -->
				<iframe
					v-if="phase.kind === 'frame' && dashboard"
					ref="frame"
					:key="phase.launchUrl"
					:src="phase.launchUrl"
					:title="dashboard.title"
					class="h-full w-full border-0 bg-white"
					referrerpolicy="no-referrer"
					sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals"
					data-slot="dashboard-frame"
					@error="recheck"
				/>
				<div v-else class="flex h-full items-center justify-center overflow-y-auto px-4">
					<div v-if="phase.kind === 'loading'" class="flex flex-col items-center gap-3 text-ink-gray-6" role="status" data-slot="dashboard-loading">
						<LoadingIndicator class="size-5 text-ink-gray-5" />
						<span class="text-p-sm">Opening dashboard…</span>
					</div>
					<EmptyState v-else-if="phase.kind === 'missing'" icon="lucide-circle-alert" title="No dashboard here" body="It was deleted, or it isn't shared with you.">
						<Button v-if="workspace" variant="solid" theme="gray" label="Back to workspace" @click="showWorkspace(workspace.slug)" />
						<Button v-else variant="solid" theme="gray" label="New chat" @click="emit('newChat')" />
					</EmptyState>
					<EmptyState v-else-if="phase.kind === 'failed'" icon="lucide-circle-alert" title="This dashboard could not load" :body="phase.message" alert>
						<Button variant="solid" theme="gray" label="Try again" @click="load" />
					</EmptyState>
					<EmptyState
						v-else-if="phase.kind === 'paused'"
						icon="lucide-circle-pause"
						title="Another Frappe site was opened in another tab"
						body="Dashboards show one Frappe site at a time in this browser. Reload this one to show it here again."
						data-slot="dashboard-paused"
					>
						<Button variant="solid" theme="gray" icon-left="lucide-rotate-ccw" label="Reload this dashboard" @click="reload" />
					</EmptyState>
					<EmptyState
						v-else-if="blocked"
						:icon="blocked.action === null ? 'lucide-shield-alert' : 'lucide-plug'"
						:title="blocked.title"
						:body="blocked.message"
						data-slot="dashboard-blocked"
						:data-reason="phase.kind === 'blocked' ? phase.reason : undefined"
					>
						<div class="flex flex-wrap items-center justify-center gap-2">
							<Button v-if="blocked.action" variant="solid" theme="gray" :label="blocked.actionLabel" :loading="turningOn" data-slot="dashboard-fix" @click="act" />
							<Button v-if="phase.kind === 'blocked' && phase.reason === 'error'" variant="subtle" label="Sign in again" @click="signIn" />
							<a
								v-if="blocked.action === null && openInFrappe"
								:href="openInFrappe"
								target="_blank"
								rel="noopener noreferrer"
								class="inline-flex h-7 items-center gap-1.5 rounded-4 bg-surface-gray-7 px-2 text-base text-ink-white hover:bg-surface-gray-6"
							>
								Open in Frappe<span class="lucide-external-link size-3.5" aria-hidden="true" />
							</a>
						</div>
					</EmptyState>
				</div>
			</div>
		</SplitterPanel>

		<!-- Keep the handle mounted so Reka can bind its keyboard controls when the split opens. -->
		<SplitterResizeHandle
			v-show="split"
			:disabled="!split"
			aria-label="Resize dashboard chat"
			aria-orientation="vertical"
			title="Drag to resize chat"
			class="chat-divider relative z-10 -me-px w-px shrink-0 bg-[var(--outline-gray-1)] focus-visible:outline-none"
		/>
		<template v-if="chatOpen && dashboard && workspace">
			<SplitterPanel
				v-if="beside"
				id="dashboard-chat-panel"
				:order="2"
				size-unit="px"
				:default-size="initialChatWidth()"
				:min-size="380"
				:max-size="720"
				class="min-w-[380px] max-w-[720px]"
				@resize="rememberWidth"
			>
				<div ref="chatPanel" class="flex h-full" />
			</SplitterPanel>
			<!-- Moving the mounted chat between its desktop panel and the mobile overlay keeps the draft and any streaming reply. -->
			<Teleport :to="chatPanel ?? 'body'" :disabled="!chatPanel">
				<DashboardChatDrawer :workspace="workspace" :dashboard="dashboard" :current-path="currentPath" @close="closeChat" />
			</Teleport>
		</template>
	</SplitterGroup>
</template>

<style scoped>
/* Extend the hit area over the iframe so it never takes the initial pointer press. */
.chat-divider::before {
	content: "";
	position: absolute;
	inset: 0 -5px;
	cursor: ew-resize;
}
.chat-divider::after {
	content: "";
	position: absolute;
	top: 50%;
	left: -1px;
	width: 3px;
	height: 1.5rem;
	transform: translateY(-50%);
	border-radius: 2px;
	background: var(--outline-gray-3);
}
.chat-divider:is(:focus-visible, [data-state="hover"], [data-state="drag"]) {
	background: var(--outline-gray-4);
}
.chat-divider:is(:focus-visible, [data-state="hover"], [data-state="drag"])::after {
	background: var(--ink-gray-6);
}
@media (pointer: coarse) {
	.chat-divider::before {
		inset-inline: -15px;
	}
}

/* A link styled as frappe-ui's ghost icon Button, as the side panel's (SidePanel.vue). */
.dashboard-icon {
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
	.dashboard-icon:hover {
		background: var(--surface-gray-3);
	}
}
.dashboard-icon:active {
	background: var(--surface-gray-4);
}
.dashboard-icon:focus-visible {
	outline: none;
	box-shadow: 0 0 0 2px var(--outline-gray-3);
}
</style>
