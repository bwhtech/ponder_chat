<script setup lang="ts">
import { Button, Dropdown, Skeleton } from "frappe-ui";
import { NumberCard } from "frappe-ui/charts";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import EmptyState from "../EmptyState.vue";
import { clockTime } from "../dates";
import { count } from "../numbers";
import { toast } from "../toasts";
import { disconnect, frappeSites, loadDashboard, loadDashboards, loadFrappeSites, signInUrl, type Dashboard, type DashboardBlock, type DashboardSummary } from "./api";
import { openSignInWindow, signIn } from "./sign-in";
import { replaceDashboardName, showDashboards } from "./state";

/**
 * A Frappe site's dashboards (server/frappe/): the workspaces the person can open there, one
 * shown at a time, read from the site as the person each time it opens, and again every
 * five minutes while the page is in view. The title picks the dashboard. Nothing from the
 * site is drawn as HTML; its links open the site's desk in a new tab.
 */
const props = defineProps<{ site: string; name: string }>();

const site = computed(() => frappeSites.value?.find((each) => each.id === props.site));
const list = ref<DashboardSummary[]>();
const dashboard = ref<Dashboard>();
const loading = ref(false);
const error = ref("");
const readAt = ref("");
const connecting = ref(false);

const LIVE_MS = 5 * 60_000;

async function loadList() {
	error.value = "";
	try {
		list.value = await loadDashboards(props.site);
	} catch (problem) {
		error.value = problem instanceof Error ? problem.message : "The dashboards could not load.";
		void loadFrappeSites().catch(() => undefined);
		return;
	}
	const first = list.value.find((each) => each.name === props.name) ?? list.value[0];
	if (first && first.name !== props.name) replaceDashboardName(first.name);
	else if (first) void load();
}

async function load() {
	const { name } = props;
	if (!name) return;
	loading.value = true;
	error.value = "";
	try {
		const answer = await loadDashboard(props.site, name);
		// Another dashboard was picked while this one was read: its own read draws it.
		if (name !== props.name) return;
		dashboard.value = answer;
		readAt.value = new Date().toISOString();
	} catch (problem) {
		if (name !== props.name) return;
		error.value = problem instanceof Error ? problem.message : "The dashboard could not load.";
		// The site may have ended the sign-in: the status says so, and the page asks to connect again.
		void loadFrappeSites().catch(() => undefined);
	} finally {
		if (name === props.name) loading.value = false;
	}
}

// Two sources, so a fresh copy of the sites list with the same status does not read the site again.
watch(
	[() => props.site, () => site.value?.status],
	([, status]) => {
		list.value = undefined;
		dashboard.value = undefined;
		if (status === "connected") void loadList();
	},
	{ immediate: true },
);
watch(
	() => props.name,
	(name, before) => {
		if (name === before || !list.value) return;
		if (dashboard.value?.name !== name) dashboard.value = undefined;
		void load();
	},
);

// Live: read again while the page is in view, and when it comes back into view after a while.
const timer = setInterval(() => document.visibilityState === "visible" && dashboard.value && !loading.value && void load(), LIVE_MS);
const onVisible = () => document.visibilityState === "visible" && readAt.value && Date.now() - Date.parse(readAt.value) > LIVE_MS && void load();
document.addEventListener("visibilitychange", onVisible);
onBeforeUnmount(() => {
	clearInterval(timer);
	document.removeEventListener("visibilitychange", onVisible);
});

async function connect() {
	const popup = openSignInWindow();
	connecting.value = true;
	try {
		const answer = await signIn(popup, props.site, await signInUrl(props.site));
		await loadFrappeSites();
		if (answer?.ok) toast.success(`Connected to ${site.value?.name ?? "the site"}`);
		else if (answer?.error) toast.error(answer.error);
	} catch (problem) {
		popup?.close();
		toast.error(problem instanceof Error ? problem.message : "The sign-in could not start.");
	} finally {
		connecting.value = false;
	}
}

async function disconnectSite() {
	try {
		await disconnect(props.site);
		await loadFrappeSites();
	} catch (problem) {
		toast.error(problem instanceof Error ? problem.message : "Could not disconnect.");
	}
}

const picker = computed(() => (list.value ?? []).map((each) => ({ label: each.title, onClick: () => showDashboards(props.site, each.name) })));
const title = computed(() => list.value?.find((each) => each.name === props.name)?.title ?? dashboard.value?.title ?? "");
const menu = computed(() => [
	...(dashboard.value ? [{ label: `Open on ${site.value?.name}`, icon: "lucide-external-link", onClick: () => open(dashboard.value!.href, "_blank", "noopener,noreferrer") }] : []),
	{ label: "Disconnect", icon: "lucide-unplug", onClick: () => void disconnectSite() },
]);

/** The site's 12 columns, folded on narrow screens. */
function span(block: DashboardBlock) {
	const width = "width" in block ? block.width : 12;
	if (width <= 3) return block.kind === "number" ? "col-span-6 lg:col-span-3" : "col-span-12 sm:col-span-6 lg:col-span-3";
	if (width === 4) return "col-span-12 sm:col-span-6 lg:col-span-4";
	if (width <= 6) return "col-span-12 sm:col-span-6";
	if (width <= 8) return "col-span-12 lg:col-span-8";
	return "col-span-12";
}
</script>

<template>
	<header data-slot="chat-header" class="flex min-h-12 shrink-0 border-b border-outline-gray-1">
		<div class="mx-auto flex w-full max-w-5xl min-w-0 items-center gap-2 px-4 sm:px-5">
			<slot name="start" />
			<h1 class="flex min-w-0 flex-1 items-center gap-1.5 text-lg-semibold">
				<span class="shrink-0" :class="list?.length ? 'text-ink-gray-6' : 'text-ink-gray-9'">{{ site?.name ?? "Dashboards" }}</span>
				<template v-if="site?.status === 'connected' && list?.length">
					<span class="text-lg text-ink-gray-4" aria-hidden="true">/</span>
					<Dropdown :options="picker" align="start">
						<template #trigger>
							<button
								type="button"
								class="touch-target flex min-w-0 items-center gap-1 rounded-6 px-1 text-ink-gray-9 hover:bg-surface-gray-2"
								:title="`Pick a dashboard on ${site.name}`"
							>
								<span class="truncate">{{ title }}</span>
								<span class="lucide-chevron-down size-4 shrink-0 text-ink-gray-5" aria-hidden="true" />
							</button>
						</template>
					</Dropdown>
				</template>
				<span v-else-if="site?.status === 'connected' && !list && !error" class="flex h-[1lh] min-w-0 flex-1 items-center">
					<Skeleton class="h-4 w-40 max-w-full rounded-4" />
				</span>
			</h1>
			<template v-if="site?.status === 'connected'">
				<Button
					class="touch-target !text-ink-gray-6"
					variant="ghost"
					:icon="loading ? 'lucide-loader-circle' : 'lucide-refresh-cw'"
					:class="{ '[&_span]:animate-spin motion-reduce:[&_span]:animate-none': loading }"
					:disabled="loading || !list?.length"
					aria-label="Read again from the site"
					title="Refresh"
					@click="load"
				/>
				<Dropdown :options="menu" align="end">
					<template #trigger><Button class="touch-target -mr-1.5 !text-ink-gray-6" variant="ghost" icon="lucide-ellipsis" :aria-label="`Actions for ${site.name}`" /></template>
				</Dropdown>
			</template>
			<slot name="end" />
		</div>
	</header>

	<div class="scroll-fade-y scrollbar-thin min-h-0 flex-1 overflow-y-auto [--scroll-fade-size:40px]" data-slot="dashboard-view">
		<div class="mx-auto w-full max-w-5xl px-4 pb-10 pt-6 sm:px-5">
			<div v-if="!frappeSites" class="grid grid-cols-12 gap-4" aria-busy="true">
				<Skeleton v-for="index in 4" :key="index" class="col-span-6 h-24 rounded-4 lg:col-span-3" />
			</div>
			<EmptyState v-else-if="!site" icon="lucide-layout-dashboard" title="This site is not set up" body="Ask your admin to add it to Ponder." />
			<EmptyState
				v-else-if="site.status !== 'connected'"
				icon="lucide-plug"
				:title="site.status === 'needs_sign_in' ? `Your sign-in to ${site.name} ended` : `Connect to ${site.name}`"
				:body="`Sign in with your ${site.name} account to see its dashboards here. Ponder reads them as you, and changes nothing on ${site.name}.`"
			>
				<Button variant="solid" :loading="connecting" :label="site.status === 'needs_sign_in' ? 'Connect again' : 'Connect'" @click="connect" />
			</EmptyState>
			<EmptyState v-else-if="error && !dashboard" icon="lucide-circle-alert" title="The dashboard could not load" :body="error" alert>
				<Button label="Try again" @click="list ? load() : loadList()" />
			</EmptyState>
			<EmptyState
				v-else-if="list && !list.length"
				icon="lucide-layout-dashboard"
				:title="`No dashboards on ${site.name}`"
				:body="`Your ${site.name} account has no workspaces to show.`"
			/>
			<div v-else-if="!dashboard" class="grid grid-cols-12 gap-4" aria-busy="true">
				<Skeleton class="col-span-12 h-5 w-40 rounded-4" />
				<Skeleton v-for="index in 4" :key="index" class="col-span-6 h-24 rounded-4 lg:col-span-3" />
			</div>
			<template v-else>
				<p class="mb-4 text-sm text-ink-gray-6" data-slot="dashboard-read-at">
					Live from {{ site.name }} · read at {{ clockTime(readAt) }}<span v-if="error" class="text-ink-red-6"> · {{ error }}</span>
				</p>
				<div class="grid grid-cols-12 gap-4">
					<template v-for="(block, index) in dashboard.blocks" :key="index">
						<h2 v-if="block.kind === 'heading'" class="col-span-12 text-base-semibold text-ink-gray-9" :class="{ 'pt-4': index > 0 }">{{ block.text }}</h2>
						<a
							v-else-if="block.kind === 'number'"
							:href="block.href"
							target="_blank"
							rel="noopener noreferrer"
							:class="span(block)"
							class="block rounded-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-outline-gray-3"
							:title="block.value === null ? `Open on ${site.name}` : undefined"
							data-slot="dashboard"
						>
							<NumberCard :title="block.label" :value="block.value" :format="count" />
						</a>
						<a
							v-else-if="block.kind === 'shortcut' || block.kind === 'elsewhere'"
							:href="block.href"
							target="_blank"
							rel="noopener noreferrer"
							:class="span(block)"
							class="flex min-h-14 items-center justify-between gap-3 rounded-4 border border-outline-gray-1 bg-surface-elevation-2 px-4 py-3 transition-colors duration-150 ease-out-strong hover:bg-surface-gray-2 motion-reduce:transition-none"
							data-slot="dashboard"
						>
							<span class="min-w-0">
								<span class="block truncate text-base-medium text-ink-gray-8">{{ block.label }}</span>
								<span v-if="block.kind === 'elsewhere'" class="block text-sm text-ink-gray-6">Shown on {{ site.name }}</span>
							</span>
							<span class="lucide-arrow-up-right size-4 shrink-0 text-ink-gray-4" aria-hidden="true" />
						</a>
						<section
							v-else-if="block.kind === 'links'"
							:class="span(block)"
							class="rounded-4 border border-outline-gray-1 bg-surface-elevation-2 p-4"
							data-slot="dashboard"
							:aria-label="block.title"
						>
							<h3 class="text-base-semibold text-ink-gray-9">{{ block.title }}</h3>
							<ul class="mt-3 space-y-2">
								<li v-for="link in block.links" :key="link.href">
									<a
										:href="link.href"
										target="_blank"
										rel="noopener noreferrer"
										class="touch-target inline-flex items-center gap-1.5 text-p-sm text-ink-gray-8 hover:text-ink-gray-9 hover:underline"
									>
										{{ link.label }}<span class="lucide-arrow-up-right size-3.5 shrink-0 text-ink-gray-4" aria-hidden="true" />
									</a>
								</li>
							</ul>
						</section>
					</template>
				</div>
			</template>
		</div>
	</div>
</template>
