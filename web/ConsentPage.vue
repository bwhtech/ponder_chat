<script setup lang="ts">
import { Alert, Badge, Button, Switch } from "frappe-ui";
import { computed, onMounted, ref } from "vue";
import { describeScope, MCP_READ_SCOPE, MCP_WRITE_SCOPE } from "../shared/mcp-auth";
import BrandLogo from "./BrandLogo.vue";
import { appName } from "./brand";
import { extractConsentQuery, loadConsentInfo, submitConsent, type ConsentInfo } from "./oauth";

const loading = ref(true);
const submitting = ref<"allow" | "deny" | null>(null);
const loadError = ref("");
const actionError = ref("");
const info = ref<ConsentInfo | null>(null);
const allowWrite = ref(true);

const oauthQuery = computed(() => extractConsentQuery(location.search));
const effectiveAppName = computed(() => info.value?.appName ?? appName.value);
const isOrgAdmin = computed(() => info.value?.principal.role === "admin");

const roleLabel = computed(() => {
	const principal = info.value?.principal;
	if (!principal) return "";
	if (principal.role === "admin") return "Org admin";
	if (principal.adminScope === "team") return "Team admin";
	return "Member";
});

const requestsWrite = computed(() => info.value?.requestedScopes.includes(MCP_WRITE_SCOPE) === true);
const requestsRead = computed(() => info.value?.requestedScopes.includes(MCP_READ_SCOPE) === true);

const readScopeInfo = computed(() => describeScope(MCP_READ_SCOPE, effectiveAppName.value, isOrgAdmin.value));
const writeScopeInfo = computed(() => describeScope(MCP_WRITE_SCOPE, effectiveAppName.value, isOrgAdmin.value));

const additionalScopes = computed(() => {
	const requested = info.value?.requestedScopes ?? [];
	const seen = new Set<string>();
	return requested
		.filter((scope) => {
			if (scope === MCP_READ_SCOPE || scope === MCP_WRITE_SCOPE || seen.has(scope)) return false;
			seen.add(scope);
			return true;
		})
		.map((scope) => ({
			...describeScope(scope, effectiveAppName.value, isOrgAdmin.value),
			icon: scopeIcon(scope),
		}));
});

function scopeIcon(scope: string): string {
	if (scope === "offline_access") return "lucide-refresh-cw";
	if (scope === "email") return "lucide-mail";
	if (scope === "openid" || scope === "profile") return "lucide-user";
	return "lucide-shield-check";
}

const redirectHost = computed(() => {
	const uri = info.value?.client.redirectUri;
	if (uri === null || uri === undefined || uri.length === 0) return "";
	try {
		return new URL(uri).host || uri;
	} catch {
		return uri;
	}
});

const acceptedScopes = computed(() => {
	const requested = info.value?.requestedScopes ?? [];
	return requested.filter((scope) => scope !== MCP_WRITE_SCOPE || allowWrite.value);
});

async function load() {
	loading.value = true;
	loadError.value = "";
	if (oauthQuery.value.length === 0) {
		loadError.value = "This authorization link is missing its request details.";
		loading.value = false;
		return;
	}
	try {
		const loaded = await loadConsentInfo(oauthQuery.value);
		info.value = loaded;
		allowWrite.value = loaded.requestedScopes.includes(MCP_WRITE_SCOPE);
	} catch (cause) {
		loadError.value = cause instanceof Error ? cause.message : "Could not verify this authorization request.";
	} finally {
		loading.value = false;
	}
}

async function decide(accept: boolean) {
	if (submitting.value !== null || !info.value) return;
	submitting.value = accept ? "allow" : "deny";
	actionError.value = "";
	try {
		const narrowed = requestsWrite.value && !allowWrite.value;
		const scope = accept && narrowed ? acceptedScopes.value.join(" ") : undefined;
		const url = await submitConsent({ accept, scope, oauthQuery: oauthQuery.value });
		location.assign(url);
	} catch (cause) {
		actionError.value = cause instanceof Error ? cause.message : "Could not complete authorization.";
		submitting.value = null;
	}
}

function goHome() {
	location.assign("/");
}

onMounted(() => {
	void load();
});
</script>

<template>
	<main class="flex min-h-dvh items-center justify-center bg-surface-base px-4 py-10 text-ink-gray-8" data-slot="oauth-consent">
		<div class="flex w-full max-w-md flex-col gap-6">
			<div class="flex flex-col items-center gap-3 text-center">
				<BrandLogo class="mb-1 size-11" />
				<h1 v-if="info" class="text-3xl-semibold text-ink-gray-9">Authorize {{ info.client.name }}</h1>
				<h1 v-else class="text-3xl-semibold text-ink-gray-9">Connect to {{ effectiveAppName }}</h1>
				<p v-if="info" class="text-p-base text-ink-gray-6">
					<span class="font-medium text-ink-gray-8">{{ info.client.name }}</span> wants to connect to your {{ effectiveAppName }} account.
				</p>
			</div>

			<div v-if="loading" class="rounded-6 border border-outline-gray-1 bg-surface-base p-6 text-center text-p-sm text-ink-gray-5" aria-busy="true">
				Checking authorization request…
			</div>

			<template v-else-if="loadError">
				<Alert theme="red" title="Authorization request invalid" :description="loadError" />
				<Button variant="outline" size="md" class="mx-auto" label="Back to app" @click="goHome" />
			</template>

			<template v-else-if="info">
				<div class="rounded-6 border border-outline-gray-2 bg-surface-base divide-y divide-outline-gray-1">
					<div class="flex items-center justify-between gap-3 px-4 py-3">
						<div class="min-w-0">
							<p class="text-xs text-ink-gray-5">Signed in as</p>
							<p class="truncate text-sm-medium text-ink-gray-9">{{ info.principal.email }}</p>
						</div>
						<Badge :label="roleLabel" variant="subtle" :theme="isOrgAdmin ? 'blue' : 'gray'" />
					</div>

					<div v-if="redirectHost" class="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
						<span class="text-ink-gray-5">Redirects to</span>
						<span class="truncate font-mono text-xs text-ink-gray-7">{{ redirectHost }}</span>
					</div>

					<div class="space-y-3 px-4 py-4">
						<p class="text-sm-medium text-ink-gray-8">Permissions requested</p>

						<div v-if="requestsRead" class="flex items-start gap-2.5">
							<span class="lucide-eye mt-0.5 size-4 shrink-0 text-ink-gray-6" aria-hidden="true" />
							<div class="min-w-0 flex-1">
								<p class="text-sm-medium text-ink-gray-9">{{ readScopeInfo.title }}</p>
								<p class="text-p-sm text-ink-gray-6">{{ readScopeInfo.description }}</p>
							</div>
						</div>

						<div v-if="requestsWrite" class="flex items-start justify-between gap-3">
							<div class="flex items-start gap-2.5">
								<span class="lucide-pencil mt-0.5 size-4 shrink-0 text-ink-gray-6" aria-hidden="true" />
								<div class="min-w-0 flex-1">
									<p class="text-sm-medium text-ink-gray-9">{{ writeScopeInfo.title }}</p>
									<p class="text-p-sm text-ink-gray-6">{{ writeScopeInfo.description }}</p>
								</div>
							</div>
							<Switch v-model="allowWrite" :disabled="!info.canApprove || submitting !== null" aria-label="Allow write access" />
						</div>

						<div v-for="extra in additionalScopes" :key="extra.scope" class="flex items-start gap-2.5">
							<span :class="[extra.icon, 'mt-0.5 size-4 shrink-0 text-ink-gray-6']" aria-hidden="true" />
							<div class="min-w-0 flex-1">
								<p class="text-sm-medium text-ink-gray-9">{{ extra.title }}</p>
								<p class="text-p-sm text-ink-gray-6">{{ extra.description }}</p>
							</div>
						</div>

						<p v-if="!requestsRead && !requestsWrite && additionalScopes.length === 0" class="text-p-sm text-ink-gray-6">Verify your {{ effectiveAppName }} account identity.</p>
					</div>

					<div class="flex items-start gap-2 bg-surface-gray-1 px-4 py-3 text-p-sm text-ink-gray-6 rounded-b-6">
						<span class="lucide-lock mt-0.5 size-3.5 shrink-0 text-ink-gray-5" aria-hidden="true" />
						<span>Chat messages, private workspaces, and secret credentials are never shared. You can disconnect this app at any time in Settings.</span>
					</div>
				</div>

				<Alert v-if="!info.canApprove && info.reason" theme="amber" title="Permission required" :description="info.reason" />
				<Alert v-if="actionError" theme="red" title="Could not complete authorization" :description="actionError" />

				<div class="flex items-center justify-end gap-2">
					<Button variant="outline" size="md" label="Cancel" :loading="submitting === 'deny'" :disabled="submitting !== null" @click="decide(false)" />
					<Button
						variant="solid"
						theme="gray"
						size="md"
						label="Allow access"
						:loading="submitting === 'allow'"
						:disabled="!info.canApprove || submitting !== null"
						@click="decide(true)"
					/>
				</div>
			</template>
		</div>
	</main>
</template>
