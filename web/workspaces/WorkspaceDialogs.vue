<script setup lang="ts">
import { computed } from "vue";
import AddSharedConnectorDialog from "../connectors/AddSharedConnectorDialog.vue";
import { workspaceConnectorAdapter } from "./connectors";
import DashboardFormDialog from "./DashboardFormDialog.vue";
import { workspaceDialog } from "./dialogs";
import ShareDialog from "./ShareDialog.vue";
import WorkspaceFormDialog from "./WorkspaceFormDialog.vue";
import WorkspaceInstructionsDialog from "./WorkspaceInstructionsDialog.vue";

/** The workspace dialogs (dialogs.ts), as one chunk that loads the first time one opens. */
const connectorRequest = computed(() => (workspaceDialog.request?.kind === "connector" ? workspaceDialog.request : null));
const connectorAdapter = computed(() => (connectorRequest.value ? workspaceConnectorAdapter(connectorRequest.value.workspaceId) : null));
</script>

<template>
	<template v-if="workspaceDialog.request">
		<ShareDialog v-if="workspaceDialog.request.kind === 'share'" :key="workspaceDialog.serial" :request="workspaceDialog.request" />
		<WorkspaceInstructionsDialog v-else-if="workspaceDialog.request.kind === 'instructions'" :key="workspaceDialog.serial" :request="workspaceDialog.request" />
		<AddSharedConnectorDialog
			v-else-if="workspaceDialog.request.kind === 'connector' && connectorRequest && connectorAdapter"
			:key="workspaceDialog.serial"
			:open="workspaceDialog.open"
			:adapter="connectorAdapter"
			:connector="null"
			@update:open="workspaceDialog.open = $event"
			@saved="connectorRequest.onSaved($event)"
			@authenticate-now="connectorRequest.onAuthenticateNow($event)"
		/>
		<DashboardFormDialog v-else-if="workspaceDialog.request.kind === 'dashboard'" :key="workspaceDialog.serial" :request="workspaceDialog.request" />
		<WorkspaceFormDialog v-else-if="workspaceDialog.request.kind === 'new'" :key="workspaceDialog.serial" :request="workspaceDialog.request" />
	</template>
</template>
