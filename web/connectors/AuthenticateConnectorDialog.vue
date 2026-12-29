<script setup lang="ts">
import { Alert, Button, Dialog } from "frappe-ui";
import { computed, ref, watch } from "vue";
import { brandName } from "../brand";
import { toast } from "../toasts";
import type { Header } from "./api";
import ConnectorAvatar from "./ConnectorAvatar.vue";
import HeadersInput from "./HeadersInput.vue";
import type { SharedConnector, SharedConnectorAdapter } from "./shared";

/**
 * Scope-agnostic member authentication dialog for API-key ("headers") shared connector
 * templates. Each member enters only their own key; Ponder verifies it against the MCP
 * server and saves it encrypted on that member's own connection row.
 */
const open = defineModel<boolean>("open", { default: false });
const props = defineProps<{
	adapter: SharedConnectorAdapter;
	connector: SharedConnector | null;
	/** True when updating an existing personal key rather than authenticating for the first time. */
	changingKey?: boolean;
}>();
const emit = defineEmits<{ authenticated: [connector: SharedConnector] }>();

const rows = ref<Header[]>([]);
const saving = ref(false);
const errorMessage = ref("");
let session = 0;

watch(
	() => [open.value, props.connector?.id] as const,
	([isOpen]) => {
		session++;
		saving.value = false;
		errorMessage.value = "";
		if (!isOpen || !props.connector) return;
		const names = props.connector.headerNames.length ? props.connector.headerNames : ["Authorization"];
		rows.value = names.map((name) => ({ name, value: "" }));
	},
	{ immediate: true },
);

const title = computed(() => {
	if (!props.connector) return "Authenticate";
	return props.changingKey ? `Update key for ${props.connector.name}` : `Authenticate with ${props.connector.name}`;
});

const canSubmit = computed(() => Boolean(props.connector) && rows.value.length > 0 && rows.value.every((row) => row.name.trim() && row.value.trim()));

async function submit() {
	if (!props.connector || !canSubmit.value || saving.value) return;
	const mine = session;
	saving.value = true;
	errorMessage.value = "";
	try {
		const updated = props.changingKey
			? await props.adapter.changeSettings(props.connector.id, { headers: rows.value })
			: await props.adapter.authenticateHeaders(props.connector.id, rows.value);
		if (mine !== session) return;
		emit("authenticated", updated);
		toast.success(props.changingKey ? `Saved. ${updated.name} accepted the key.` : `Authenticated with ${updated.name}`);
		open.value = false;
	} catch (error) {
		if (mine === session) errorMessage.value = error instanceof Error ? error.message : "Authentication failed.";
	} finally {
		if (mine === session) saving.value = false;
	}
}
</script>

<template>
	<Dialog v-model:open="open" :title="title" size="md">
		<form v-if="connector" class="space-y-4" @submit.prevent="submit">
			<div class="flex items-center gap-3">
				<ConnectorAvatar :name="connector.name" :icon="connector.icon" size="lg" />
				<div class="min-w-0 flex-1">
					<p class="truncate text-base-medium text-ink-gray-9">{{ connector.name }}</p>
					<p class="truncate text-sm text-ink-gray-6">{{ connector.host }}</p>
				</div>
			</div>

			<Alert v-if="errorMessage" theme="red" :title="errorMessage" />

			<p class="text-p-sm text-ink-gray-6">
				Enter your personal API key for {{ connector.name }}. {{ brandName }} checks it with {{ connector.host }} and saves it encrypted for your account only.
			</p>

			<HeadersInput v-model="rows" names-fixed />

			<div class="flex justify-end gap-2 pt-2">
				<Button variant="ghost" label="Cancel" @click="open = false" />
				<Button type="submit" variant="solid" theme="gray" :label="changingKey ? 'Save' : 'Authenticate'" :loading="saving" :disabled="!canSubmit" data-slot="connector-auth-btn" />
			</div>
		</form>
	</Dialog>
</template>
