<script setup lang="ts">
import { displayName } from "../shared/display-name";
import { Button, Skeleton } from "frappe-ui";
import { toast } from "./toasts";
import { provideFileViewer } from "frappe-ui-ai-elements";
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { dashboardsFeature, me, refreshCredits, signOut } from "./account";
import BreadcrumbsStandIn from "./BreadcrumbsStandIn.vue";
import { ALL_SETTINGS_TABS, isOrgAdminTab, openSettings, settings, type SettingsTab } from "./settings/state";
import ChatView from "./ChatView.vue";
import { pendingDialog } from "./dialogs";
import ThreadSkeleton from "./ThreadSkeleton.vue";
import { modelMenuAsked } from "./models";
import { useKeyboardFrame } from "./keyboard";
import { once } from "./once";
import SidebarHeaderControls from "./SidebarHeaderControls.vue";
import SidebarPlaceholder from "./SidebarPlaceholder.vue";
import { useSidebarShortcut } from "./sidebar";
import { afterLoad, prefetchChat } from "./preload";
import { closePanel, panelInDrawer, panelItem, viewInPanel } from "./side-panel/panel";
import ResizableSplitPanel from "./side-panel/ResizableSplitPanel.vue";
import { useThemeMenu } from "./theme-menu";
import { useThreads } from "./threads";
import { openWorkspaceDialog, workspaceDialog, workspaceDialogUsed } from "./workspaces/dialogs";
import { handOver, type FirstMessage } from "./workspaces/first-message";
import {
	dashboardInUrl,
	dropDashboardKey,
	openDashboardKey,
	openWorkspace,
	openWorkspaceKey,
	showDashboard,
	showWorkspace,
	workspaceById,
	workspaceHref,
	workspaceInUrl,
} from "./workspaces/store";
import { takeDashboardAfterSignIn } from "./workspaces/sign-in-return";
import DashboardPlaceholder from "./workspaces/DashboardPlaceholder.vue";
import WorkspacePlaceholder from "./workspaces/WorkspacePlaceholder.vue";

/**
 * The signed-in shell: workspaces and chats in a sidebar (a bottom sheet on phones), and the
 * open chat or a workspace. The header at the top of the sidebar opens the account menu, as on
 * /admin. Memory and connectors are tabs in Settings.
 */
const { current, currentThread, currentWorkspace, messages, running, failed, loading, revision, refresh, open, resume, start } = useThreads();
// What answers a tap at once while the code it opens loads (stand-ins.ts): one small chunk,
// fetched once the page has drawn.
const loadStandIns = once(() => import("./stand-ins"));
const standIn = <K extends keyof Awaited<ReturnType<typeof loadStandIns>>>(name: K) => defineAsyncComponent(() => loadStandIns().then((module) => module[name]));
const SettingsPlaceholder = standIn("SettingsPlaceholder");
const PanelPlaceholder = standIn("PanelPlaceholder");
const DialogPlaceholder = standIn("DialogPlaceholder");
const WorkspaceDialogPlaceholder = standIn("WorkspaceDialogPlaceholder");
onMounted(() => void loadStandIns().catch(() => undefined));
// What the first page does not show loads when it opens: Settings and the side panel.
// Until each is here, its stand-in in its shape answers the tap. The overlays wait 100ms
// first, so a quick load never flashes one.
const SettingsModal = defineAsyncComponent({ loader: () => import("./settings/SettingsModal.vue"), loadingComponent: SettingsPlaceholder, delay: 100 });
const SidePanel = defineAsyncComponent({ loader: () => import("./side-panel/SidePanel.vue"), loadingComponent: PanelPlaceholder, delay: 100 });
// A workspace page, and the workspace dialogs (New workspace, Edit, Share), the same way.
// The page's stand-in comes with the first code: a workspace link draws its header at once.
const WorkspacePage = defineAsyncComponent({ loader: () => import("./workspaces/WorkspacePage.vue"), loadingComponent: WorkspacePlaceholder, delay: 0 });
const WorkspaceDialogs = defineAsyncComponent({ loader: () => import("./workspaces/WorkspaceDialogs.vue"), loadingComponent: WorkspaceDialogPlaceholder, delay: 100 });
// A Dashboard, full width (?w=<slug>&d=<slug>), its own chunk with its chat drawer; its header and body show at once meanwhile.
const DashboardPage = defineAsyncComponent({ loader: () => import("./workspaces/DashboardPage.vue"), loadingComponent: DashboardPlaceholder, delay: 0 });
// Each stays once it has opened, so it can play its closing transition.
const settingsUsed = ref(false);
const panelUsed = ref(false);
watch(
	() => settings.open,
	(open) => open && (settingsUsed.value = true),
	{ immediate: true },
);
watch(panelItem, (item) => item && (panelUsed.value = true), { immediate: true });
// Settings' own shortcut, Cmd+Shift+, (Ctrl+Shift+,), lives in its dialog. Until the dialog has loaded, this opens it.
function settingsShortcut(event: KeyboardEvent) {
	if (settingsUsed.value || !(event.metaKey || event.ctrlKey) || !event.shiftKey || event.code !== "Comma") return;
	event.preventDefault();
	openSettings();
}
addEventListener("keydown", settingsShortcut);
onBeforeUnmount(() => removeEventListener("keydown", settingsShortcut));
// The chat's own code for replies (the AI SDK, and the Markdown, maths and code renderers)
// downloads once the page has loaded, its font and pictures too, so it never slows the first
// screen. It runs when typing a message or pointing at a chat (preload.ts).
onMounted(() => afterLoad(prefetchChat));
// Tailwind's md: the sidebar shows from here; below it, the bottom sheet.
/**
 * While a phone's keyboard is up on iOS Safari, the shell fills only the part of the screen
 * above it (keyboard.ts), so the message box of a chat or a workspace sits on the keyboard and
 * the header stays in view. Elsewhere it fills the screen (100dvh).
 */
const keyboard = useKeyboardFrame();
const keyboardStyle = computed(() => (keyboard.value ? { height: `${keyboard.value.height}px`, transform: `translateY(${keyboard.value.top}px)` } : undefined));
// Keep portalled sheets framed above the iOS software keyboard when open.
watch(
	keyboard,
	(frame) => {
		const el = document.documentElement;
		const root = el.style;
		if (!frame) {
			el.removeAttribute("data-keyboard-open");
			root.removeProperty("--keyboard-inset-bottom");
			root.removeProperty("--keyboard-sheet-max-h");
			return;
		}
		const inset = Math.max(0, el.clientHeight - (frame.top + frame.height));
		const maxSheet = Math.max(0, Math.min(Math.round(frame.height - 8), Math.round(frame.height * 0.95)));
		el.setAttribute("data-keyboard-open", "true");
		root.setProperty("--keyboard-inset-bottom", `${inset}px`);
		root.setProperty("--keyboard-sheet-max-h", `${maxSheet}px`);
	},
	{ immediate: true },
);
onBeforeUnmount(() => {
	document.documentElement.removeAttribute("data-keyboard-open");
	document.documentElement.style.removeProperty("--keyboard-inset-bottom");
	document.documentElement.style.removeProperty("--keyboard-sheet-max-h");
});
const wideScreen = matchMedia("(min-width: 768px)");
const wide = ref(wideScreen.matches);
const onWidth = () => (wide.value = wideScreen.matches);
wideScreen.addEventListener("change", onWidth);
onBeforeUnmount(() => wideScreen.removeEventListener("change", onWidth));
useSidebarShortcut(() => wide.value);
// Below Tailwind's lg the side panel covers the page (ResizableSplitPanel.vue): what is behind it takes
// no focus and no clicks until it closes.
const sidePanelOpen = computed(() => Boolean(panelItem.value) && !panelInDrawer.value);
const panelCovers = ref(false);
// The chats (ChatsPanel.vue), their own chunk. A wide screen fetches it beside the first code
// (boot-page.ts). Until it is here, the sidebar or the sheet shows its layout with skeleton rows
// (SidebarPlaceholder.vue), so nothing moves.
const loadChatsPanel = once(() => import("./ChatsPanel.vue").then((module) => module.default));
const ChatsPanel = defineAsyncComponent({ loader: loadChatsPanel, loadingComponent: SidebarPlaceholder, delay: 0 });
// On a phone: a bottom sheet, loaded the first time it opens, or once the page has loaded on a narrow screen.
const loadBottomSheet = once(() => import("./bottom-sheet").then((module) => module.BottomSheet));
const BottomSheet = defineAsyncComponent(loadBottomSheet);
const sheetOpen = ref(false);
const sheetUsed = ref(false);
let sheetOpener: HTMLElement | null = null;

function openSheet(event?: MouseEvent) {
	const trigger = event?.currentTarget;
	sheetOpener = trigger instanceof HTMLElement ? trigger : document.activeElement instanceof HTMLElement ? document.activeElement : null;
	sheetOpen.value = true;
}

watch(sheetOpen, (open) => {
	if (open) {
		sheetUsed.value = true;
		return;
	}
	const opener = sheetOpener;
	sheetOpener = null;
	if (opener?.isConnected) requestAnimationFrame(() => opener.focus({ preventScroll: true }));
});
// A dialog opened from a row's menu in the sheet takes its place, and the focus.
watch(
	() => workspaceDialog.open,
	(open) => {
		if (!open || !sheetOpen.value) return;
		sheetOpener = null;
		sheetOpen.value = false;
	},
);
onMounted(() => afterLoad(() => !wide.value && void Promise.all([loadBottomSheet(), loadChatsPanel()]).catch(() => undefined)));
// A request for more credits that waits for an answer: the page checks on it (CreditRequestWatch.vue,
// loaded then). It stays once mounted, to say when the answer comes.
const CreditRequestWatch = defineAsyncComponent(() => import("./CreditRequestWatch.vue"));
const requestWaited = ref(false);
watch(
	() => me.value?.credits.request?.status === "pending",
	(pending) => pending && (requestWaited.value = true),
	{ immediate: true },
);
// Files in the chat (attachments, images from Python) open in the side panel.
provideFileViewer(viewInPanel);
// The main area shows the open chat, or a workspace (?w=<slug>, workspaces/store.ts).
// Back and Forward change the page under Settings, so Settings follows that page's URL: open on its
// tab, or closed. It keeps no history of its own.
addEventListener("popstate", () => {
	const tab = settingsTabInUrl();
	if (tab) openSettings(tab, settingsItemInUrl(tab));
	else settings.open = false;
	openWorkspaceKey.value = workspaceInUrl();
	openDashboardKey.value = dashboardsFeature.value.enabled ? dashboardInUrl() : "";
	openOldMemoryLink();
});
// A Dashboard's address on a server without Dashboards opens its workspace's page.
if (!dashboardsFeature.value.enabled && openDashboardKey.value) dropDashboardKey();
function activeSettingsPerson(tab: SettingsTab): string | null {
	if (tab === "people") return settings.person;
	if (tab === "activity") return settings.activityPerson;
	return null;
}

function activeSettingsUrl(): readonly [string | false, string | null, string | null, string | null, string | null] {
	if (!settings.open) return [false, null, null, null, null];
	const { tab } = settings;
	return [
		tab,
		tab === "schedules" ? settings.schedule : null,
		activeSettingsPerson(tab),
		tab === "org-teams" || tab === "teams" ? settings.team : null,
		tab === "skills" ? settings.skill : null,
	];
}

// Open Settings puts its tab and active detail item in the URL (?settings=people&person=<id>),
// so reloads and redirected /admin/* links open the exact view.
watch(activeSettingsUrl, ([tab, schedule, person, team, skill]) => {
	const url = new URL(location.href);
	const sync = (key: string, value: string | false | null) => (value ? url.searchParams.set(key, value) : url.searchParams.delete(key));
	sync("settings", tab);
	sync("schedule", schedule);
	sync("person", person);
	sync("team", team);
	sync("skill", skill);
	history.replaceState(history.state, "", url);
});
const page = computed(() => (!openWorkspaceKey.value ? "chat" : dashboardsFeature.value.enabled && openDashboardKey.value ? "dashboard" : "workspace"));
// The side panel shows a file or an artifact of the open chat or workspace, so it closes when that changes.
watch([current, page, openWorkspaceKey, openDashboardKey], closePanel);
/**
 * The open Dashboard's page mounts again for another Dashboard, so its chat starts anew. Its key
 * is the Dashboard's id when the sidebar knows it, so a link by id that gets its slug stays mounted.
 */
const dashboardPageKey = computed(() => {
	const workspace = openWorkspace.value;
	const key = openDashboardKey.value;
	const dashboard = workspace?.dashboards.find((each) => each.slug === key || each.id === key);
	return workspace && dashboard ? `${workspace.id}:${dashboard.id}` : `${openWorkspaceKey.value}:${key}`;
});
// Back to the chat from a workspace, by a click or by Back: its chat mounts again,
// with the messages it has now, not the ones it opened with. Before the render, so it never
// draws the older ones.
watch(page, (now, before) => now === "chat" && before !== "chat" && resume());
// A chat in a workspace says so in its header, in frappe-ui's Breadcrumbs: "Dialysis unit /
// Exit-site care", back to the workspace. The workspace's link keeps its URL, for a new tab; a
// plain click opens it in this page. Breadcrumbs is its own chunk (breadcrumbs.ts), and its
// stand-in draws the same until it is here.
const crumbs = computed(() => {
	const workspace = currentThread.value ? workspaceById(currentWorkspace.value) : undefined;
	if (!workspace || !currentThread.value) return null;
	return { parent: { label: workspace.name, href: workspaceHref(workspace.slug), onClick: () => showWorkspace(workspace.slug) }, current: currentThread.value.title };
});
const Breadcrumbs = shallowRef<typeof import("./breadcrumbs").Breadcrumbs>();
const loadBreadcrumbs = once(() => import("./breadcrumbs").then((module) => (Breadcrumbs.value = module.Breadcrumbs)));
watch(crumbs, (shown) => shown && void loadBreadcrumbs().catch(() => undefined), { immediate: true });
// A tap on the model button before its menu's code came (models.ts) is for that chat only.
watch(current, () => (modelMenuAsked.value = false));

/** Memory was a page of its own (?view=memory) before it moved into Settings: an older link opens Settings on Memory, and the URL loses it. */
function openOldMemoryLink() {
	const url = new URL(location.href);
	if (url.searchParams.get("view") !== "memory") return;
	url.searchParams.delete("view");
	history.replaceState(history.state, "", url);
	openSettings("memory");
}
openOldMemoryLink();

const TEAM_REDIRECT_TABS = new Set<SettingsTab>(["overview", "org-teams"]);

function allowedSettingsTab(found: SettingsTab): SettingsTab {
	const account = me.value;
	if (isOrgAdminTab(found)) {
		const scope = account?.user.adminScope;
		if (scope === "org") return found;
		if (scope === "team" && TEAM_REDIRECT_TABS.has(found)) return "teams";
		return "account";
	}
	if (found === "mcp-server" && account?.mcp?.enabled !== true) return "account";
	return found;
}

function settingsTabInUrl(): SettingsTab | undefined {
	const value = new URL(location.href).searchParams.get("settings");
	const found = ALL_SETTINGS_TABS.find((tab) => tab.value === value)?.value;
	return found ? allowedSettingsTab(found) : undefined;
}

/** Detail item for the settings tab in the URL (schedule, person, team, skill, or activity filter). */
function settingsItemInUrl(tab: SettingsTab): string | null {
	const params = new URL(location.href).searchParams;
	if (tab === "schedules") return params.get("schedule");
	if (tab === "people" || tab === "activity") return params.get("person");
	if (tab === "org-teams" || tab === "teams") return params.get("team");
	if (tab === "skills") return params.get("skill");
	return null;
}

function pickWorkspace(slug: string) {
	sheetOpen.value = false;
	showWorkspace(slug);
}

function pickDashboard(workspaceSlug: string, dashboardSlug: string) {
	sheetOpen.value = false;
	showDashboard(workspaceSlug, dashboardSlug);
}

function newWorkspace() {
	sheetOpen.value = false;
	openWorkspaceDialog({ kind: "new", onMade: pickWorkspace });
}

/** A question on a workspace page: a new chat in that workspace, which sends it at once (first-message.ts). */
function askInWorkspace(message: FirstMessage) {
	newThread();
	handOver(current.value, message);
}

function pick(id: string) {
	sheetOpen.value = false;
	void open(id);
}

function showSettings(tab: SettingsTab = "account") {
	sheetOpen.value = false;
	openSettings(tab);
}

// ?settings=<tab> opens Settings on that tab, as a reload left it (and &schedule=<id> on that schedule).
// Back from a connector's sign-in in this tab (a phone): /?settings=connectors&connector=<id>,
// /?w=<slug>&workspace_connector=<id>, or &connector_error=<why> (server/mcp/routes.ts).
const back = new URL(location.href);
if (back.searchParams.get("settings") === "connectors") {
	const id = back.searchParams.get("connector");
	const problem = back.searchParams.get("connector_error");
	for (const key of ["settings", "connector", "connector_error"]) back.searchParams.delete(key);
	history.replaceState(history.state, "", back);
	// A Dashboard's sign-in the server refused before it knew the workspace: back to that Dashboard, which offers it again.
	const dashboard = problem ? takeDashboardAfterSignIn({ workspace: null, connector: null, failed: true }) : null;
	if (dashboard) showDashboard(dashboard.workspace, dashboard.dashboard);
	else openSettings("connectors", id);
	if (problem) toast.error(problem);
	else if (id) void import("./connectors/api").then(({ loadConnectors }) => loadConnectors()).then(() => toast.success("Connected"));
} else if (back.searchParams.has("workspace_connector") || (back.searchParams.has("w") && back.searchParams.has("connector_error"))) {
	const connector = back.searchParams.get("workspace_connector");
	const problem = back.searchParams.get("connector_error");
	for (const key of ["workspace_connector", "connector_error"]) back.searchParams.delete(key);
	history.replaceState(history.state, "", back);
	if (problem) toast.error(problem);
	else if (connector) toast.success("Authenticated");
	// Started from a Dashboard's row: it opens now, or, when the sign-in failed, shows how to try again.
	const dashboard = takeDashboardAfterSignIn({ workspace: back.searchParams.get("w"), connector, failed: Boolean(problem) });
	if (dashboard) showDashboard(dashboard.workspace, dashboard.dashboard);
} else {
	const tab = settingsTabInUrl();
	if (tab) openSettings(tab, settingsItemInUrl(tab));
}

// Settings (unified dialog with Organization & System tabs for org admins, inline team management for team admins), Theme and Sign out.
const theme = useThemeMenu();
const menu = computed(() => [
	{ label: "Settings", icon: "lucide-settings", onClick: () => showSettings() },
	theme(),
	{ label: "Sign out", icon: "lucide-log-out", onClick: () => void signOut() },
]);
/** People have no name until they set one, so the start of the email stands in. */
const name = computed(() => (me.value ? displayName(me.value.user.name, me.value.user.email) : ""));

function newThread() {
	sheetOpen.value = false;
	start();
}

/** A reply finished: its place in the list and the credits left may have changed. */
function onSaved() {
	void refresh();
	void refreshCredits();
}
</script>

<template>
	<div class="contents">
		<div
			class="flex h-dvh bg-surface-base pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] pt-[env(safe-area-inset-top)] text-ink-gray-8"
			:style="keyboardStyle"
			data-slot="shell"
		>
			<!-- Phones get the chats in the bottom sheet, so there the sidebar is not drawn at all, not only hidden. -->
			<ChatsPanel
				v-if="wide"
				:inert="panelCovers"
				:name="name"
				:menu="menu"
				:highlight="page === 'chat'"
				:highlight-workspace="page === 'workspace'"
				:highlight-dashboard="page === 'dashboard'"
				@select="pick"
				@new-chat="newThread"
				@select-workspace="pickWorkspace"
				@select-dashboard="pickDashboard"
				@new-workspace="newWorkspace"
				@open-usage="showSettings('usage')"
			/>

			<!-- The page's main landmark alongside the shared resizable side panel. -->
			<ResizableSplitPanel
				:open="sidePanelOpen"
				main-id="shell-main"
				panel-id="shell-side-panel"
				:default-width="480"
				:min-width="380"
				:max-width="720"
				resize-label="Resize side panel"
				resize-title="Drag to resize side panel"
				data-slot="shell-split"
				@covered-change="panelCovers = $event"
			>
				<template #main>
					<main class="flex min-h-0 min-w-0 flex-1 flex-col" data-slot="chat-column" :inert="panelCovers || undefined">
						<!-- A Dashboard draws its own header too, full width, and its chat beside it. -->
						<DashboardPage v-if="page === 'dashboard'" :key="dashboardPageKey" :workspace-key="openWorkspaceKey" :dashboard-key="openDashboardKey" @new-chat="newThread">
							<template #start>
								<SidebarHeaderControls flush @new-chat="newThread" />
								<Button
									class="-ml-1.5 md:hidden relative after:absolute after:-inset-2 after:content-['']"
									variant="ghost"
									icon="lucide-panel-left"
									aria-label="Chats"
									@click="openSheet($event)"
								/>
							</template>
						</DashboardPage>
						<!-- A workspace draws its own header, wider, for its side panel. -->
						<WorkspacePage
							v-else-if="page === 'workspace'"
							:slug-or-id="openWorkspaceKey"
							:key="openWorkspace?.id ?? openWorkspaceKey"
							@open-chat="pick"
							@ask="askInWorkspace"
							@deleted="newThread"
							@new-chat="newThread"
						>
							<template #rail><SidebarHeaderControls @new-chat="newThread" /></template>
							<template #start
								><Button
									class="-ml-1.5 md:hidden relative after:absolute after:-inset-2 after:content-['']"
									variant="ghost"
									icon="lucide-panel-left"
									aria-label="Chats"
									@click="openSheet($event)"
							/></template>
							<template #end
								><Button
									class="-mr-1.5 md:hidden relative after:absolute after:-inset-x-1 after:-inset-y-2 after:content-['']"
									variant="ghost"
									icon="lucide-square-pen"
									aria-label="New chat"
									@click="newThread"
							/></template>
						</WorkspacePage>
						<template v-else>
							<!-- The title sits in the same 720px column as the chat, so it shares its leading edge.
					     On phones the icon buttons pull out by their inner padding, so their glyphs sit on that edge too. -->
							<header data-slot="chat-header" class="chat-header-grid flex min-h-12 shrink-0 border-b border-outline-gray-1">
								<SidebarHeaderControls @new-chat="newThread" />
								<div class="scroll-gutter-match flex items-center gap-2 md:col-start-2">
									<Button
										class="-ml-1.5 md:hidden relative after:absolute after:-inset-2 after:content-['']"
										variant="ghost"
										icon="lucide-panel-left"
										aria-label="Chats"
										@click="openSheet($event)"
									/>
									<div v-if="loading && !currentThread" class="flex h-[1lh] min-w-0 flex-1 items-center text-lg-semibold"><Skeleton class="h-4 w-48 max-w-full rounded-4" /></div>
									<!-- frappe-ui's Breadcrumbs, as on /admin. Its parent crumb would keep its full width, so here it
							     takes at most half the line and truncates; the chat's title takes the rest. The title is also
							     the page's heading for screen readers, as the h1 below is in a chat with no workspace. -->
									<nav v-else-if="crumbs" class="flex min-w-0 flex-1" aria-label="Breadcrumb" data-slot="chat-breadcrumb">
										<h1 class="sr-only">{{ crumbs.current }}</h1>
										<component
											:is="Breadcrumbs"
											v-if="Breadcrumbs"
											class="-ml-0.5 [&_a>span]:truncate [&_a]:min-w-0 [&_a]:max-w-[50%]"
											:items="[crumbs.parent, { label: crumbs.current }]"
										/>
										<BreadcrumbsStandIn v-else class="-ml-0.5 [&_a>span]:truncate [&_a]:min-w-0 [&_a]:max-w-[50%]" :parent="crumbs.parent" :current="crumbs.current" />
									</nav>
									<h1 v-else class="min-w-0 flex-1 truncate text-lg-semibold text-ink-gray-9" :class="{ 'md:sr-only': !currentThread }">
										{{ currentThread?.title ?? "New chat" }}
									</h1>
									<!-- A schedule's run: the way back to the schedule that made this chat. -->
									<Button
										v-if="currentThread?.scheduleId"
										class="touch-target shrink-0 !text-ink-gray-6 md:-mr-1.5 max-md:[@media(pointer:coarse)]:mr-2"
										variant="ghost"
										icon="lucide-calendar-clock"
										aria-label="Open this chat's schedule"
										title="Open schedule"
										data-slot="chat-schedule"
										@click="openSettings('schedules', currentThread.scheduleId)"
									/>
									<Button
										class="-mr-1.5 md:hidden relative after:absolute after:-inset-2 after:content-['']"
										variant="ghost"
										icon="lucide-square-pen"
										aria-label="New chat"
										@click="newThread"
									/>
								</div>
							</header>
							<ThreadSkeleton v-if="loading" />
							<ChatView
								v-else-if="current"
								:key="`${current}:${revision}`"
								:thread-id="current"
								:initial-messages="messages"
								:running="running"
								:failed="failed"
								:workspace-id="currentWorkspace"
								@saved="onSaved"
								@refused="refreshCredits"
								@open-memory="showSettings('memory')"
							/>
						</template>
					</main>
				</template>

				<template #panel>
					<SidePanel v-if="panelUsed && !panelInDrawer" />
				</template>
			</ResizableSplitPanel>
		</div>

		<BottomSheet v-if="sheetUsed" v-model:open="sheetOpen" aria-label="Chats and workspaces">
			<ChatsPanel
				sheet
				:name="name"
				:menu="menu"
				:highlight="page === 'chat'"
				:highlight-workspace="page === 'workspace'"
				:highlight-dashboard="page === 'dashboard'"
				@select="pick"
				@new-chat="newThread"
				@select-workspace="pickWorkspace"
				@select-dashboard="pickDashboard"
				@new-workspace="newWorkspace"
				@open-usage="showSettings('usage')"
				@close="sheetOpen = false"
			/>
		</BottomSheet>

		<SettingsModal v-if="settingsUsed" @open-thread="pick" />
		<WorkspaceDialogs v-if="workspaceDialogUsed" />
		<CreditRequestWatch v-if="requestWaited" />
		<DialogPlaceholder v-if="pendingDialog" :request="pendingDialog" />
	</div>
</template>
