<script setup lang="ts">
import { phone } from "../phone";
import WorkspaceIcon from "./icons/WorkspaceIcon.vue";
import { Button, Dropdown } from "frappe-ui";
import { computed, onBeforeUnmount, ref } from "vue";
import type { DashboardStatus } from "../../shared/dashboards";
import { dialog } from "../dialogs";
import { toast } from "../toasts";
import { authenticateWorkspaceOAuth, type WorkspaceConnector } from "./connectors";
import { deleteDashboard, withDashboard, withoutDashboard, type WorkspaceDashboard } from "./dashboards";
import { openWorkspaceDialog } from "./dialogs";
import { setupStep } from "./onboarding";
import { signsInInThisTab } from "../connectors/sign-in";
import { forgetDashboardAfterSignIn, rememberDashboardAfterSignIn } from "./sign-in-return";
import { dashboardHref, showDashboard, type WorkspaceDetail } from "./store";
import WorkspaceSetupCard from "./WorkspaceSetupCard.vue";

/**
 * The workspace's Dashboards, on its page (WorkspaceAbout.vue), oldest first, as the server
 * lists them: each opens full width. A row names its Connector's site, and says when the person
 * must connect or sign in to it first. Editors add one here, and edit or delete each from its
 * ⋯ menu; deleting keeps the chats. Empty, for an editor, it is the setup's Add dashboard card.
 */
const props = defineProps<{ workspace: WorkspaceDetail; editable: boolean; compact?: boolean }>();
const emit = defineEmits<{
	changed: [dashboards: WorkspaceDashboard[]];
	connectorAdded: [connector: WorkspaceConnector];
	connectorsChanged: [connectors: WorkspaceConnector[]];
}>();

const ADD = setupStep("dashboards");
const dashboards = computed(() => props.workspace.dashboards);

/** Each person's own connection, in a word, when it stops the Dashboard from opening. */
const STATUS_NOTE: Record<Exclude<DashboardStatus, "connected">, { text: string; tone: string }> = {
	not_connected: { text: "Not connected", tone: "text-ink-amber-8 dark:text-ink-amber-7" },
	needs_sign_in: { text: "Sign-in ended", tone: "text-ink-amber-8 dark:text-ink-amber-7" },
	disabled: { text: "Turned off", tone: "text-ink-gray-6" },
	error: { text: "Not working", tone: "text-ink-red-6" },
};
const note = (dashboard: WorkspaceDashboard) => (dashboard.status === "connected" ? null : STATUS_NOTE[dashboard.status]);
/** A phone has room for one line under the title, so it says what to do next where there is a step. */
const nextStep = (dashboard: WorkspaceDashboard) =>
	dashboard.status === "not_connected"
		? `Connect ${dashboard.connectorName} to open`
		: dashboard.status === "needs_sign_in"
			? `Sign in to ${dashboard.connectorName} again to open`
			: note(dashboard)?.text;
const host = (dashboard: WorkspaceDashboard) => {
	try {
		return new URL(dashboard.frappeOrigin).host;
	} catch {
		return dashboard.frappeOrigin;
	}
};

function add() {
	openWorkspaceDialog({
		kind: "dashboard",
		workspace: props.workspace,
		dashboard: null,
		onSaved: (made) => emit("changed", withDashboard(props.workspace.dashboards, made)),
		onConnectorAdded: (connector) => emit("connectorAdded", connector),
	});
}

function edit(dashboard: WorkspaceDashboard) {
	openWorkspaceDialog({
		kind: "dashboard",
		workspace: props.workspace,
		dashboard,
		onSaved: (saved) => emit("changed", withDashboard(props.workspace.dashboards, saved)),
		onConnectorAdded: (connector) => emit("connectorAdded", connector),
	});
}

function askDelete(dashboard: WorkspaceDashboard) {
	dialog.danger({
		title: "Delete this dashboard?",
		message: `“${dashboard.title}” leaves this workspace for everyone. Chats in the workspace are kept, those asked from it too.`,
		onConfirm: async () => {
			await deleteDashboard(props.workspace.id, dashboard.id);
			emit("changed", withoutDashboard(props.workspace.dashboards, dashboard.id));
			toast.success(`Deleted “${dashboard.title}”`);
		},
	});
}

/** Delete sits apart, under a line, so a tap meant for Edit does not land on it. */
function menu(dashboard: WorkspaceDashboard) {
	return [
		{ group: "Dashboard", hideLabel: true, options: [{ label: "Edit", icon: "lucide-pencil", onClick: () => edit(dashboard) }] },
		{ group: "Danger", hideLabel: true, options: [{ label: "Delete", icon: "lucide-trash-2", theme: "red" as const, onClick: () => askDelete(dashboard) }] },
	];
}

/** Its Connector wants this person's own sign-in before it can open. */
const wantsSignIn = (dashboard: WorkspaceDashboard) => dashboard.status === "not_connected" || dashboard.status === "needs_sign_in";

/**
 * A plain click opens it in this page; a new tab or window keeps the link. On a phone, a row
 * that says "Connect X to open" does that: the sign-in popup opens in this tap, and the
 * Dashboard once it is done, without a stop on the page that only asks for the sign-in.
 */
function open(event: MouseEvent, dashboard: WorkspaceDashboard) {
	if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
	event.preventDefault();
	if (phone.value && wantsSignIn(dashboard)) return signInThenOpen(dashboard);
	showDashboard(props.workspace.slug, dashboard.slug);
}

/** The Dashboard whose sign-in is on its way: its row turns, and another tap waits for it. */
const signingIn = ref<string | null>(null);
let left = false;
/** Leaving the page before the sign-in page's address comes stops it: this tab stays where the person went. */
let leaving: AbortController | undefined;
onBeforeUnmount(() => {
	left = true;
	if (signingIn.value) {
		leaving?.abort();
		forgetDashboardAfterSignIn();
	}
});

/**
 * A phone signs in in this tab and comes back to the overview: Shell.vue then opens the Dashboard
 * (sign-in-return.ts). Else, in a popup, this page opens it, unless the person has left it meanwhile.
 */
function signInThenOpen(dashboard: WorkspaceDashboard) {
	if (signingIn.value) return;
	signingIn.value = dashboard.id;
	const connectorId = dashboard.sharedConnectorId;
	const connector = props.workspace.connectors?.find((each) => each.id === connectorId) ?? { id: connectorId, name: dashboard.connectorName, connectionId: null };
	if (signsInInThisTab()) rememberDashboardAfterSignIn(props.workspace.slug, dashboard.slug, connectorId);
	leaving = new AbortController();
	void authenticateWorkspaceOAuth(props.workspace.id, connector, { onUpdated: (connectors) => emit("connectorsChanged", connectors), signal: leaving.signal })
		.then((done) => {
			if (!done || left) return;
			emit(
				"changed",
				props.workspace.dashboards.map((each) => (each.sharedConnectorId === connectorId && wantsSignIn(each) ? { ...each, status: "connected" as const } : each)),
			);
			showDashboard(props.workspace.slug, dashboard.slug);
		})
		.finally(() => (signingIn.value = null));
}

defineExpose({ add });
</script>

<template>
	<section class="flex flex-col gap-1 sm:gap-3 [container-type:inline-size]" aria-labelledby="workspace-dashboards-heading" data-slot="workspace-dashboards">
		<div class="flex h-7 items-center justify-between gap-2">
			<h2 id="workspace-dashboards-heading" class="text-base-semibold text-ink-gray-9 max-sm:text-sm max-sm:font-medium max-sm:text-ink-gray-6">Dashboards</h2>
			<Button
				v-if="editable && dashboards.length"
				variant="ghost"
				:icon-left="phone ? undefined : 'lucide-plus'"
				:icon="phone ? 'lucide-plus' : undefined"
				:label="phone ? undefined : 'Add dashboard'"
				aria-label="Add dashboard"
				class="touch-target -mr-2 max-sm:!text-ink-gray-7"
				data-slot="workspace-add-dashboard"
				@click="add"
			/>
		</div>
		<WorkspaceSetupCard v-if="!dashboards.length" :step="ADD" untitled :compact="compact" data-slot="workspace-add-dashboard" @act="add" />
		<ul v-else class="grid grid-cols-1 gap-2 max-sm:gap-0" :class="{ '[@container(min-width:520px)]:grid-cols-2': dashboards.length > 1 }">
			<li
				v-for="dashboard in dashboards"
				:key="dashboard.id"
				class="relative isolate flex items-center gap-2.5 rounded-4 border border-outline-gray-1 bg-surface-base p-2.5 max-sm:-mx-2 max-sm:border-0 max-sm:bg-transparent max-sm:px-2 max-sm:py-1.5 transition-colors duration-150 ease-out-strong can-hover:has-[[data-slot=dashboard-open]:hover]:bg-surface-gray-1 has-[[data-slot=dashboard-open]:active]:bg-surface-gray-2 has-[[data-slot=dashboard-open]:active]:duration-0 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-11"
				data-slot="workspace-dashboard"
				:data-status="dashboard.status"
			>
				<a
					:href="dashboardHref(workspace.slug, dashboard.slug)"
					class="-my-1 flex min-w-0 flex-1 items-center gap-2.5 self-stretch rounded-3 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-outline-gray-3 [@media(pointer:coarse)]:min-h-11"
					:aria-label="phone && wantsSignIn(dashboard) ? `${nextStep(dashboard)} ${dashboard.title}` : `Open ${dashboard.title}`"
					data-slot="dashboard-open"
					@click="open($event, dashboard)"
				>
					<span
						class="flex size-8 shrink-0 self-start items-center justify-center rounded-4 bg-surface-gray-2 text-ink-gray-6 max-sm:mt-0.5 max-sm:size-5 max-sm:bg-transparent max-sm:text-ink-gray-5"
						aria-hidden="true"
					>
						<span v-if="signingIn === dashboard.id" class="lucide-loader-circle size-4 animate-spin motion-reduce:animate-none" />
						<WorkspaceIcon v-else :name="dashboard.icon" fallback="lucide-layout-dashboard" class="size-4" />
					</span>
					<span class="min-w-0 flex-1">
						<span class="flex min-w-0 items-baseline gap-2">
							<span class="truncate text-sm font-medium text-ink-gray-8 max-sm:text-base" :title="dashboard.title">{{ dashboard.title }}</span>
							<span v-if="note(dashboard)" class="shrink-0 text-xs max-sm:hidden" :class="note(dashboard)?.tone" data-slot="dashboard-status">{{ note(dashboard)?.text }}</span>
						</span>
						<!-- On a phone, one line under the title: what is wrong, or else what it shows. -->
						<!-- A step to take is gray, as the row's other lines; amber stays for a sign-in that ended, a fault. -->
						<span
							class="block truncate text-xs sm:hidden"
							:class="dashboard.status === 'not_connected' ? 'text-ink-gray-6' : (note(dashboard)?.tone ?? 'text-ink-gray-6')"
							data-slot="dashboard-summary"
							>{{ nextStep(dashboard) ?? (dashboard.description || dashboard.connectorName) }}</span
						>
						<span v-if="dashboard.description" class="block truncate text-xs text-ink-gray-6 max-sm:hidden" :title="dashboard.description" data-slot="dashboard-description">{{
							dashboard.description
						}}</span>
						<span class="block truncate text-xs text-ink-gray-6 max-sm:hidden" data-slot="dashboard-connector"
							>{{ dashboard.connectorName }}<span class="max-sm:hidden"> · {{ host(dashboard) }}</span></span
						>
					</span>
				</a>
				<Dropdown v-if="editable" :options="menu(dashboard)" align="end">
					<template #trigger>
						<Button variant="ghost" icon="lucide-ellipsis" class="touch-target shrink-0 !text-ink-gray-6 max-sm:-mr-2" :aria-label="`Actions for “${dashboard.title}”`" />
					</template>
				</Dropdown>
			</li>
		</ul>
	</section>
</template>
