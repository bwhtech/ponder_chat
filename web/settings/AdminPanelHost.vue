<script setup lang="ts">
import { ScrollArea } from "frappe-ui";
import { computed, defineAsyncComponent, defineComponent, h, onBeforeUnmount, provide, reactive, ref, watch } from "vue";
import { createMemoryHistory, createRouter, routeLocationKey, routerKey } from "vue-router";
import { me } from "../account";
import { confirmDiscardSettings, SETTINGS_DIRTY_KEY, SETTINGS_TAB_KEY } from "../admin/lib/settings-guard";
import { refreshCounts, viewer } from "../admin/store";
import { dialogsWanted, loadDialogs } from "../dialogs";
import { loadToasts, toastsWanted } from "../toasts";
import { leaveGuard, openAdminPath, openSettings, settings, type AdminOrgSettingsTab, type AdminSystemSettingsTab } from "./state";

type HostedAdminTab = "teams" | AdminOrgSettingsTab | AdminSystemSettingsTab;

/**
 * Lazy host for all Admin operations and System configuration views embedded inside the
 * unified SettingsDialog. Loaded only when an org admin or team admin opens an admin panel,
 * so regular members never download admin charts or CodeMirror.
 *
 * Bridges vue-router navigation (RouterLink / useRouter / useRoute) from the existing
 * web/admin/pages/* components onto `settings` state, mounts the lazy frappe-ui Dialogs and
 * ToastsHost needed by admin actions, and wires admin unsaved-changes guards into `leaveGuard`.
 */
const props = defineProps<{
	tab: HostedAdminTab;
}>();

// Admin pages import frappe-ui's dialog and toast directly; mount both hosts lazily once an admin view opens.
dialogsWanted.value = true;
toastsWanted.value = true;
void loadDialogs().catch(() => undefined);
void loadToasts().catch(() => undefined);

const Overview = defineAsyncComponent(() => import("../admin/pages/Overview.vue"));
const Requests = defineAsyncComponent(() => import("../admin/pages/Requests.vue"));
const People = defineAsyncComponent(() => import("../admin/pages/People.vue"));
const Person = defineAsyncComponent(() => import("../admin/pages/Person.vue"));
const Teams = defineAsyncComponent(() => import("../admin/pages/Teams.vue"));
const Team = defineAsyncComponent(() => import("../admin/pages/Team.vue"));
const Skills = defineAsyncComponent(() => import("../admin/pages/Skills.vue"));
const SkillEdit = defineAsyncComponent(() => import("../admin/pages/SkillEdit.vue"));
const Tools = defineAsyncComponent(() => import("../admin/pages/Tools.vue"));
const Workspaces = defineAsyncComponent(() => import("../admin/pages/Workspaces.vue"));
const Activity = defineAsyncComponent(() => import("../admin/pages/Activity.vue"));
const GeneralPanel = defineAsyncComponent(() => import("../admin/components/GeneralPanel.vue"));
const BrandingPanel = defineAsyncComponent(() => import("../admin/components/BrandingPanel.vue"));
const SignInPanel = defineAsyncComponent(() => import("../admin/components/SignInPanel.vue"));
const EmailPanel = defineAsyncComponent(() => import("../admin/components/EmailPanel.vue"));

const adminScope = computed(() => me.value?.user.adminScope ?? null);

// Keep admin store's viewer in sync with the chat session so every admin page works without re-fetching /api/me.
watch(
	me,
	(current) => {
		viewer.value = current;
	},
	{ immediate: true },
);

// When a team admin demotes or removes themselves, Team.vue refreshes `viewer` via askViewer().
// Mirror the refreshed viewer back to `me` and exit the team detail view when adminScope is lost.
watch(viewer, (nextViewer) => {
	if (!nextViewer || !me.value || nextViewer === me.value) return;
	if (nextViewer.user.adminScope === me.value.user.adminScope) return;
	me.value = nextViewer;
	if (!nextViewer.user.adminScope && settings.team) {
		settings.team = null;
		settings.tab = "teams";
	}
});

// Wire admin system panels' and SkillEdit's unsaved-changes guard into SettingsDialog's shared leaveGuard.
const dirtyPanels = ref<Record<string, boolean>>({});
let pendingConfirm: Promise<boolean> | null = null;

provide(SETTINGS_DIRTY_KEY, (name, dirty) => {
	dirtyPanels.value = { ...dirtyPanels.value, [name]: dirty };
});

provide(SETTINGS_TAB_KEY, (next) => {
	if (next === "general" || next === "branding" || next === "sign-in" || next === "email") {
		if (next === props.tab) return;
		adminLeaveGuard(() => openSettings(next));
	}
});

const hasUnsavedChanges = computed(() => Object.values(dirtyPanels.value).some(Boolean));

async function askDiscard(): Promise<boolean> {
	if (!pendingConfirm) {
		pendingConfirm = (async () => {
			await loadDialogs().catch(() => undefined);
			return confirmDiscardSettings();
		})().finally(() => {
			pendingConfirm = null;
		});
	}
	return pendingConfirm;
}

const adminLeaveGuard = (leave: () => void) => {
	if (!hasUnsavedChanges.value) {
		leave();
		return;
	}
	void askDiscard().then((discard) => {
		if (!discard) return;
		dirtyPanels.value = {};
		leave();
	});
};

watch(
	hasUnsavedChanges,
	(dirty) => {
		if (dirty) leaveGuard.value = adminLeaveGuard;
		else if (leaveGuard.value === adminLeaveGuard) leaveGuard.value = null;
	},
	{ immediate: true },
);

// Embedded in-memory router so existing web/admin pages' RouterLink / useRouter / useRoute
// calls navigate directly between unified Settings tabs and detail views.
const Stub = defineComponent({ name: "EmbeddedRouteStub", setup: () => () => h("div") });
const embeddedRouter = createRouter({
	history: createMemoryHistory(),
	routes: [
		{ path: "/", component: Stub },
		{ path: "/requests", component: Stub },
		{ path: "/people", component: Stub },
		{ path: "/people/:id", component: Stub },
		{ path: "/teams", component: Stub },
		{ path: "/teams/:id", component: Stub },
		{ path: "/skills", component: Stub },
		{ path: "/skills/:id", component: Stub },
		{ path: "/tools", component: Stub },
		{ path: "/workspaces", component: Stub },
		{ path: "/activity", component: Stub },
		{ path: "/settings", component: Stub },
		{ path: "/:path(.*)*", component: Stub },
	],
});

let syncingFromSettings = false;
const stopBeforeEach = embeddedRouter.beforeEach(async (to) => {
	if (syncingFromSettings) return true;
	if (hasUnsavedChanges.value) {
		const discard = await askDiscard();
		if (!discard) return false;
		dirtyPanels.value = {};
	}
	const query: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(to.query)) {
		if (typeof value === "string") query[key] = value;
	}
	openAdminPath({ path: to.path, query }, adminScope.value);
	return true;
});

const ROUTE_RESOLVERS: Record<HostedAdminTab, () => string> = {
	overview: () => "/",
	requests: () => "/requests",
	people: () => (settings.person ? `/people/${encodeURIComponent(settings.person)}` : "/people"),
	teams: () => (settings.team ? `/teams/${encodeURIComponent(settings.team)}` : "/teams"),
	"org-teams": () => (settings.team ? `/teams/${encodeURIComponent(settings.team)}` : "/teams"),
	skills: () => (settings.skill ? `/skills/${encodeURIComponent(settings.skill)}` : "/skills"),
	tools: () => "/tools",
	workspaces: () => "/workspaces",
	activity: () => (settings.activityPerson ? `/activity?person=${encodeURIComponent(settings.activityPerson)}` : "/activity"),
	general: () => "/settings",
	branding: () => "/settings",
	"sign-in": () => "/settings",
	email: () => "/settings",
};

function routePathForState(): string {
	return ROUTE_RESOLVERS[props.tab]();
}

watch(
	() => [props.tab, settings.person, settings.team, settings.skill, settings.activityPerson] as const,
	async () => {
		const target = routePathForState();
		if (embeddedRouter.currentRoute.value.fullPath === target) return;
		syncingFromSettings = true;
		try {
			await embeddedRouter.replace(target);
		} finally {
			syncingFromSettings = false;
		}
	},
	{ immediate: true },
);

const reactiveRoute = reactive({
	path: computed(() => embeddedRouter.currentRoute.value.path),
	fullPath: computed(() => embeddedRouter.currentRoute.value.fullPath),
	query: computed(() => embeddedRouter.currentRoute.value.query),
	params: computed(() => embeddedRouter.currentRoute.value.params),
	matched: computed(() => embeddedRouter.currentRoute.value.matched),
	name: computed(() => embeddedRouter.currentRoute.value.name),
	hash: computed(() => embeddedRouter.currentRoute.value.hash),
	redirectedFrom: computed(() => embeddedRouter.currentRoute.value.redirectedFrom),
	meta: computed(() => embeddedRouter.currentRoute.value.meta),
});

provide(routerKey, embeddedRouter);
provide(routeLocationKey, reactiveRoute);

// Refresh sidebar counts when navigating across admin ops views.
watch(
	() => props.tab,
	() => {
		if (adminScope.value === "org") void refreshCounts().catch(() => undefined);
	},
	{ immediate: true },
);

onBeforeUnmount(() => {
	stopBeforeEach();
	if (leaveGuard.value === adminLeaveGuard) leaveGuard.value = null;
});

const isSystemPanel = computed(() => props.tab === "general" || props.tab === "branding" || props.tab === "sign-in" || props.tab === "email");
</script>

<template>
	<!-- System configuration panels already compose PanelHeader + PanelBody -->
	<GeneralPanel v-if="tab === 'general'" />
	<BrandingPanel v-else-if="tab === 'branding'" />
	<SignInPanel v-else-if="tab === 'sign-in'" />
	<EmailPanel v-else-if="tab === 'email'" />

	<!-- Admin operations pages render in a scrollable full-width dialog pane -->
	<ScrollArea v-else-if="!isSystemPanel" class="min-h-0 flex-1" viewport-class="h-full" data-slot="admin-dialog-panel">
		<Overview v-if="tab === 'overview'" />
		<Requests v-else-if="tab === 'requests'" />
		<Person v-else-if="tab === 'people' && settings.person" :key="settings.person" :id="settings.person" />
		<People v-else-if="tab === 'people'" />
		<Team v-else-if="(tab === 'org-teams' || tab === 'teams') && settings.team" :key="settings.team" :id="settings.team" />
		<Teams v-else-if="tab === 'org-teams'" />
		<SkillEdit v-else-if="tab === 'skills' && settings.skill" :key="settings.skill" :id="settings.skill" />
		<Skills v-else-if="tab === 'skills'" />
		<Tools v-else-if="tab === 'tools'" />
		<Workspaces v-else-if="tab === 'workspaces'" />
		<Activity v-else-if="tab === 'activity'" />
	</ScrollArea>
</template>
