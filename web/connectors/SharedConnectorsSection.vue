<script setup lang="ts">
import { Button } from "frappe-ui";
import { phone } from "../phone";
import { computed, ref } from "vue";
import { toast } from "../toasts";
import AddSharedConnectorDialog from "./AddSharedConnectorDialog.vue";
import AuthenticateConnectorDialog from "./AuthenticateConnectorDialog.vue";
import type { SharedConnector, SharedConnectorAdapter } from "./shared";
import SharedConnectorDialog from "./SharedConnectorDialog.vue";
import SharedConnectorRow from "./SharedConnectorRow.vue";

/**
 * Scope-agnostic Connectors section driven by a SharedConnectorAdapter.
 * Reused for workspace-level connectors today and organization-level connectors tomorrow:
 * editors/admins manage templates, and every member authenticates their own account.
 */
const props = withDefaults(
	defineProps<{
		adapter: SharedConnectorAdapter;
		connectors: SharedConnector[];
		editable: boolean;
		headingId?: string;
	}>(),
	{ headingId: "shared-connectors-heading" },
);
const emit = defineEmits<{ changed: [connectors: SharedConnector[]] }>();

const addOpen = ref(false);
const editing = ref<SharedConnector | null>(null);
const editingFromDetails = ref(false);
const authOpen = ref(false);
const authTarget = ref<SharedConnector | null>(null);
const authChangingKey = ref(false);
const detailOpen = ref(false);
const detailId = ref<string | null>(null);
const authenticatingIds = ref(new Set<string>());

const detailConnector = computed(() => (detailId.value ? (props.connectors.find((each) => each.id === detailId.value) ?? null) : null));

function replaceOne(connector: SharedConnector) {
	const exists = props.connectors.some((each) => each.id === connector.id);
	const next = exists ? props.connectors.map((each) => (each.id === connector.id ? connector : each)) : [...props.connectors, connector];
	emit("changed", next);
}

function removeOne(id: string) {
	emit(
		"changed",
		props.connectors.filter((each) => each.id !== id),
	);
}

function openAdd() {
	editing.value = null;
	editingFromDetails.value = false;
	addOpen.value = true;
}

function openEdit(connector: SharedConnector, fromDetails = false) {
	detailOpen.value = false;
	editing.value = connector;
	editingFromDetails.value = fromDetails;
	addOpen.value = true;
}

function openDetail(connector: SharedConnector) {
	detailId.value = connector.id;
	detailOpen.value = true;
}

function openChangeKey(connector: SharedConnector) {
	authTarget.value = connector;
	authChangingKey.value = true;
	authOpen.value = true;
}

/** Starts OAuth in a popup synchronously on click, or opens the personal API key dialog. */
function authenticate(connector: SharedConnector) {
	if (connector.auth === "headers") {
		authTarget.value = connector;
		authChangingKey.value = false;
		authOpen.value = true;
		return;
	}
	if (connector.auth !== "oauth") return;
	authenticatingIds.value = new Set([...authenticatingIds.value, connector.id]);
	void props.adapter.authenticateOAuth(connector, { onUpdated: (fresh) => emit("changed", fresh) }).finally(() => {
		authenticatingIds.value = new Set([...authenticatingIds.value].filter((id) => id !== connector.id));
	});
}

async function toggle(connector: SharedConnector, enabled: boolean) {
	replaceOne({ ...connector, enabled });
	try {
		const saved = await props.adapter.changeSettings(connector.id, { enabled });
		replaceOne(saved);
	} catch (error) {
		replaceOne(connector);
		toast.error(error instanceof Error ? error.message : "Not saved.");
	}
}

async function refresh(connector: SharedConnector) {
	try {
		const fresh = await props.adapter.refresh(connector.id);
		replaceOne(fresh);
		toast.success(`${fresh.name}: ${fresh.tools.length} tools`);
	} catch (error) {
		toast.error(error instanceof Error ? error.message : "Could not list the tools.");
	}
}

async function disconnect(connector: SharedConnector) {
	const updated = await props.adapter.confirmDisconnect(connector);
	if (updated) replaceOne(updated);
}

async function remove(connector: SharedConnector) {
	if (await props.adapter.confirmRemove(connector)) removeOne(connector.id);
}

/** Pin leaving rows in place so siblings smoothly slide to close the gap during leave. */
function pinBeforeLeave(element: Element) {
	if (!(element instanceof HTMLElement)) return;
	Object.assign(element.style, {
		width: `${element.offsetWidth}px`,
		height: `${element.offsetHeight}px`,
		left: `${element.offsetLeft}px`,
		top: `${element.offsetTop}px`,
	});
	element.inert = true;
}

defineExpose({ openAdd, authenticate });
</script>

<template>
	<section class="flex flex-col gap-1 sm:gap-3" :aria-labelledby="headingId">
		<div class="flex h-7 items-center justify-between gap-2">
			<h2 :id="headingId" class="text-base-semibold text-ink-gray-9 max-sm:text-sm max-sm:font-medium max-sm:text-ink-gray-6">Connectors</h2>
			<Button
				v-if="editable && connectors.length"
				variant="ghost"
				:icon-left="phone ? undefined : 'lucide-plus'"
				:icon="phone ? 'lucide-plus' : undefined"
				:label="phone ? undefined : 'Add connector'"
				aria-label="Add connector"
				class="touch-target -mr-2 max-sm:!text-ink-gray-7"
				@click="openAdd"
			/>
		</div>

		<template v-if="!connectors.length && editable">
			<slot name="empty" :add="openAdd">
				<div class="flex flex-wrap items-center justify-between gap-3 rounded-5 border border-outline-gray-1 bg-surface-gray-1 px-3.5 py-3" data-slot="shared-connectors-empty">
					<div class="flex min-w-0 items-center gap-3">
						<span class="flex size-8 shrink-0 items-center justify-center rounded-4 bg-surface-base text-ink-gray-5 ring-1 ring-outline-gray-1" aria-hidden="true">
							<span class="lucide-plug size-4" />
						</span>
						<div class="min-w-0">
							<p class="text-sm-medium text-ink-gray-8">Add an MCP server</p>
							<p class="text-p-sm text-ink-gray-6">{{ adapter.copy.emptyDescription }}</p>
						</div>
					</div>
					<Button size="sm" icon-left="lucide-plus" label="Add connector" class="shrink-0" @click="openAdd" />
				</div>
			</slot>
		</template>

		<!-- Pulled out by the rows' padding, so hover surfaces align with sibling sections. -->
		<TransitionGroup
			v-else-if="connectors.length"
			tag="ul"
			class="relative -mx-2 space-y-0.5"
			data-slot="shared-connector-list"
			move-class="transition-transform duration-200 ease-out-strong motion-reduce:transition-none"
			enter-active-class="transition-[opacity,transform] duration-200 ease-out-strong motion-reduce:transition-opacity"
			enter-from-class="translate-y-1 scale-[0.98] opacity-0 motion-reduce:translate-y-0 motion-reduce:scale-100"
			leave-active-class="!absolute transition-[opacity,transform] duration-150 ease-out-strong motion-reduce:transition-opacity"
			leave-to-class="scale-[0.98] opacity-0 motion-reduce:scale-100"
			@before-leave="pinBeforeLeave"
		>
			<SharedConnectorRow
				v-for="connector in connectors"
				:key="connector.id"
				:connector="connector"
				:copy="adapter.copy"
				:editable="editable"
				:authenticating="authenticatingIds.has(connector.id)"
				@open="openDetail(connector)"
				@authenticate="authenticate(connector)"
				@toggle="toggle(connector, $event)"
				@refresh="refresh(connector)"
				@change-key="openChangeKey(connector)"
				@disconnect="disconnect(connector)"
				@edit="openEdit(connector)"
				@remove="remove(connector)"
			/>
		</TransitionGroup>

		<AddSharedConnectorDialog
			v-model:open="addOpen"
			:adapter="adapter"
			:connector="editing"
			:from-details="editingFromDetails"
			@saved="replaceOne"
			@authenticate-now="authenticate"
			@back="detailOpen = true"
		/>
		<AuthenticateConnectorDialog v-model:open="authOpen" :adapter="adapter" :connector="authTarget" :changing-key="authChangingKey" @authenticated="replaceOne" />
		<SharedConnectorDialog
			v-model:open="detailOpen"
			:adapter="adapter"
			:connector="detailConnector"
			:editable="editable"
			:authenticating="Boolean(detailConnector && authenticatingIds.has(detailConnector.id))"
			@updated="replaceOne"
			@removed="removeOne"
			@authenticate="authenticate"
			@change-key="openChangeKey"
			@edit="openEdit($event, true)"
		/>
	</section>
</template>
