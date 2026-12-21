<script setup lang="ts">
import { Alert, Button, Dialog, ScrollArea, Select, Switch, TextInput } from "frappe-ui";
import { computed, ref, watch } from "vue";
import { brandName } from "../brand";
import { fullDate, when } from "../dates";
import { toast } from "../toasts";
import { RULES, type Rule } from "./api";
import ConnectorAvatar from "./ConnectorAvatar.vue";
import type { SharedConnector, SharedConnectorAdapter, SharedMemberSettingsChange } from "./shared";
import ToolRuleRow from "./ToolRuleRow.vue";

/**
 * Scope-agnostic detail & personal configuration dialog for a shared connector template:
 * authentication prompt when not connected, or per-member enable switch, tool rules,
 * refresh, re-auth, disconnect, and (for editors/admins) edit/remove.
 */
const open = defineModel<boolean>("open", { default: false });
const props = defineProps<{
	adapter: SharedConnectorAdapter;
	connector: SharedConnector | null;
	editable: boolean;
	authenticating: boolean;
}>();

const emit = defineEmits<{
	updated: [connector: SharedConnector];
	removed: [connectorId: string];
	authenticate: [connector: SharedConnector];
	changeKey: [connector: SharedConnector];
	edit: [connector: SharedConnector];
}>();

const c = computed(() => props.connector);
const query = ref("");
const refreshing = ref(false);

watch(
	() => props.connector?.id,
	() => {
		query.value = "";
		refreshing.value = false;
	},
);

const counts = computed(() => {
	const tools = c.value?.tools ?? [];
	return {
		allow: tools.filter((tool) => tool.rule === "allow").length,
		ask: tools.filter((tool) => tool.rule === "ask").length,
		off: tools.filter((tool) => tool.rule === "off").length,
	};
});

const countsSummary = computed(() => {
	const parts: string[] = [];
	if (counts.value.allow) parts.push(`${counts.value.allow} always allowed`);
	if (counts.value.ask) parts.push(`${counts.value.ask} ask first`);
	if (counts.value.off) parts.push(`${counts.value.off} off`);
	return parts.join(" · ");
});

const shown = computed(() => {
	const tools = c.value?.tools ?? [];
	const words = query.value.trim().toLowerCase();
	if (!words) return tools;
	return tools.filter((tool) => `${tool.title ?? ""} ${tool.name} ${tool.description ?? ""}`.toLowerCase().includes(words));
});

const enabled = computed({
	get: () => c.value?.enabled ?? true,
	set: (value: boolean) => void save({ enabled: value }),
});

const allRule = computed({
	get: () => {
		const tools = c.value?.tools ?? [];
		const rules = new Set(tools.map((tool) => tool.rule));
		return rules.size === 1 ? [...rules][0]! : null;
	},
	set: (value: Rule | null) => {
		if (value && c.value) void save({ rules: Object.fromEntries(c.value.tools.map((tool) => [tool.name, value])) });
	},
});

async function save(change: SharedMemberSettingsChange) {
	if (!c.value) return;
	try {
		const updated = await props.adapter.changeSettings(c.value.id, change);
		emit("updated", updated);
	} catch (error) {
		toast.error(error instanceof Error ? error.message : "Not saved.");
	}
}

async function saveToolRule(toolName: string, rule: Rule) {
	if (!c.value) return;
	const updated = await props.adapter.changeSettings(c.value.id, { rules: { [toolName]: rule } });
	emit("updated", updated);
}

async function refresh() {
	if (!c.value) return;
	refreshing.value = true;
	try {
		const fresh = await props.adapter.refresh(c.value.id);
		emit("updated", fresh);
		toast.success(`${fresh.name}: ${fresh.tools.length} tools`);
	} catch (error) {
		toast.error(error instanceof Error ? error.message : "Could not list the tools.");
	} finally {
		refreshing.value = false;
	}
}

async function disconnect() {
	if (!c.value) return;
	const updated = await props.adapter.confirmDisconnect(c.value);
	if (updated) emit("updated", updated);
}

async function removeTemplate() {
	if (!c.value) return;
	const id = c.value.id;
	if (await props.adapter.confirmRemove(c.value)) {
		open.value = false;
		emit("removed", id);
	}
}

const statusText = computed(() => {
	if (!c.value) return "";
	if (c.value.status === "not_connected") return "Not connected";
	if (c.value.status === "needs_sign_in") return "Sign-in ended";
	if (c.value.status === "error") return "Not working";
	return c.value.auth === "oauth" ? "Authenticated" : "Connected";
});

const signInText = computed(() => {
	if (!c.value) return "";
	if (c.value.auth === "none") return `None. Everyone ${props.adapter.copy.inScope} can use this server without signing in.`;
	if (c.value.auth === "headers") {
		return `Personal API key in the ${c.value.headerNames.join(", ")} header. Saved encrypted for your account only.`;
	}
	if (c.value.oauthClientId) return `OAuth, through the ${props.adapter.copy.scopeNoun}'s app (client ID ${c.value.oauthClientId}). Each member signs in to their own account.`;
	return `OAuth. Each member signs in to their own ${c.value.name} account.`;
});

function copyUrl() {
	if (!c.value) return;
	void navigator.clipboard?.writeText(c.value.url);
	toast.success("Copied the server URL");
}

function triggerAuth() {
	if (c.value) emit("authenticate", c.value);
}

function triggerChangeKey() {
	if (c.value) emit("changeKey", c.value);
}

function triggerEdit() {
	if (c.value) emit("edit", c.value);
}
</script>

<template>
	<Dialog v-model:open="open" :title="c?.name ?? 'Connector'" size="2xl">
		<div v-if="c" class="flex flex-col">
			<ScrollArea class="-mx-3 min-h-0" viewport-class="scroll-fade-y max-h-[min(68dvh,640px)] px-3 [--scroll-fade-size:20px] [--scroll-fade-range:20px]">
				<div class="space-y-5 pb-3">
					<div class="flex flex-wrap items-center gap-x-3.5 gap-y-3">
						<div class="relative flex shrink-0">
							<ConnectorAvatar :name="c.name" :icon="c.icon" size="xl" />
							<span
								v-if="c.status === 'connected' && c.enabled"
								class="absolute -bottom-0.5 -right-0.5 flex size-3.5 items-center justify-center rounded-full bg-surface-green-7 text-white ring-2 ring-[--surface-elevation-1]"
								aria-hidden="true"
							>
								<span class="lucide-check size-2" />
							</span>
						</div>
						<div class="min-w-0 flex-1 basis-48 space-y-0.5">
							<p class="text-sm font-medium text-ink-gray-9">{{ statusText }}</p>
							<p v-if="c.serverName || c.host" class="truncate text-xs text-ink-gray-6">{{ c.serverName || c.host }}</p>
						</div>
						<Switch v-if="c.status === 'connected'" v-model="enabled" :label="`Use ${adapter.copy.inScope}`" />
					</div>

					<Alert
						v-if="c.status === 'not_connected'"
						theme="blue"
						:title="`Connect your ${c.name} account`"
						:description="`This connector is set up for the ${adapter.copy.scopeNoun}. Authenticate with your own account so ${brandName} can use ${c.name} for you here.`"
						:primary-action="{ label: authenticating ? 'Authenticating…' : 'Authenticate', loading: authenticating, onClick: triggerAuth }"
					/>
					<Alert
						v-else-if="c.status === 'needs_sign_in'"
						theme="amber"
						title="Sign in again"
						:description="c.lastError ?? `${c.name} ended your sign-in.`"
						:primary-action="{ label: authenticating ? 'Authenticating…' : 'Sign in again', loading: authenticating, onClick: triggerAuth }"
					/>
					<Alert
						v-else-if="c.status === 'error'"
						theme="red"
						:title="`${c.name} is not working`"
						:description="c.lastError ?? ''"
						:primary-action="c.auth === 'headers' ? { label: 'Update key', onClick: triggerChangeKey } : { label: 'Try again', onClick: refresh }"
					/>

					<div class="flex flex-wrap gap-2">
						<Button v-if="c.status !== 'not_connected'" icon-left="lucide-refresh-cw" label="Refresh tools" :loading="refreshing" @click="refresh" />
						<Button v-if="c.auth === 'oauth' && c.status !== 'not_connected'" icon-left="lucide-log-in" label="Sign in again" :loading="authenticating" @click="triggerAuth" />
						<Button v-if="c.auth === 'headers' && c.status !== 'not_connected'" icon-left="lucide-key-round" label="Update key" @click="triggerChangeKey" />
						<Button v-if="c.auth !== 'none' && c.status !== 'not_connected'" variant="subtle" icon-left="lucide-unlink" label="Disconnect" @click="disconnect" />
						<Button v-if="editable" variant="subtle" icon-left="lucide-pencil" label="Edit connector" @click="triggerEdit" />
					</div>

					<section v-if="c.status === 'connected'" class="space-y-3 pt-1">
						<div class="flex flex-wrap items-end justify-between gap-3">
							<div>
								<h3 class="text-base-semibold text-ink-gray-9">Tools</h3>
								<p v-if="countsSummary" class="text-p-sm tabular-nums text-ink-gray-6">{{ countsSummary }}</p>
							</div>
							<div v-if="c.tools.length" class="flex items-center gap-2">
								<span class="text-sm text-ink-gray-6" aria-hidden="true">All tools</span>
								<Select v-model="allRule" :options="RULES" placeholder="Mixed" class="w-40 data-[placeholder]:text-ink-gray-7" aria-label="Rule for all tools" />
							</div>
						</div>
						<TextInput v-if="c.tools.length > 8" v-model="query" type="search" placeholder="Search tools" aria-label="Search tools">
							<template #prefix><span class="lucide-search size-4 text-ink-gray-5" aria-hidden="true" /></template>
						</TextInput>
						<div v-if="shown.length" class="divide-y divide-outline-gray-1 border-b border-outline-gray-1">
							<ToolRuleRow v-for="tool in shown" :key="tool.name" :connector="c" :tool="tool" :save-rule="saveToolRule" />
						</div>
						<p v-if="!c.tools.length" class="py-6 text-center text-p-sm text-ink-gray-6">This server lists no tools.</p>
						<p v-else-if="!shown.length" class="py-6 text-center text-p-sm text-ink-gray-6">No tools match “{{ query }}”.</p>
						<p class="text-p-sm text-ink-gray-6">Rules apply only to your account. “Read-only” is reported by {{ c.name }}.</p>
					</section>

					<section class="space-y-2 pt-1">
						<h3 class="text-base-semibold text-ink-gray-9">Details</h3>
						<dl class="divide-y divide-outline-gray-1 text-sm leading-normal">
							<div class="grid grid-cols-[7rem_minmax(0,1fr)] items-baseline gap-3 py-2 sm:grid-cols-[8rem_minmax(0,1fr)]">
								<dt class="text-ink-gray-6">Server URL</dt>
								<dd class="flex min-w-0 items-center gap-1">
									<span class="truncate font-mono text-xs text-ink-gray-7" :title="c.url">{{ c.url }}</span>
									<Button variant="ghost" size="sm" icon="lucide-copy" aria-label="Copy the server URL" class="touch-target -my-1" @click="copyUrl" />
								</dd>
							</div>
							<div class="grid grid-cols-[7rem_minmax(0,1fr)] items-baseline gap-3 py-2 sm:grid-cols-[8rem_minmax(0,1fr)]">
								<dt class="text-ink-gray-6">Sign-in</dt>
								<dd class="text-ink-gray-7">{{ signInText }}</dd>
							</div>
							<div v-if="c.status === 'connected'" class="grid grid-cols-[7rem_minmax(0,1fr)] items-baseline gap-3 py-2 sm:grid-cols-[8rem_minmax(0,1fr)]">
								<dt class="text-ink-gray-6">Tools checked</dt>
								<dd class="tabular-nums text-ink-gray-7">{{ c.toolsCheckedAt ? when(c.toolsCheckedAt) : "Never" }}</dd>
							</div>
							<div class="grid grid-cols-[7rem_minmax(0,1fr)] items-baseline gap-3 py-2 sm:grid-cols-[8rem_minmax(0,1fr)]">
								<dt class="text-ink-gray-6">Added</dt>
								<dd class="tabular-nums text-ink-gray-7">{{ fullDate(c.createdAt) }}</dd>
							</div>
							<div v-if="c.status !== 'not_connected'" class="grid grid-cols-[7rem_minmax(0,1fr)] items-baseline gap-3 py-2 sm:grid-cols-[8rem_minmax(0,1fr)]">
								<dt class="text-ink-gray-6">Last used</dt>
								<dd class="tabular-nums text-ink-gray-7">{{ c.lastUsedAt ? when(c.lastUsedAt) : "Never" }}</dd>
							</div>
						</dl>
					</section>
				</div>
			</ScrollArea>

			<div v-if="editable" class="mt-4 border-t border-outline-gray-1 pt-3">
				<Button theme="red" variant="ghost" icon-left="lucide-trash-2" :label="adapter.copy.removeAction" class="touch-target -ml-2" @click="removeTemplate" />
			</div>
		</div>
	</Dialog>
</template>
