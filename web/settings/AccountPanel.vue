<script setup lang="ts">
import { Alert, Badge, Button, SettingsRow } from "frappe-ui";
import { computed, onMounted, ref } from "vue";
import { MCP_PATH, MCP_READ_SCOPE, MCP_WRITE_SCOPE, visibleScopes } from "../../shared/mcp-auth";
import { me, signOut } from "../account";
import { ApiError } from "../api";
import { disconnectApp, listConnectedApps, type ConnectedApp } from "../oauth";
import PanelBody from "./PanelBody.vue";
import PanelHeader from "./PanelHeader.vue";

const apps = ref<ConnectedApp[] | null>(null);
const loadError = ref("");
const actionError = ref("");
const disconnecting = ref<string | null>(null);
const copied = ref(false);

const isOrgAdmin = computed(() => me.value?.user.role === "admin");
const mcpUrl = computed(() => `${location.origin}${MCP_PATH}`);

function scopeLabel(scope: string): string {
	if (scope === MCP_READ_SCOPE) return "Read";
	if (scope === MCP_WRITE_SCOPE) return "Write";
	if (scope === "offline_access") return "Auto-refresh";
	return scope;
}

function formatDate(iso: string): string {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return "";
	return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

async function loadApps() {
	loadError.value = "";
	actionError.value = "";
	try {
		apps.value = await listConnectedApps();
	} catch (cause) {
		loadError.value = cause instanceof Error ? cause.message : "Could not load connected apps.";
	}
}

async function revoke(app: ConnectedApp) {
	if (disconnecting.value !== null) return;
	disconnecting.value = app.id;
	actionError.value = "";
	try {
		await disconnectApp(app.id);
		apps.value = (apps.value ?? []).filter((each) => each.id !== app.id);
	} catch (cause) {
		if (cause instanceof ApiError && cause.status === 404) {
			await loadApps();
			return;
		}
		actionError.value = cause instanceof Error ? cause.message : "Could not disconnect this app.";
	} finally {
		disconnecting.value = null;
	}
}

async function copyMcpUrl() {
	try {
		await navigator.clipboard.writeText(mcpUrl.value);
		copied.value = true;
		setTimeout(() => {
			copied.value = false;
		}, 2000);
	} catch {
		copied.value = false;
	}
}

onMounted(() => {
	if (me.value) void loadApps();
});
</script>

<template>
	<PanelHeader title="Account" />
	<PanelBody>
		<div v-if="me" class="space-y-8">
			<div class="divide-y divide-outline-gray-1">
				<SettingsRow title="Signed in as" :description="me.user.email">
					<Button icon-left="lucide-log-out" label="Sign out" @click="signOut" />
				</SettingsRow>
				<SettingsRow v-if="isOrgAdmin" title="MCP server" :description="`Connect Claude, Cursor, or another MCP client to ${mcpUrl} using OAuth.`">
					<Button :icon-left="copied ? 'lucide-check' : 'lucide-copy'" :label="copied ? 'Copied' : 'Copy URL'" @click="copyMcpUrl" />
				</SettingsRow>
			</div>

			<div class="space-y-3">
				<div>
					<h3 class="text-base-semibold text-ink-gray-9">Connected apps</h3>
					<p class="mt-0.5 text-p-sm text-ink-gray-5">External apps authorized to act with your permissions. Disconnecting revokes access immediately.</p>
				</div>

				<Alert v-if="actionError" theme="red" title="Could not disconnect app" :description="actionError" />

				<div v-if="loadError" class="space-y-2">
					<Alert theme="red" title="Connected apps" :description="loadError" />
					<Button variant="outline" size="sm" label="Try again" @click="loadApps" />
				</div>

				<div v-else-if="apps === null" class="py-3 text-sm text-ink-gray-5">Loading connected apps…</div>

				<div v-else-if="apps.length === 0" class="rounded-5 border border-outline-gray-1 bg-surface-gray-1 px-4 py-3 text-p-sm text-ink-gray-5">No external apps connected.</div>

				<div v-else class="divide-y divide-outline-gray-1 rounded-5 border border-outline-gray-1">
					<div v-for="app in apps" :key="app.id" class="flex items-center justify-between gap-3 px-4 py-3">
						<div class="min-w-0 space-y-1">
							<div class="flex flex-wrap items-center gap-1.5">
								<span class="truncate text-sm-medium text-ink-gray-9">{{ app.clientName }}</span>
								<Badge v-for="scope in visibleScopes(app.scopes)" :key="scope" :label="scopeLabel(scope)" size="sm" variant="subtle" theme="gray" />
							</div>
							<p class="text-xs text-ink-gray-5">Connected {{ formatDate(app.updatedAt) }}</p>
						</div>
						<Button variant="subtle" theme="red" size="sm" label="Disconnect" :loading="disconnecting === app.id" :disabled="disconnecting !== null" @click="revoke(app)" />
					</div>
				</div>
			</div>
		</div>
	</PanelBody>
</template>
