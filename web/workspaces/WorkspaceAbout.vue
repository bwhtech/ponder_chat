<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { dashboardsFeature } from "../account";
import type { WorkspaceConnector } from "./connectors";
import type { WorkspaceDashboard } from "./dashboards";
import type { WorkspaceDocument } from "./documents";
import { useFileDrop } from "./file-drop";
import type { AboutHandle, ConnectorsHandle, DocumentsHandle } from "./handles";
import { canEdit, isShared, type WorkspaceDetail } from "./store";
import WorkspaceConnectors from "./WorkspaceConnectors.vue";
import WorkspaceDashboards from "./WorkspaceDashboards.vue";
import WorkspaceDocuments from "./WorkspaceDocuments.vue";
import WorkspaceInstructions from "./WorkspaceInstructions.vue";
import WorkspacePeople from "./WorkspacePeople.vue";

/**
 * What the workspace is, in the page's column (WorkspacePage.vue): the instructions that every
 * chat here follows, across the column, then its documents and its people (once it has more
 * than its owner) side by side when the column is 600px or wider. Under the person's chats, or,
 * while they have none, it is the page, under the setup cards for editors. For people who can
 * edit, an empty section is its setup card, without the title its heading gives; the cards take
 * a column each, as the setup's do, so empty Instructions sits beside Sources. In one column (a
 * phone, or the side panel open beside the page), they are rows, as the setup's are there. Files dropped
 * anywhere here are uploaded, with "Drop to upload" over the documents while they are dragged
 * over it. While the setup cards
 * show (`setup`), they fill the empty sections, so only the sections that have something in
 * them show, as for people who can only ask.
 *
 * Dashboards, where this server shows them, come last, across the column: a list of rows, or
 * for an editor with none, the Add dashboard row (never a half-width card, so the grid above
 * keeps its balance).
 *
 * A section that shows once the page is open (a setup card added it) fades and rises 4px into
 * place; the sections the page opens with are just there.
 */
const props = defineProps<{ workspace: WorkspaceDetail; setup: boolean }>();
const emit = defineEmits<{
	instructions: [];
	share: [];
	documents: [documents: WorkspaceDocument[]];
	connectors: [connectors: WorkspaceConnector[]];
	dashboards: [dashboards: WorkspaceDashboard[]];
}>();

const instructions = computed(() => props.workspace.instructions.trim());
const editable = computed(() => canEdit(props.workspace));
/** A private workspace with only its owner has no People to show until someone is added. */
const shared = computed(() => isShared(props.workspace));
const connectors = computed(() => props.workspace.connectors ?? []);

/** Empty sections show for editors, as the area that fills them, unless the setup cards show. */
const showEmpty = computed(() => editable.value && !props.setup);
const showInstructions = computed(() => Boolean(instructions.value) || showEmpty.value);
const showDocuments = computed(() => props.workspace.documents.length > 0 || showEmpty.value);
const showConnectors = computed(() => connectors.value.length > 0 || showEmpty.value);
const showDashboards = computed(() => dashboardsFeature.value.enabled && (props.workspace.dashboards.length > 0 || showEmpty.value));

/** "Connect a Frappe site" in Add dashboard added a Connector: Connectors shows it too. */
function connectorAdded(connector: WorkspaceConnector) {
	const current = connectors.value;
	emit("connectors", current.some((each) => each.id === connector.id) ? current.map((each) => (each.id === connector.id ? connector : each)) : [...current, connector]);
}
/**
 * Filled instructions are text, across the column. A list of sources is too, unless People or
 * the Instructions card sits beside it. Populated connectors span the column so row names stay
 * clear beside Authenticate; an empty Connectors card keeps one column like Instructions and Sources.
 */
const emptyCount = computed(() => (showEmpty.value ? Number(!instructions.value) + Number(props.workspace.documents.length === 0) + Number(connectors.value.length === 0) : 0));
/** Three empty cards with no People beside them sit in one balanced three-column row instead of a 2+1 orphan grid. */
const threeEmptyRow = computed(() => emptyCount.value === 3 && !shared.value);
/** A lone empty section with no sibling card renders as a full-width compact row so it never leaves a half-width hole. */
const loneEmptyInstructions = computed(
	() => showEmpty.value && !instructions.value && ((emptyCount.value === 1 && !shared.value) || (shared.value && props.workspace.documents.length > 0)),
);
const loneEmptyDocuments = computed(() => showEmpty.value && props.workspace.documents.length === 0 && emptyCount.value === 1 && !shared.value);
const instructionsCompact = computed(() => oneColumn.value || loneEmptyInstructions.value);
const instructionsWide = computed(() => Boolean(instructions.value) || loneEmptyInstructions.value);
const documentsCompact = computed(() => oneColumn.value || loneEmptyDocuments.value);
const documentsWide = computed(() => (props.workspace.documents.length > 0 && !shared.value && instructionsWide.value) || loneEmptyDocuments.value);
const singleColumnsBeforeConnectors = computed(
	() => Number(showInstructions.value && !instructionsWide.value) + Number(showDocuments.value && !documentsWide.value) + Number(shared.value),
);
const loneEmptyConnectors = computed(() => showEmpty.value && connectors.value.length === 0 && !threeEmptyRow.value && singleColumnsBeforeConnectors.value % 2 === 0);
const connectorsCompact = computed(() => oneColumn.value || loneEmptyConnectors.value);
const connectorsWide = computed(() => connectors.value.length > 0 || loneEmptyConnectors.value);
/**
 * When populated Sources sits directly beside People (with Instructions either absent or spanning
 * full width above them), give Sources extra breathing room so filenames keep their extensions
 * beside Try again while compact People rows sit cleanly on the right.
 */
const sourcesBesidePeople = computed(
	() => !threeEmptyRow.value && props.workspace.documents.length > 0 && shared.value && !documentsWide.value && (!showInstructions.value || instructionsWide.value),
);
const gridLayoutClass = computed(() => {
	if (threeEmptyRow.value) return "[@container(min-width:600px)]:grid-cols-3 [@container(min-width:600px)]:gap-x-4";
	if (sourcesBesidePeople.value) return "[@container(min-width:600px)]:grid-cols-[minmax(0,1.35fr)_minmax(0,0.65fr)] [@container(min-width:600px)]:gap-x-8";
	return "[@container(min-width:600px)]:grid-cols-2 [@container(min-width:600px)]:gap-x-10";
});

/**
 * Each section's Transition plays on `appear` too, once the page is open: a section can come
 * with the section or row around it, which is new as well. With reduced motion, a fade only.
 */
const opened = ref(false);

/** Two columns from this width of the section (the container query in the template); under it, one, and empty cards are rows. */
const TWO_COLUMNS_PX = 600;
const section = ref<HTMLElement>();
const width = ref(0);
const widthObserver = new ResizeObserver(([entry]) => (width.value = entry?.contentRect.width ?? 0));
const oneColumn = computed(() => width.value < TWO_COLUMNS_PX);
onMounted(() => (opened.value = true));
// The section comes and goes with what it shows; its width is read before it first paints.
watch(
	section,
	(now, before) => {
		if (before) widthObserver.unobserve(before);
		if (!now) return;
		width.value = now.clientWidth;
		widthObserver.observe(now);
	},
	{ flush: "post" },
);
onBeforeUnmount(() => widthObserver.disconnect());
const COME_IN = {
	enterFromClass: "translate-y-1 opacity-0 motion-reduce:translate-y-0",
	enterActiveClass: "transition-[opacity,transform] duration-200 ease-out-strong",
};

const documents = ref<DocumentsHandle>();
const connectorsSection = ref<ConnectorsHandle>();
const drop = useFileDrop(
	() => editable.value && showDocuments.value,
	(files) => documents.value?.upload(files),
);
/** Files dropped on the page outside the sections (WorkspacePage.vue), once the person has chats here. */
defineExpose<AboutHandle>({
	upload: async (files) => documents.value?.upload(files),
	authenticateConnector: (connector) => connectorsSection.value?.authenticate(connector),
});
</script>

<template>
	<section
		v-if="showInstructions || showDocuments || shared || showConnectors || showDashboards"
		ref="section"
		class="[container-type:inline-size]"
		aria-label="About this workspace"
		data-slot="workspace-about"
		v-on="drop.listeners"
	>
		<!-- Two columns only when the column itself is wide enough, not the window: with the side panel open, the
		     column is narrow on a wide screen, and two columns would cut every name short. -->
		<div class="grid gap-y-8" :class="gridLayoutClass">
			<Transition :appear="opened" v-bind="COME_IN">
				<WorkspaceInstructions
					v-if="showInstructions"
					class="min-w-0"
					:class="{ 'col-span-full': instructionsWide }"
					:instructions="instructions"
					:editable="editable"
					:compact="instructionsCompact"
					@edit="emit('instructions')"
				/>
			</Transition>
			<Transition :appear="opened" v-bind="COME_IN">
				<WorkspaceDocuments
					v-if="showDocuments"
					ref="documents"
					class="min-w-0"
					:class="{ 'col-span-full': documentsWide }"
					:workspace-id="workspace.id"
					:documents="workspace.documents"
					:editable="editable"
					:dropping="drop.active.value"
					:compact="documentsCompact"
					:wide="documentsWide"
					@changed="emit('documents', $event)"
				/>
			</Transition>
			<Transition :appear="opened" v-bind="COME_IN">
				<WorkspacePeople v-if="shared" class="min-w-0" :detail="workspace" @share="emit('share')" />
			</Transition>
			<Transition :appear="opened" v-bind="COME_IN">
				<WorkspaceConnectors
					v-if="showConnectors"
					ref="connectorsSection"
					class="min-w-0"
					:class="{ 'col-span-full': connectorsWide }"
					:workspace-id="workspace.id"
					:connectors="connectors"
					:editable="editable"
					:compact="connectorsCompact"
					@changed="emit('connectors', $event)"
				/>
			</Transition>
			<Transition :appear="opened" v-bind="COME_IN">
				<WorkspaceDashboards
					v-if="showDashboards"
					class="col-span-full min-w-0"
					:workspace="workspace"
					:editable="editable"
					compact
					@changed="emit('dashboards', $event)"
					@connector-added="connectorAdded"
				/>
			</Transition>
		</div>
	</section>
</template>
