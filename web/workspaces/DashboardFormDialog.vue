<script setup lang="ts">
import { Button, ErrorMessage, FormControl } from "frappe-ui";
import { computed, reactive, ref } from "vue";
import AddSharedConnectorDialog from "../connectors/AddSharedConnectorDialog.vue";
import type { SharedConnector } from "../connectors/shared";
import IconFormDialog from "./icons/IconFormDialog.vue";
import { toast } from "../toasts";
import { authenticateWorkspaceOAuth, workspaceConnectorAdapter, type WorkspaceConnector } from "./connectors";
import { createDashboard, MAX_DASHBOARD_DESCRIPTION, MAX_DASHBOARD_TITLE, updateDashboard, type DashboardInput } from "./dashboards";
import { DASHBOARD_PATH_PLACEHOLDER, DASHBOARD_TITLE_PLACEHOLDER, dialogTitle, workspaceDialog, type WorkspaceDialogRequest } from "./dialogs";
import { MAX_DASHBOARD_PATH } from "../../shared/dashboards";

/**
 * Add dashboard, and Edit: an icon, a title, a line about it, one of the workspace's OAuth Connectors,
 * and the page of that Connector's Frappe site it opens on. A Connector that signs in with an
 * API key, or not at all, can't show a Dashboard (ADR 0001), so only OAuth Connectors are
 * offered. "Connect a Frappe site" adds one on the way, in the Connector's own dialog, and
 * comes back here with it chosen. The server checks the site and the path, and says what to
 * fix under the fields.
 */
const props = defineProps<{ request: Extract<WorkspaceDialogRequest, { kind: "dashboard" }> }>();

/** The Connector's dialog takes this one's place while it is open, then gives it back. */
const connecting = ref(false);
const open = computed({
	get: () => workspaceDialog.open && !connecting.value,
	set: (value) => {
		if (!value && !connecting.value) workspaceDialog.open = false;
	},
});

const editing = props.request.dashboard;
/** Connectors added from here: the page's copy of the workspace may not have them yet. */
const added = ref<WorkspaceConnector[]>([]);
const oauthConnectors = computed(() => {
	const all = [...(props.request.workspace.connectors ?? [])];
	for (const each of added.value) if (!all.some((connector) => connector.id === each.id)) all.push(each);
	return all.filter((connector) => connector.auth === "oauth");
});
const connectorOptions = computed(() => oauthConnectors.value.map((connector) => ({ label: `${connector.name} · ${connector.host}`, value: connector.id })));

const form = reactive({
	icon: editing?.icon ?? null,
	title: editing?.title ?? "",
	description: editing?.description ?? "",
	sharedConnectorId: editing?.sharedConnectorId ?? oauthConnectors.value[0]?.id ?? "",
	path: editing?.path ?? "",
});
const errors = reactive({ title: "", connector: "", path: "" });
const error = ref("");
const saving = ref(false);

function check() {
	errors.title = form.title.trim() ? "" : "Give the dashboard a title.";
	errors.connector = form.sharedConnectorId ? "" : "Choose a connector.";
	errors.path = form.path.trim() ? "" : "Enter the page it opens on.";
	return !errors.title && !errors.connector && !errors.path;
}

/** Edit sends only what changed: a new site or path is checked with the site again. */
function changes(): Partial<DashboardInput> {
	const next: DashboardInput = {
		icon: form.icon,
		title: form.title.trim(),
		description: form.description.trim(),
		sharedConnectorId: form.sharedConnectorId,
		path: form.path.trim(),
	};
	if (!editing) return next;
	return Object.fromEntries(Object.entries(next).filter(([key, value]) => editing[key as keyof DashboardInput] !== value));
}

async function save() {
	if (saving.value || !check()) return;
	saving.value = true;
	error.value = "";
	try {
		const body = changes();
		const saved = editing
			? Object.keys(body).length
				? await updateDashboard(props.request.workspace.id, editing.id, body)
				: editing
			: await createDashboard(props.request.workspace.id, body as DashboardInput);
		props.request.onSaved(saved);
		if (editing) toast.success(`Saved “${saved.title}”`);
		workspaceDialog.open = false;
	} catch (failure) {
		error.value = (failure as Error).message;
	} finally {
		saving.value = false;
	}
}

const adapter = computed(() => workspaceConnectorAdapter(props.request.workspace.id));

function connectSite() {
	connecting.value = true;
}

function connectorAdded(connector: SharedConnector) {
	added.value = [...added.value.filter((each) => each.id !== connector.id), connector];
	props.request.onConnectorAdded?.(connector);
	if (connector.auth === "oauth") {
		form.sharedConnectorId = connector.id;
		errors.connector = "";
	}
}

/** "Authenticate now" on the Connector's dialog: its popup opens in this click, and this dialog comes back meanwhile. */
function authenticateNow(connector: SharedConnector) {
	void authenticateWorkspaceOAuth(props.request.workspace.id, connector, {
		forDashboard: true,
		onUpdated: (connectors) => {
			const fresh = connectors.find((each) => each.id === connector.id);
			if (fresh) connectorAdded(fresh);
		},
	});
}

function connectorDialogOpen(value: boolean) {
	if (!value) connecting.value = false;
}
</script>

<template>
	<IconFormDialog v-model:open="open" v-model:icon="form.icon" kind="dashboard" :title="dialogTitle(request)" :saving="saving" @save="save">
		<template #name>
			<FormControl
				v-model="form.title"
				class="min-w-0 max-sm:[&_input]:h-11"
				label="Title"
				:placeholder="DASHBOARD_TITLE_PLACEHOLDER"
				:maxlength="MAX_DASHBOARD_TITLE"
				:error="errors.title"
				autocomplete="off"
				autofocus
				data-slot="dashboard-title"
			/>
		</template>
		<FormControl
			v-model="form.description"
			class="max-sm:[&_textarea]:resize-none"
			type="textarea"
			label="Description (optional)"
			placeholder="What it shows, and for whom"
			:maxlength="MAX_DASHBOARD_DESCRIPTION"
			:rows="2"
			data-slot="dashboard-description"
		/>

		<div class="space-y-1.5" data-slot="dashboard-connector">
			<template v-if="connectorOptions.length">
				<FormControl v-model="form.sharedConnectorId" type="select" label="Connector" :options="connectorOptions" :error="errors.connector" placeholder="Choose a connector" />
				<div class="flex items-center justify-between gap-2">
					<p class="text-xs text-ink-gray-6">Each person sees the site as themselves, with their own sign-in.</p>
					<Button
						variant="ghost"
						size="sm"
						icon-left="lucide-plus"
						label="Connect a Frappe site"
						class="touch-target -mr-2 shrink-0"
						data-slot="dashboard-connect-site"
						@click="connectSite"
					/>
				</div>
			</template>
			<!-- No OAuth Connector yet: say what a Dashboard needs, and add one here. -->
			<template v-else>
				<p class="text-sm font-medium leading-tighter text-ink-gray-8">Connector</p>
				<div class="flex items-center gap-3 rounded-4 border border-dashed border-outline-gray-2 p-3" data-slot="dashboard-no-connector">
					<span class="flex size-8 shrink-0 items-center justify-center rounded-4 bg-surface-gray-2 text-ink-gray-6" aria-hidden="true"><span class="lucide-plug size-4" /></span>
					<p class="min-w-0 flex-1 text-p-sm text-ink-gray-6">A dashboard shows a Frappe site through a connector that signs in with OAuth. This workspace has none yet.</p>
					<Button variant="subtle" label="Connect a Frappe site" class="shrink-0" data-slot="dashboard-connect-site" @click="connectSite" />
				</div>
				<ErrorMessage v-if="errors.connector" :message="errors.connector" />
			</template>
		</div>

		<FormControl
			v-model="form.path"
			label="Page"
			:placeholder="DASHBOARD_PATH_PLACEHOLDER"
			:maxlength="MAX_DASHBOARD_PATH"
			:error="errors.path"
			description="A path on the connector's site, such as /app or /insights/dashboards/…, or a full address on that site."
			autocomplete="off"
			spellcheck="false"
			data-slot="dashboard-path"
		/>

		<ErrorMessage v-if="error" :message="error" data-slot="dashboard-form-error" />
		<div class="flex justify-end gap-2 pt-2 max-sm:[&_button]:h-11">
			<Button label="Cancel" @click="open = false" />
			<Button type="submit" variant="solid" theme="gray" :loading="saving" :label="editing ? 'Save' : 'Add dashboard'" />
		</div>
	</IconFormDialog>

	<AddSharedConnectorDialog
		:open="connecting"
		:adapter="adapter"
		:connector="null"
		require-auth="oauth"
		add-title="Connect a Frappe site"
		@update:open="connectorDialogOpen"
		@saved="connectorAdded"
		@authenticate-now="authenticateNow"
	/>
</template>
