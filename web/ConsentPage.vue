<script setup lang="ts">
import { Alert, Badge, Button, Switch } from "frappe-ui";
import { computed, onMounted, ref } from "vue";
import { describeScope, MCP_READ_SCOPE, MCP_WRITE_SCOPE } from "../shared/mcp-auth";
import BrandLogo from "./BrandLogo.vue";
import EmptyState from "./EmptyState.vue";
import { appName } from "./brand";
import { extractConsentQuery, loadConsentInfo, submitConsent, type ConsentInfo } from "./oauth";

const loading = ref(true);
const submitting = ref<"allow" | "deny" | null>(null);
const submitted = ref(false);
const loadError = ref("");
const loadErrorKind = ref<"expired" | "transient">("expired");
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
const requestsOffline = computed(() => info.value?.requestedScopes.includes("offline_access") === true);
const hasMcpScopes = computed(() => requestsRead.value || requestsWrite.value);

const identitySummary = computed(() => {
	const scopes = new Set(info.value?.requestedScopes ?? []);
	const hasOpenId = scopes.has("openid");
	const hasProfile = scopes.has("profile");
	const hasEmail = scopes.has("email");
	if (!hasOpenId && !hasProfile && !hasEmail) return "";
	const shared: string[] = [];
	if (hasProfile) shared.push("display name");
	if (hasEmail) shared.push("email address");
	if (hasOpenId && shared.length > 0) return `Confirm your identity and share your ${shared.join(" and ")}.`;
	if (shared.length > 0) return `Share your ${shared.join(" and ")}.`;
	return `Confirm your signed-in ${effectiveAppName.value} account identity.`;
});

const otherScopes = computed(() => {
	const known = new Set([MCP_READ_SCOPE, MCP_WRITE_SCOPE, "openid", "profile", "email", "offline_access"]);
	const seen = new Set<string>();
	return (info.value?.requestedScopes ?? [])
		.filter((scope) => {
			if (known.has(scope) || seen.has(scope)) return false;
			seen.add(scope);
			return true;
		})
		.map((scope) => describeScope(scope, effectiveAppName.value, isOrgAdmin.value));
});

function hostOf(uri: string | null | undefined): string {
	if (uri === null || uri === undefined || uri.length === 0) return "";
	try {
		return new URL(uri).host || uri;
	} catch {
		return uri;
	}
}

const redirectHost = computed(() => hostOf(info.value?.client.redirectUri));
const clientHost = computed(() => hostOf(info.value?.client.uri));

const writeSummary = computed(() =>
	isOrgAdmin.value
		? "Change roles, ban or sign out users, invite people, manage credits, and edit teams, skills, tools, and settings."
		: `Make changes in ${effectiveAppName.value} that your account has permission to make.`,
);

const readSummary = computed(() =>
	isOrgAdmin.value
		? "View people, teams, usage reports, credits, skills, tools, settings, and organisation workspaces."
		: `View ${effectiveAppName.value} data your account has permission to access.`,
);

const primaryLabel = computed(() => {
	if (submitting.value === "allow") return "Connecting…";
	if (requestsWrite.value && allowWrite.value) return "Allow read and write";
	if (requestsRead.value) return "Allow read-only";
	return "Continue";
});

const denyLabel = computed(() => (submitting.value === "deny" ? "Cancelling…" : "Don't allow"));

const acceptedScopes = computed(() => {
	const requested = info.value?.requestedScopes ?? [];
	return requested.filter((scope) => scope !== MCP_WRITE_SCOPE || allowWrite.value);
});

const errorTitle = computed(() => (loadErrorKind.value === "transient" ? "Could not load connection request" : "This connection link has expired"));

async function load() {
	loading.value = true;
	loadError.value = "";
	if (oauthQuery.value.length === 0) {
		loadErrorKind.value = "expired";
		loadError.value = "This link is missing its connection details. Start the connection again from the app you are connecting.";
		loading.value = false;
		return;
	}
	try {
		const loaded = await loadConsentInfo(oauthQuery.value);
		info.value = loaded;
		allowWrite.value = loaded.requestedScopes.includes(MCP_WRITE_SCOPE);
	} catch (cause) {
		const message = cause instanceof Error ? cause.message : "Could not verify this connection request.";
		const looksTransient = /network|fetch|reach|timeout|500|502|503|504/i.test(message);
		loadErrorKind.value = looksTransient ? "transient" : "expired";
		loadError.value = message;
	} finally {
		loading.value = false;
	}
}

async function decide(accept: boolean) {
	if (submitting.value !== null || !info.value) return;
	if (accept && !info.value.canApprove) return;
	submitting.value = accept ? "allow" : "deny";
	actionError.value = "";
	try {
		const narrowed = requestsWrite.value && !allowWrite.value;
		const scope = accept && narrowed ? acceptedScopes.value.join(" ") : undefined;
		const url = await submitConsent({ accept, scope, oauthQuery: oauthQuery.value });
		if (accept) submitted.value = true;
		location.assign(url);
	} catch (cause) {
		actionError.value = cause instanceof Error ? cause.message : "Could not complete connection.";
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
	<main
		class="flex min-h-dvh flex-col items-center bg-surface-base px-4 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] text-ink-gray-8 sm:pt-[clamp(2.5rem,8vh,4.5rem)]"
		data-slot="oauth-consent"
	>
		<div class="flex w-full max-w-[420px] flex-1 flex-col gap-6 sm:flex-initial">
			<!-- Error state: shared EmptyState recipe inside the same top-anchored shell -->
			<template v-if="!loading && loadError">
				<div class="flex flex-col items-center">
					<BrandLogo class="size-11" />
				</div>
				<EmptyState :icon="loadErrorKind === 'transient' ? 'lucide-wifi-off' : 'lucide-link-2-off'" :title="errorTitle" :body="loadError" alert class="!py-6">
					<div class="flex flex-wrap items-center justify-center gap-2">
						<Button
							v-if="loadErrorKind === 'transient'"
							variant="solid"
							theme="gray"
							size="md"
							class="consent-press [@media(pointer:coarse)]:h-11"
							label="Try again"
							@click="load"
						/>
						<Button variant="outline" size="md" class="consent-press [@media(pointer:coarse)]:h-11" :label="`Back to ${effectiveAppName}`" @click="goHome" />
					</div>
				</EmptyState>
			</template>

			<!-- Blocked state: non-org-admin sees immediate explanation + single safe exit -->
			<template v-else-if="!loading && info && !info.canApprove">
				<div class="flex flex-col items-center gap-2 text-center">
					<BrandLogo class="mb-1 size-11" />
					<h1 class="line-clamp-2 break-words text-balance text-4xl-semibold text-ink-gray-9">Connect {{ info.client.name }}</h1>
					<p class="flex flex-wrap items-center justify-center gap-x-1.5 gap-y-1 text-p-sm text-ink-gray-6">
						<span class="break-all">{{ info.principal.email }}</span>
						<span aria-hidden="true">·</span>
						<Badge :label="roleLabel" variant="subtle" theme="gray" />
					</p>
				</div>

				<EmptyState
					icon="lucide-shield-off"
					title="Organisation admin required"
					:body="info.reason ?? `Only ${effectiveAppName} organisation admins can connect ${info.client.name}.`"
					alert
					class="rounded-7 border border-outline-gray-2 !px-5 !py-8"
				>
					<Button
						variant="solid"
						theme="gray"
						size="md"
						data-slot="consent-deny"
						class="consent-press [@media(pointer:coarse)]:h-11"
						:label="submitting === 'deny' ? 'Returning…' : `Return to ${info.client.name}`"
						:loading="submitting === 'deny'"
						:disabled="submitting !== null && submitting !== 'deny'"
						@click="decide(false)"
					/>
				</EmptyState>

				<Alert v-if="actionError" theme="red" title="Could not cancel connection" :description="actionError" />
			</template>

			<!-- Submitted handoff confirmation (visible if custom-scheme / loopback redirect leaves tab open) -->
			<template v-else-if="submitted && info">
				<div class="flex flex-col items-center">
					<BrandLogo class="size-11" />
				</div>
				<EmptyState
					icon="lucide-check"
					:title="`Connected to ${info.client.name}`"
					:body="`Returning you to ${info.client.name}. You can close this tab if it doesn't switch automatically.`"
					class="consent-enter rounded-7 border border-outline-gray-2 !px-5 !py-8"
				/>
			</template>

			<!-- Loading skeleton & Ready consent share the exact same top-anchored frame (zero CLS) -->
			<template v-else>
				<header class="flex flex-col items-center gap-2 text-center">
					<BrandLogo class="mb-1 size-11" />
					<h1 class="line-clamp-2 break-words text-balance text-4xl-semibold text-ink-gray-9">
						<template v-if="info">Connect {{ info.client.name }}</template>
						<template v-else>Connect to {{ effectiveAppName }}</template>
					</h1>
					<p v-if="info" class="text-balance text-p-base text-ink-gray-6">to your {{ effectiveAppName }} account</p>
					<div v-else class="flex h-[1lh] items-center justify-center text-p-base">
						<span class="fui-skeleton block h-3.5 w-44 animate-pulse rounded bg-surface-gray-2 motion-reduce:animate-none" />
					</div>
					<p v-if="info" class="mt-0.5 flex flex-wrap items-center justify-center gap-x-1.5 gap-y-1 text-p-sm text-ink-gray-6">
						<span class="break-all text-ink-gray-7">{{ info.principal.email }}</span>
						<span aria-hidden="true">·</span>
						<Badge :label="roleLabel" variant="subtle" theme="gray" />
					</p>
					<div v-else class="mt-0.5 flex h-[1lh] items-center justify-center text-p-sm">
						<span class="fui-skeleton block h-3 w-36 animate-pulse rounded bg-surface-gray-2 motion-reduce:animate-none" />
					</div>
				</header>

				<!-- Loading card skeleton preserving loaded pitch -->
				<div
					v-if="loading"
					role="status"
					aria-busy="true"
					aria-label="Checking connection request"
					class="rounded-7 border border-outline-gray-2 bg-surface-base divide-y divide-outline-gray-2"
				>
					<div class="space-y-4 px-4 py-4">
						<div class="flex h-[1lh] items-center text-xs">
							<span class="fui-skeleton block h-3 w-32 animate-pulse rounded bg-surface-gray-2 motion-reduce:animate-none" />
						</div>
						<div class="space-y-2.5 rounded-5 border border-outline-gray-2 bg-surface-gray-1/50 p-3">
							<div class="flex h-[1lh] items-center text-sm">
								<span class="fui-skeleton block h-3.5 w-40 animate-pulse rounded bg-surface-gray-2 motion-reduce:animate-none" />
							</div>
							<div class="flex h-[1lh] items-center text-p-sm">
								<span class="fui-skeleton block h-3 w-full animate-pulse rounded bg-surface-gray-2 motion-reduce:animate-none" />
							</div>
							<div class="flex h-[1lh] items-center text-p-sm">
								<span class="fui-skeleton block h-3 w-4/5 animate-pulse rounded bg-surface-gray-2 motion-reduce:animate-none" />
							</div>
						</div>
						<div class="space-y-2 px-0.5">
							<div class="flex h-[1lh] items-center text-sm">
								<span class="fui-skeleton block h-3.5 w-36 animate-pulse rounded bg-surface-gray-2 motion-reduce:animate-none" />
							</div>
							<div class="flex h-[1lh] items-center text-p-sm">
								<span class="fui-skeleton block h-3 w-5/6 animate-pulse rounded bg-surface-gray-2 motion-reduce:animate-none" />
							</div>
						</div>
						<div class="space-y-2 border-t border-outline-gray-2 px-0.5 pt-3">
							<div class="flex h-[1lh] items-center text-sm">
								<span class="fui-skeleton block h-3.5 w-28 animate-pulse rounded bg-surface-gray-2 motion-reduce:animate-none" />
							</div>
							<div class="flex h-[1lh] items-center text-p-sm">
								<span class="fui-skeleton block h-3 w-3/4 animate-pulse rounded bg-surface-gray-2 motion-reduce:animate-none" />
							</div>
						</div>
					</div>
					<div class="rounded-b-7 bg-surface-gray-1 px-4 py-3.5">
						<div class="flex h-[1lh] items-center text-p-sm">
							<span class="fui-skeleton block h-3 w-3/4 animate-pulse rounded bg-surface-gray-2 motion-reduce:animate-none" />
						</div>
					</div>
				</div>

				<!-- Ready permissions card -->
				<section
					v-else-if="info"
					class="consent-enter rounded-7 border border-outline-gray-2 bg-surface-base divide-y divide-outline-gray-2"
					aria-labelledby="consent-permissions-heading"
				>
					<div class="px-4 py-3.5">
						<h2 id="consent-permissions-heading" class="text-xs font-medium text-ink-gray-6">{{ info.client.name }} will be able to</h2>

						<ul class="mt-3 space-y-3">
							<!-- High-stakes optional Write permission: visually emphasized & full-row tappable -->
							<li v-if="requestsWrite">
								<div
									class="rounded-5 border px-3 py-2.5 transition-[background-color,border-color] duration-150 ease-out-strong"
									:class="allowWrite ? 'border-outline-amber-2 bg-surface-amber-1' : 'border-outline-gray-2 bg-surface-gray-1'"
								>
									<label class="flex min-h-8 cursor-pointer items-center justify-between gap-3 select-none">
										<span class="flex min-w-0 items-center gap-2.5">
											<span
												class="lucide-pencil size-4 shrink-0 transition-colors duration-150 ease-out-strong"
												:class="allowWrite ? 'text-ink-amber-6' : 'text-ink-gray-4'"
												aria-hidden="true"
											/>
											<span class="text-sm-medium transition-colors duration-150 ease-out-strong" :class="allowWrite ? 'text-ink-gray-9' : 'text-ink-gray-6'">
												{{ isOrgAdmin ? "Make admin changes" : "Make changes" }}
											</span>
											<Badge :label="allowWrite ? 'Optional' : 'Off'" variant="subtle" :theme="allowWrite ? 'orange' : 'gray'" />
										</span>
										<Switch v-model="allowWrite" :disabled="submitting !== null" class="touch-target shrink-0" aria-label="Allow write access" />
									</label>
									<p class="mt-1.5 pl-[26px] text-pretty text-p-sm transition-colors duration-150 ease-out-strong" :class="allowWrite ? 'text-ink-gray-7' : 'text-ink-gray-6'">
										<template v-if="allowWrite">{{ writeSummary }}</template>
										<template v-else>Not granted — {{ info.client.name }} will have read-only access.</template>
									</p>
								</div>
							</li>

							<!-- Read permission -->
							<li v-if="requestsRead" class="flex items-start gap-3 px-0.5">
								<span class="lucide-eye mt-0.5 size-4 shrink-0 text-ink-gray-6" aria-hidden="true" />
								<div class="min-w-0 flex-1">
									<p class="text-sm-medium text-ink-gray-9">{{ isOrgAdmin ? "Read organisation data" : "Read access" }}</p>
									<p class="mt-0.5 text-pretty text-p-sm text-ink-gray-6">{{ readSummary }}</p>
								</div>
							</li>

							<!-- Identity-only or grouped OIDC identity + offline access -->
							<li v-if="identitySummary" class="flex items-start gap-3 px-0.5" :class="{ 'border-t border-outline-gray-2 pt-3': hasMcpScopes }">
								<span class="lucide-user mt-0.5 size-4 shrink-0 text-ink-gray-6" aria-hidden="true" />
								<div class="min-w-0 flex-1">
									<p class="text-sm-medium text-ink-gray-9">Account identity</p>
									<p class="mt-0.5 text-pretty text-p-sm text-ink-gray-6">{{ identitySummary }}</p>
								</div>
							</li>

							<li v-if="requestsOffline" class="flex items-start gap-3 px-0.5">
								<span class="lucide-refresh-cw mt-0.5 size-4 shrink-0 text-ink-gray-6" aria-hidden="true" />
								<div class="min-w-0 flex-1">
									<p class="text-sm-medium text-ink-gray-9">Keep access in the background</p>
									<p class="mt-0.5 text-pretty text-p-sm text-ink-gray-6">Refreshes access until revoked in Settings → Account.</p>
								</div>
							</li>

							<li v-for="extra in otherScopes" :key="extra.scope" class="flex items-start gap-3 px-0.5">
								<span class="lucide-key mt-0.5 size-4 shrink-0 text-ink-gray-6" aria-hidden="true" />
								<div class="min-w-0 flex-1">
									<p class="text-sm-medium text-ink-gray-9">Other permission ({{ extra.title }})</p>
									<p class="mt-0.5 text-pretty text-p-sm text-ink-gray-6">{{ extra.description }}</p>
								</div>
							</li>

							<li v-if="!hasMcpScopes && !identitySummary && !requestsOffline && otherScopes.length === 0" class="flex items-start gap-3 px-0.5">
								<span class="lucide-user mt-0.5 size-4 shrink-0 text-ink-gray-6" aria-hidden="true" />
								<p class="text-pretty text-p-sm text-ink-gray-6">Verify your signed-in {{ effectiveAppName }} account.</p>
							</li>
						</ul>
					</div>

					<!-- Privacy boundary + verifiable callback destination on same icon rail -->
					<div class="rounded-b-7 bg-surface-gray-1 px-4 py-3.5">
						<div class="flex items-start gap-3 text-p-sm text-ink-gray-6">
							<span class="lucide-lock mt-0.5 size-4 shrink-0 text-ink-gray-5" aria-hidden="true" />
							<div class="min-w-0 flex-1 space-y-1">
								<p class="text-pretty">Chat messages, private workspaces, and secret credentials are never shared.</p>
								<p v-if="redirectHost || clientHost" class="break-all text-xs text-ink-gray-6 tabular-nums">
									<template v-if="redirectHost">Returns to {{ redirectHost }}</template>
									<template v-if="redirectHost && clientHost"> · </template>
									<template v-if="clientHost">{{ clientHost }}</template>
								</p>
							</div>
						</div>
					</div>
				</section>

				<Alert v-if="actionError" theme="red" title="Could not complete connection" :description="actionError" />

				<!-- Full-width card-aligned actions (sticky with safe-area padding on small phones) -->
				<div
					class="consent-actions sticky bottom-0 z-10 -mx-4 mt-auto grid grid-cols-2 gap-2.5 border-t border-outline-gray-2 bg-surface-base/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur-md sm:static sm:mx-0 sm:mt-0 sm:border-0 sm:bg-transparent sm:p-0 sm:backdrop-blur-none"
				>
					<Button
						variant="outline"
						size="md"
						data-slot="consent-deny"
						class="consent-press w-full select-none [@media(pointer:coarse)]:h-11"
						:label="denyLabel"
						:loading="submitting === 'deny'"
						:disabled="loading || (submitting !== null && submitting !== 'deny')"
						@click="decide(false)"
					/>
					<Button
						variant="solid"
						theme="gray"
						size="md"
						data-slot="consent-allow"
						class="consent-press w-full select-none [@media(pointer:coarse)]:h-11"
						:label="primaryLabel"
						:loading="submitting === 'allow'"
						:disabled="loading || !info || (submitting !== null && submitting !== 'allow')"
						@click="decide(true)"
					/>
				</div>
			</template>
		</div>
	</main>
</template>

<style scoped>
@keyframes consent-enter {
	from {
		opacity: 0;
		transform: translateY(6px);
	}
	to {
		opacity: 1;
		transform: translateY(0);
	}
}

.consent-enter {
	animation: consent-enter 200ms var(--ease-out-strong) both;
}

.consent-actions {
	animation: consent-enter 200ms var(--ease-out-strong) 35ms both;
}

.consent-press {
	transition: transform 120ms var(--ease-out-strong);
}

.consent-press:active:not(:disabled) {
	transform: scale(0.97);
}

@media (prefers-reduced-motion: reduce) {
	.consent-enter,
	.consent-actions {
		animation: none;
	}
	.consent-press,
	.consent-press:active:not(:disabled) {
		transition: none;
		transform: none;
	}
}
</style>
