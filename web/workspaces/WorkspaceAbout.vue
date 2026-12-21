<script setup lang="ts">
import { computed, ref } from "vue";
import { phone } from "../phone";
import type { WorkspaceConnector } from "./connectors";
import type { WorkspaceDocument } from "./documents";
import { useFileDrop } from "./file-drop";
import type { AboutHandle, ConnectorsHandle, DocumentsHandle } from "./handles";
import { canEdit, type WorkspaceDetail } from "./store";
import WorkspaceConnectors from "./WorkspaceConnectors.vue";
import WorkspaceDocuments from "./WorkspaceDocuments.vue";
import WorkspaceInstructions from "./WorkspaceInstructions.vue";

/**
 * The workspace's context card (WorkspacePage.vue's right column): one unified surface
 * grouping Instructions, Sources, and Connectors separated by subtle hairlines. Editors see
 * compact monochromatic empty rows for anything not yet set up; viewers only see populated
 * sections. On a phone, an editor's workspace with neither instructions nor sources shows the
 * two as one "Set up" group of rows, not two headings over one row each. Files dropped anywhere on the card (or dragged over the page) upload to Sources.
 */
const props = defineProps<{ workspace: WorkspaceDetail; dragging?: boolean }>();
const emit = defineEmits<{
	instructions: [];
	documents: [documents: WorkspaceDocument[]];
	browseSources: [from: HTMLElement | null];
	connectors: [connectors: WorkspaceConnector[]];
}>();

const instructions = computed(() => props.workspace.instructions.trim());
const editable = computed(() => canEdit(props.workspace));
const connectors = computed(() => props.workspace.connectors ?? []);

const showInstructions = computed(() => Boolean(instructions.value) || editable.value);
const showDocuments = computed(() => props.workspace.documents.length > 0 || editable.value);
const showConnectors = computed(() => connectors.value.length > 0 || editable.value);

/** Both empty, for an editor: one group on a phone. */
const folded = computed(() => phone.value && editable.value && !instructions.value && props.workspace.documents.length === 0);

const documents = ref<DocumentsHandle>();
const connectorsSection = ref<ConnectorsHandle>();
const drop = useFileDrop(
	() => editable.value && showDocuments.value,
	(files) => documents.value?.upload(files),
);

defineExpose<AboutHandle>({
	upload: async (files) => documents.value?.upload(files),
	authenticateConnector: (connector) => connectorsSection.value?.authenticate(connector),
});
</script>

<template>
	<section
		v-if="showInstructions || showDocuments || showConnectors"
		class="flex flex-col gap-8 sm:gap-0 sm:divide-y sm:divide-outline-gray-1 sm:rounded-5 sm:border sm:border-outline-gray-1 sm:bg-surface-gray-1/40"
		aria-label="About this workspace"
		data-slot="workspace-about"
		v-on="drop.listeners"
	>
		<!-- The two keep their own sections (and headings, for screen readers) either way, so neither remounts mid-upload. -->
		<p v-if="folded" class="-mb-7 flex h-7 items-center text-sm font-medium text-ink-gray-6" aria-hidden="true" data-slot="workspace-setup-heading">Set up</p>
		<div v-if="showInstructions" class="sm:p-4" :class="{ 'max-sm:-mb-8': folded }">
			<WorkspaceInstructions class="min-w-0" :instructions="instructions" :editable="editable" compact :folded="folded" @edit="emit('instructions')" />
		</div>
		<div v-if="showDocuments" class="sm:p-4">
			<WorkspaceDocuments
				ref="documents"
				class="min-w-0"
				:workspace-id="workspace.id"
				:documents="workspace.documents"
				:editable="editable"
				:dropping="drop.active.value || Boolean(dragging)"
				compact
				wide
				:folded="folded"
				@changed="emit('documents', $event)"
				@browse="emit('browseSources', $event)"
			/>
		</div>
		<div v-if="showConnectors" class="sm:p-4">
			<WorkspaceConnectors
				ref="connectorsSection"
				class="min-w-0"
				:workspace-id="workspace.id"
				:connectors="connectors"
				:editable="editable"
				compact
				@changed="emit('connectors', $event)"
			/>
		</div>
	</section>
</template>
