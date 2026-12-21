<script setup lang="ts">
import { Button, Dropdown, Switch } from "frappe-ui";
import { computed } from "vue";
import { phone } from "../phone";
import ConnectorAvatar from "./ConnectorAvatar.vue";
import type { SharedConnector, SharedConnectorCopy } from "./shared";

/**
 * One shared connector row (workspace-level today, org-level tomorrow): quiet avatar with
 * status indicator, connector name (plus a concise note only when sign-in ended or failed),
 * and the primary action ("Connect" until connected, then an enable switch). Technical
 * details like server URL and tool rules stay inside SharedConnectorDialog.vue.
 */
const props = defineProps<{
	connector: SharedConnector;
	copy: SharedConnectorCopy;
	editable: boolean;
	authenticating: boolean;
}>();

const emit = defineEmits<{
	open: [];
	authenticate: [];
	toggle: [enabled: boolean];
	refresh: [];
	changeKey: [];
	disconnect: [];
	edit: [];
	remove: [];
}>();

const c = computed(() => props.connector);
const needsAuth = computed(() => c.value.status === "not_connected" || c.value.status === "needs_sign_in");
const connected = computed(() => c.value.status === "connected");
const actionKey = computed(() => (needsAuth.value ? "auth" : c.value.status === "error" ? "error" : "switch"));

const statusNote = computed<{ text: string; tone: string } | null>(() => {
	if (c.value.status === "needs_sign_in") return { text: "Sign-in ended", tone: "text-ink-amber-8 dark:text-ink-amber-7" };
	if (c.value.status === "error") return { text: (c.value.lastError ?? "Not working").replace(/\.$/, ""), tone: "text-ink-red-6" };
	return null;
});
const authActionLabel = computed(() => {
	if (props.authenticating) return "Connecting…";
	return c.value.status === "needs_sign_in" ? "Sign in again" : "Connect";
});
const errorActionLabel = computed(() => (c.value.auth === "headers" ? "Update key" : "Fix"));

const enabled = computed({
	get: () => c.value.enabled,
	set: (value: boolean) => emit("toggle", value),
});

const menu = computed(() => {
	const items: { label: string; icon: string; theme?: "gray" | "red"; onClick: () => void }[] = [];
	if (connected.value || c.value.status === "error") {
		items.push({ label: "Manage tools", icon: "lucide-settings-2", onClick: () => emit("open") });
		items.push({ label: "Refresh tools", icon: "lucide-refresh-cw", onClick: () => emit("refresh") });
	} else {
		items.push({ label: "Details", icon: "lucide-info", onClick: () => emit("open") });
	}
	if (c.value.status !== "not_connected") {
		if (c.value.auth === "oauth") items.push({ label: "Sign in again", icon: "lucide-log-in", onClick: () => emit("authenticate") });
		if (c.value.auth === "headers") items.push({ label: "Update key", icon: "lucide-key-round", onClick: () => emit("changeKey") });
		if (c.value.auth !== "none") items.push({ label: "Disconnect", icon: "lucide-unlink", onClick: () => emit("disconnect") });
	}
	if (props.editable) items.push({ label: "Edit connector", icon: "lucide-pencil", onClick: () => emit("edit") });
	return items;
});
/** Remove sits apart, under a line, so a tap meant for Edit connector does not land on it. */
const options = computed(() => [
	{ group: "Connector", hideLabel: true, options: menu.value },
	...(props.editable
		? [{ group: "Danger", hideLabel: true, options: [{ label: props.copy.removeAction, icon: "lucide-trash-2", theme: "red" as const, onClick: () => emit("remove") }] }]
		: []),
]);
</script>

<template>
	<li
		class="relative isolate flex items-center gap-2.5 rounded-4 px-2 py-1.5 transition-colors duration-150 ease-out-strong can-hover:has-[[data-slot=connector-open]:hover]:bg-surface-gray-2 has-[[data-slot=connector-open]:active]:bg-surface-gray-3 has-[[data-slot=connector-open]:active]:duration-0 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-11"
		data-slot="shared-connector"
		:data-status="c.status"
	>
		<button
			type="button"
			class="-my-1.5 flex min-w-0 flex-1 items-center gap-2.5 self-stretch rounded-4 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-outline-gray-3 [@media(pointer:coarse)]:min-h-11"
			:aria-label="`Open ${c.name}`"
			data-slot="connector-open"
			@click="emit('open')"
		>
			<div class="relative flex shrink-0">
				<ConnectorAvatar :name="c.name" :icon="c.icon" :size="phone ? 'sm' : 'lg'" />
				<Transition
					enter-from-class="scale-90 opacity-0 motion-reduce:scale-100"
					enter-active-class="transition-[opacity,transform] duration-200 ease-out-strong motion-reduce:transition-opacity"
					leave-to-class="scale-90 opacity-0 motion-reduce:scale-100"
					leave-active-class="transition-[opacity,transform] duration-150 ease-out-strong motion-reduce:transition-opacity"
				>
					<span
						v-if="connected && c.enabled"
						class="absolute -bottom-0.5 -right-0.5 flex size-3 items-center justify-center rounded-full bg-surface-green-7 text-white ring-[1.5px] ring-[--surface-base]"
						aria-hidden="true"
						data-slot="connector-connected-badge"
					>
						<span class="lucide-check size-2" />
					</span>
					<span
						v-else-if="c.status === 'needs_sign_in'"
						class="absolute -bottom-0.5 -right-0.5 flex size-3 items-center justify-center rounded-full bg-surface-amber-7 text-white ring-[1.5px] ring-[--surface-base]"
						aria-hidden="true"
					>
						<span class="text-[8px] font-bold leading-none">!</span>
					</span>
					<span
						v-else-if="c.status === 'error'"
						class="absolute -bottom-0.5 -right-0.5 flex size-3 items-center justify-center rounded-full bg-surface-red-7 text-white ring-[1.5px] ring-[--surface-base]"
						aria-hidden="true"
					>
						<span class="lucide-x size-2" />
					</span>
				</Transition>
			</div>
			<div class="min-w-0 flex-1">
				<p class="truncate text-sm font-medium max-sm:text-base" :class="connected && !c.enabled ? 'text-ink-gray-6' : 'text-ink-gray-8'">{{ c.name }}</p>
				<p v-if="statusNote" class="truncate text-xs" :class="statusNote.tone" :title="statusNote.text" data-slot="connector-meta">{{ statusNote.text }}</p>
			</div>
		</button>

		<div class="flex shrink-0 items-center gap-2 [@media(pointer:coarse)]:gap-4">
			<div class="flex min-w-[6.5rem] shrink-0 justify-end max-sm:min-w-0">
				<Transition
					mode="out-in"
					enter-from-class="scale-[0.96] opacity-0 motion-reduce:scale-100"
					enter-active-class="transition-[opacity,transform] duration-150 ease-out-strong motion-reduce:transition-opacity"
					leave-to-class="scale-[0.96] opacity-0 motion-reduce:scale-100"
					leave-active-class="transition-[opacity,transform] duration-[120ms] ease-out-strong motion-reduce:transition-opacity"
				>
					<Button
						v-if="actionKey === 'auth'"
						key="auth"
						:variant="phone ? 'subtle' : 'outline'"
						size="sm"
						:label="authActionLabel"
						:loading="authenticating"
						class="touch-target min-w-[6.5rem] max-sm:min-w-0"
						data-slot="connector-auth-btn"
						@click="emit('authenticate')"
					/>
					<Button
						v-else-if="actionKey === 'error'"
						key="error"
						variant="outline"
						size="sm"
						:label="errorActionLabel"
						class="touch-target min-w-[6.5rem]"
						data-slot="connector-auth-btn"
						@click="c.auth === 'headers' ? emit('changeKey') : emit('open')"
					/>
					<Switch v-else key="switch" v-model="enabled" :aria-label="`Use ${c.name} ${copy.inScope}`" />
				</Transition>
			</div>

			<Dropdown v-if="menu.length" :options="options" align="end">
				<Button variant="ghost" icon="lucide-ellipsis" :aria-label="`Actions for ${c.name}`" class="touch-target -mr-1 max-sm:-mr-2" data-slot="connector-menu" />
			</Dropdown>
		</div>
	</li>
</template>
