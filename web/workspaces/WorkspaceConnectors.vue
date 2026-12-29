<script setup lang="ts">
import { computed, ref } from "vue";
import SharedConnectorsSection from "../connectors/SharedConnectorsSection.vue";
import { workspaceConnectorAdapter, type WorkspaceConnector } from "./connectors";
import type { ConnectorsHandle } from "./handles";
import { setupStep } from "./onboarding";
import WorkspaceSetupCard from "./WorkspaceSetupCard.vue";

/**
 * Workspace-level MCP connectors section (WorkspaceAbout.vue): binds the shared connector
 * template UI (`SharedConnectorsSection.vue`) to this workspace and renders the workspace
 * setup card when empty.
 */
const props = defineProps<{
	workspaceId: string;
	connectors: WorkspaceConnector[];
	editable: boolean;
	compact?: boolean;
}>();
const emit = defineEmits<{ changed: [connectors: WorkspaceConnector[]] }>();

const ADD = computed(() => setupStep("connectors"));
const adapter = computed(() => workspaceConnectorAdapter(props.workspaceId));
const section = ref<ConnectorsHandle>();

defineExpose<ConnectorsHandle>({
	authenticate: (connector) => section.value?.authenticate(connector),
});
</script>

<template>
	<SharedConnectorsSection
		ref="section"
		:adapter="adapter"
		:connectors="connectors"
		:editable="editable"
		heading-id="workspace-connectors-heading"
		data-slot="workspace-connectors"
		@changed="emit('changed', $event)"
	>
		<template #empty="{ add }">
			<WorkspaceSetupCard :step="ADD" untitled :compact="compact" :art-size="compact ? 'sm' : undefined" class="flex-1" data-slot="workspace-add-connector" @act="add" />
		</template>
	</SharedConnectorsSection>
</template>
