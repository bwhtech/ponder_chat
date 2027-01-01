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

const IDENTITY_COPY = [
	null,
	{ title: "See your email address", detail: "your email address" },
	{ title: "See your name", detail: "your display name" },
	{ title: "See your name and email", detail: "your display name and email address" },
] as const;

const identityPermission = computed(() => {
	const scopes = new Set(info.value?.requestedScopes ?? []);
	const hasOpenId = scopes.has("openid");
	const copy = IDENTITY_COPY[(scopes.has("profile") ? 2 : 0) + (scopes.has("email") ? 1 : 0)];
	if (copy) {
		return {
			title: copy.title,
			description: hasOpenId ? `Confirm your identity and share ${copy.detail}.` : `Share ${copy.detail}.`,
		};
	}
	if (!hasOpenId) return null;
	return {
		title: "Verify your identity",
		description: `Confirm your signed-in ${effectiveAppName.value} account.`,
	};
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

function isLoopbackHost(host: string): boolean {
	const bare =
		host
			.replace(/^\[|\]$/g, "")
			.split(":")[0]
			?.toLowerCase() ?? "";
	return bare === "localhost" || bare === "127.0.0.1" || bare === "::1";
}

const redirectHost = computed(() => hostOf(info.value?.client.redirectUri));
const redirectIsLoopback = computed(() => isLoopbackHost(redirectHost.value));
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
	if (loading.value) return "Allow";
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

const errorTitle = computed(() => (loadErrorKind.value === "transient" ? "Could not load connection request" : "This connection link no longer works"));
const errorBody = computed(() => (loadErrorKind.value === "transient" ? loadError.value : "Start a new connection from the app you are connecting."));

async function load() {
	loading.value = true;
	loadError.value = "";
	if (oauthQuery.value.length === 0) {
		loadErrorKind.value = "expired";
		loadError.value = "Missing connection details.";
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
		class="flex min-h-dvh flex-col items-center bg-surface-base px-4 pt-[max(1.5rem,env(safe-area-inset-top))] text-ink-gray-8 sm:pt-[clamp(2.5rem,8vh,4.5rem)] sm:pb-8"
		:class="{ 'pb-[max(1.5rem,env(safe-area-inset-bottom))]': (!loading && loadError) || (!loading && info && !info.canApprove) || submitted }"
		data-slot="oauth-consent"
	>
		<div class="flex w-full max-w-[420px] flex-1 flex-col gap-6 sm:flex-initial">
			<!-- Error state: top-anchored heading + consistent bordered EmptyState card -->
			<template v-if="!loading && loadError">
				<header class="flex flex-col items-center gap-2 text-center">
					<BrandLogo class="mb-1 size-11" />
					<h1 class="text-balance text-4xl-semibold text-ink-gray-9">Connection unavailable</h1>
				</header>
				<EmptyState
					:icon="loadErrorKind === 'transient' ? 'lucide-wifi-off' : 'lucide-link-2-off'"
					:title="errorTitle"
					:body="errorBody"
					alert
					class="consent-fade rounded-7 border border-outline-gray-2 !px-5 !py-8"
				>
					<div class="flex flex-wrap items-center justify-center gap-2">
						<Button
							v-if="loadErrorKind === 'transient'"
							variant="solid"
							theme="gray"
							size="md"
							class="consent-press [@media(pointer:coarse)]:min-h-11"
							label="Try again"
							@click="load"
						/>
						<Button variant="outline" size="md" class="consent-press [@media(pointer:coarse)]:min-h-11" :label="`Back to ${effectiveAppName}`" @click="goHome" />
					</div>
				</EmptyState>
			</template>

			<!-- Submitted handoff confirmation (visible if custom-scheme / loopback redirect leaves tab open) -->
			<template v-else-if="submitted && info">
				<header class="flex flex-col items-center gap-2 text-center">
					<BrandLogo class="mb-1 size-11" />
					<h1 class="line-clamp-2 break-words text-balance text-4xl-semibold text-ink-gray-9">Connect {{ info.client.name }}</h1>
				</header>
				<EmptyState
					icon="lucide-check"
					:title="`Connected to ${info.client.name}`"
					:body="`Returning you to ${info.client.name}. You can close this tab if it doesn't switch automatically.`"
					class="consent-fade rounded-7 border border-outline-gray-2 !px-5 !py-8"
				/>
			</template>

			<!-- Loading, Ready, and Blocked all share the exact same top-anchored header (zero header shift) -->
			<template v-else>
				<header class="flex flex-col items-center gap-2 text-center" data-slot="consent-header">
					<BrandLogo class="mb-1 size-11" />
					<h1 class="line-clamp-2 break-words text-balance text-4xl-semibold text-ink-gray-9">
						<template v-if="info">Connect {{ info.client.name }}</template>
						<span v-else class="inline-flex items-center gap-2">
							<span>Connect</span>
							<span class="fui-skeleton inline-block h-6 w-28 animate-pulse rounded bg-surface-gray-3 motion-reduce:animate-none" />
						</span>
					</h1>
					<p class="text-balance text-p-base text-ink-gray-6">to your {{ effectiveAppName }} account</p>
					<p v-if="info" class="mt-0.5 flex flex-wrap items-center justify-center gap-x-1.5 gap-y-1 text-p-sm text-ink-gray-6">
						<span class="break-all">{{ info.principal.email }}</span>
						<span aria-hidden="true">·</span>
						<Badge :label="roleLabel" variant="subtle" theme="gray" />
					</p>
					<div v-else class="mt-0.5 flex min-h-5 items-center justify-center text-p-sm">
						<span class="fui-skeleton block h-3.5 w-44 animate-pulse rounded bg-surface-gray-3 motion-reduce:animate-none" />
					</div>
				</header>

				<!-- Blocked state: non-org-admin sees immediate explanation + single safe exit -->
				<template v-if="!loading && info && !info.canApprove">
					<EmptyState
						icon="lucide-shield-off"
						title="Organisation admin required"
						:body="`Only ${effectiveAppName} organisation admins can connect ${info.client.name}. Ask an organisation admin to connect it for you.`"
						alert
						class="consent-fade rounded-7 border border-outline-gray-2 !px-5 !py-8"
					>
						<Button
							variant="solid"
							theme="gray"
							size="md"
							data-slot="consent-deny"
							class="consent-press [@media(pointer:coarse)]:min-h-11"
							:label="submitting === 'deny' ? 'Returning…' : `Return to ${info.client.name}`"
							:loading="submitting === 'deny'"
							:disabled="submitting !== null && submitting !== 'deny'"
							@click="decide(false)"
						/>
					</EmptyState>
					<Alert v-if="actionError" theme="red" title="Could not cancel connection" :description="actionError" />
				</template>

				<!-- Loading skeleton & Ready consent share exact card wrappers, row rail, and footer geometry -->
				<template v-else>
					<div
						v-if="loading"
						role="status"
						aria-busy="true"
						aria-label="Checking connection request"
						data-slot="consent-card"
						class="rounded-7 border border-outline-gray-2 bg-surface-base divide-y divide-outline-gray-2"
					>
						<div class="px-4 py-3.5">
							<div class="flex h-[1lh] items-center gap-1.5 px-3 text-xs font-medium text-ink-gray-6">
								<span class="fui-skeleton inline-block h-3 w-20 animate-pulse rounded bg-surface-gray-3 motion-reduce:animate-none" />
								<span>will be able to</span>
							</div>

							<ul class="mt-3 space-y-3.5">
								<!-- Skeleton mirrors write inset box (uses gray-4 bars for legibility on surface-gray-1) -->
								<li>
									<div class="rounded-5 border border-outline-gray-2 bg-surface-gray-1 px-[11px] py-2.5">
										<div class="flex min-h-6 items-center justify-between gap-3">
											<span class="flex items-center gap-2.5">
												<span class="fui-skeleton block size-4 shrink-0 animate-pulse rounded bg-surface-gray-4 motion-reduce:animate-none" />
												<span class="fui-skeleton block h-3.5 w-32 animate-pulse rounded bg-surface-gray-4 motion-reduce:animate-none" />
											</span>
											<span class="fui-skeleton block h-4 w-7 shrink-0 animate-pulse rounded-full bg-surface-gray-4 motion-reduce:animate-none" />
										</div>
										<div class="mt-1 pl-[26px]">
											<div class="flex h-[1lh] items-center text-p-sm">
												<span class="fui-skeleton block h-3 w-full animate-pulse rounded bg-surface-gray-4 motion-reduce:animate-none" />
											</div>
											<div class="flex h-[1lh] items-center text-p-sm">
												<span class="fui-skeleton block h-3 w-11/12 animate-pulse rounded bg-surface-gray-4 motion-reduce:animate-none" />
											</div>
											<div class="flex h-[1lh] items-center text-p-sm">
												<span class="fui-skeleton block h-3 w-2/3 animate-pulse rounded bg-surface-gray-4 motion-reduce:animate-none" />
											</div>
										</div>
									</div>
								</li>
								<!-- Skeleton mirrors read row -->
								<li class="flex items-start gap-2.5 px-3">
									<span class="fui-skeleton mt-0.5 block size-4 shrink-0 animate-pulse rounded bg-surface-gray-3 motion-reduce:animate-none" />
									<div class="min-w-0 flex-1">
										<div class="flex h-[1lh] items-center text-sm-medium">
											<span class="fui-skeleton block h-3.5 w-36 animate-pulse rounded bg-surface-gray-3 motion-reduce:animate-none" />
										</div>
										<div class="mt-0.5">
											<div class="flex h-[1lh] items-center text-p-sm">
												<span class="fui-skeleton block h-3 w-full animate-pulse rounded bg-surface-gray-3 motion-reduce:animate-none" />
											</div>
											<div class="flex h-[1lh] items-center text-p-sm">
												<span class="fui-skeleton block h-3 w-3/4 animate-pulse rounded bg-surface-gray-3 motion-reduce:animate-none" />
											</div>
										</div>
									</div>
								</li>
								<!-- Skeleton mirrors identity row -->
								<li class="flex items-start gap-2.5 px-3">
									<span class="fui-skeleton mt-0.5 block size-4 shrink-0 animate-pulse rounded bg-surface-gray-3 motion-reduce:animate-none" />
									<div class="min-w-0 flex-1">
										<div class="flex h-[1lh] items-center text-sm-medium">
											<span class="fui-skeleton block h-3.5 w-36 animate-pulse rounded bg-surface-gray-3 motion-reduce:animate-none" />
										</div>
										<div class="mt-0.5">
											<div class="flex h-[1lh] items-center text-p-sm">
												<span class="fui-skeleton block h-3 w-11/12 animate-pulse rounded bg-surface-gray-3 motion-reduce:animate-none" />
											</div>
											<div class="flex h-[1lh] items-center text-p-sm">
												<span class="fui-skeleton block h-3 w-2/5 animate-pulse rounded bg-surface-gray-3 motion-reduce:animate-none" />
											</div>
										</div>
									</div>
								</li>
								<!-- Skeleton mirrors stay connected row -->
								<li class="flex items-start gap-2.5 px-3">
									<span class="fui-skeleton mt-0.5 block size-4 shrink-0 animate-pulse rounded bg-surface-gray-3 motion-reduce:animate-none" />
									<div class="min-w-0 flex-1">
										<div class="flex h-[1lh] items-center text-sm-medium">
											<span class="fui-skeleton block h-3.5 w-28 animate-pulse rounded bg-surface-gray-3 motion-reduce:animate-none" />
										</div>
										<div class="mt-0.5">
											<div class="flex h-[1lh] items-center text-p-sm">
												<span class="fui-skeleton block h-3 w-3/4 animate-pulse rounded bg-surface-gray-3 motion-reduce:animate-none" />
											</div>
										</div>
									</div>
								</li>
							</ul>
						</div>

						<!-- Fixed privacy sentence stays real text during load; only destination lines are placeholders -->
						<div class="rounded-b-7 bg-surface-gray-1 px-7 py-3.5">
							<div class="flex items-start gap-2.5 text-p-sm text-ink-gray-6">
								<span class="lucide-lock mt-0.5 size-4 shrink-0 text-ink-gray-5" aria-hidden="true" />
								<div class="min-w-0 flex-1 space-y-1">
									<p class="text-pretty">Chat messages, private workspaces, and secret credentials are never shared.</p>
									<div class="space-y-0.5 text-xs">
										<div class="flex h-[1lh] items-center">
											<span class="fui-skeleton block h-3 w-52 animate-pulse rounded bg-surface-gray-4 motion-reduce:animate-none" />
										</div>
										<div class="flex h-[1lh] items-center">
											<span class="fui-skeleton block h-3 w-28 animate-pulse rounded bg-surface-gray-4 motion-reduce:animate-none" />
										</div>
									</div>
								</div>
							</div>
						</div>
					</div>

					<!-- Ready permissions card: every icon aligns at 28px and every text column aligns at 54px -->
					<section
						v-else-if="info"
						data-slot="consent-card"
						class="consent-fade rounded-7 border border-outline-gray-2 bg-surface-base divide-y divide-outline-gray-2"
						aria-labelledby="consent-permissions-heading"
					>
						<div class="px-4 py-3.5">
							<h2 id="consent-permissions-heading" class="px-3 text-xs font-medium text-ink-gray-6">{{ info.client.name }} will be able to</h2>

							<ul class="mt-3 space-y-3.5">
								<!-- High-stakes optional Write permission: stable height across ON/OFF toggle (0px reflow) -->
								<li v-if="requestsWrite">
									<div
										class="rounded-5 border px-[11px] py-2.5 transition-[background-color,border-color] duration-150 ease-out-strong"
										:class="allowWrite ? 'consent-write-on' : 'border-outline-gray-2 bg-surface-gray-1'"
									>
										<label class="flex min-h-6 cursor-pointer items-center justify-between gap-3 select-none">
											<span class="flex min-w-0 items-center gap-2.5">
												<span
													data-rail-icon="write"
													class="lucide-pencil size-4 shrink-0 transition-colors duration-150 ease-out-strong"
													:class="allowWrite ? 'text-ink-amber-6' : 'text-ink-gray-4'"
													aria-hidden="true"
												/>
												<span
													data-rail-text="write"
													class="text-sm-medium transition-colors duration-150 ease-out-strong"
													:class="allowWrite ? 'text-ink-gray-9' : 'text-ink-gray-6'"
												>
													{{ isOrgAdmin ? "Make admin changes" : "Make changes" }}
												</span>
											</span>
											<Switch v-model="allowWrite" :disabled="submitting !== null" class="touch-target shrink-0" aria-describedby="consent-write-desc" />
										</label>
										<p
											id="consent-write-desc"
											class="mt-1 pl-[26px] text-balance text-p-sm transition-colors duration-150 ease-out-strong"
											:class="allowWrite ? 'text-ink-gray-7' : 'text-ink-gray-6'"
										>
											{{ writeSummary }}
										</p>
									</div>
								</li>

								<!-- Read permission -->
								<li v-if="requestsRead" class="flex items-start gap-2.5 px-3">
									<span data-rail-icon="read" class="lucide-eye mt-0.5 size-4 shrink-0 text-ink-gray-6" aria-hidden="true" />
									<div class="min-w-0 flex-1">
										<p data-rail-text="read" class="text-sm-medium text-ink-gray-9">{{ isOrgAdmin ? "Read organisation data" : "Read access" }}</p>
										<p class="mt-0.5 text-pretty text-p-sm text-ink-gray-6">{{ readSummary }}</p>
									</div>
								</li>

								<!-- Grouped OIDC identity permission -->
								<li v-if="identityPermission" class="flex items-start gap-2.5 px-3">
									<span data-rail-icon="identity" class="lucide-user mt-0.5 size-4 shrink-0 text-ink-gray-6" aria-hidden="true" />
									<div class="min-w-0 flex-1">
										<p data-rail-text="identity" class="text-sm-medium text-ink-gray-9">{{ identityPermission.title }}</p>
										<p class="mt-0.5 text-pretty text-p-sm text-ink-gray-6">{{ identityPermission.description }}</p>
									</div>
								</li>

								<!-- Background refresh access -->
								<li v-if="requestsOffline" class="flex items-start gap-2.5 px-3">
									<span data-rail-icon="offline" class="lucide-refresh-cw mt-0.5 size-4 shrink-0 text-ink-gray-6" aria-hidden="true" />
									<div class="min-w-0 flex-1">
										<p data-rail-text="offline" class="text-sm-medium text-ink-gray-9">Stay connected</p>
										<p class="mt-0.5 text-pretty text-p-sm text-ink-gray-6">Until you disconnect it in <span class="whitespace-nowrap">Settings → Account</span>.</p>
									</div>
								</li>

								<!-- Any non-standard scopes -->
								<li v-for="extra in otherScopes" :key="extra.scope" class="flex items-start gap-2.5 px-3">
									<span class="lucide-key mt-0.5 size-4 shrink-0 text-ink-gray-6" aria-hidden="true" />
									<div class="min-w-0 flex-1">
										<p class="text-sm-medium text-ink-gray-9">Other permission ({{ extra.title }})</p>
										<p class="mt-0.5 text-pretty text-p-sm text-ink-gray-6">{{ extra.description }}</p>
									</div>
								</li>

								<li v-if="!hasMcpScopes && !identityPermission && !requestsOffline && otherScopes.length === 0" class="flex items-start gap-2.5 px-3">
									<span class="lucide-user mt-0.5 size-4 shrink-0 text-ink-gray-6" aria-hidden="true" />
									<p class="text-pretty text-p-sm text-ink-gray-6">Verify your signed-in {{ effectiveAppName }} account.</p>
								</li>
							</ul>
						</div>

						<!-- Privacy boundary + explicit callback destination aligned on the exact same 28px/54px rail -->
						<div class="rounded-b-7 bg-surface-gray-1 px-7 py-3.5">
							<div class="flex items-start gap-2.5 text-p-sm text-ink-gray-6">
								<span data-rail-icon="lock" class="lucide-lock mt-0.5 size-4 shrink-0 text-ink-gray-5" aria-hidden="true" />
								<div class="min-w-0 flex-1 space-y-1">
									<p data-rail-text="lock" class="text-pretty">Chat messages, private workspaces, and secret credentials are never shared.</p>
									<div v-if="redirectHost || clientHost" class="space-y-0.5 text-xs text-ink-gray-6">
										<p v-if="redirectHost" class="break-words">
											<template v-if="redirectIsLoopback">
												Returns to this device (<span class="font-medium text-ink-gray-8">{{ redirectHost }}</span
												>)
											</template>
											<template v-else>
												Returns to <span class="font-medium text-ink-gray-8">{{ redirectHost }}</span>
											</template>
										</p>
										<p v-if="clientHost" class="break-words">
											App site · <span class="font-medium text-ink-gray-8">{{ clientHost }}</span>
										</p>
									</div>
								</div>
							</div>
						</div>
					</section>

					<Alert v-if="actionError" theme="red" title="Could not complete connection" :description="actionError" />

					<!-- Full-width card-aligned actions (sticky fade dock on mobile owning the bottom safe-area inset) -->
					<div
						data-slot="consent-actions"
						class="sticky bottom-0 z-10 -mx-4 mt-auto grid grid-cols-2 gap-2.5 bg-surface-base px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-4 before:bg-gradient-to-t before:from-surface-base before:to-transparent sm:static sm:mx-0 sm:mt-0 sm:bg-transparent sm:p-0 sm:before:hidden"
					>
						<Button
							variant="outline"
							size="md"
							data-slot="consent-deny"
							class="consent-press w-full select-none [@media(pointer:coarse)]:min-h-11"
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
							class="consent-press w-full select-none [@media(pointer:coarse)]:min-h-11"
							:label="primaryLabel"
							:loading="submitting === 'allow'"
							:disabled="loading || !info || (submitting !== null && submitting !== 'allow')"
							@click="decide(true)"
						/>
					</div>
				</template>
			</template>
		</div>
	</main>
</template>

<style>
[data-slot="oauth-consent"] .consent-write-on {
	border-color: var(--outline-amber-2);
	background-color: color-mix(in srgb, var(--surface-amber-1) 60%, var(--surface-base));
}

[data-theme="dark"] [data-slot="oauth-consent"] .consent-write-on {
	background-color: color-mix(in srgb, var(--surface-amber-1) 38%, var(--surface-base));
}

@keyframes consent-fade {
	from {
		opacity: 0;
	}
	to {
		opacity: 1;
	}
}

[data-slot="oauth-consent"] .consent-fade {
	animation: consent-fade 150ms var(--ease-out-strong) both;
}

[data-slot="oauth-consent"] .consent-press {
	transition:
		transform 120ms var(--ease-out-strong),
		background-color 150ms ease,
		border-color 150ms ease,
		color 150ms ease;
}

[data-slot="oauth-consent"] .consent-press:active:not(:disabled) {
	transform: scale(0.97);
}

@media (prefers-reduced-motion: reduce) {
	[data-slot="oauth-consent"] .consent-fade {
		animation: none;
	}
	[data-slot="oauth-consent"] .consent-press,
	[data-slot="oauth-consent"] .consent-press:active:not(:disabled) {
		transition: none;
		transform: none;
	}
}
</style>
