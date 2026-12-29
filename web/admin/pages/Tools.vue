<script setup lang="ts">
import { Badge, Button, PageHeader, PageHeaderMobile, Skeleton, Switch, toast } from "frappe-ui";
import { ref, shallowRef, watch } from "vue";
import { useRouter } from "vue-router";
import { brandName } from "../../brand";
import EmptyState from "../../EmptyState.vue";
import { admin, unwrap, type AdminTool } from "../api";
import AccountMenu from "../components/AccountMenu.vue";
import ToolFields from "../components/ToolFields.vue";
import { SWITCH_TOUCH } from "../lib/touch";
import { isMobile } from "../lib/viewport";
import { settingsOpen, settingsTab } from "../store";

/**
 * Tools (server/tools/ToolRegistry.ts): every built-in capability a reply can use, in the
 * server's order. The switch saves at once, for everyone. Some of the switches are in
 * Settings too: Send email under Email, and Schedules under General.
 */
const router = useRouter();
const tools = shallowRef<readonly AdminTool[]>([]);
const status = ref<{ kind: "loading" } | { kind: "loaded" } | { kind: "error"; message: string }>({ kind: "loading" });
/** What is being saved, by the tool's name. */
const saving = ref(new Map<string, Change>());

const CATEGORIES: Record<AdminTool["category"], string> = {
	web: "Web",
	documents: "Documents",
	automation: "Automation",
	communication: "Communication",
	compute: "Compute",
	workspace: "Workspaces",
	interaction: "Interaction",
};

let asked = 0;
async function load() {
	const mine = ++asked;
	try {
		const data = await unwrap(admin.tools.$get());
		if (mine !== asked) return;
		tools.value = data.tools;
		status.value = { kind: "loaded" };
	} catch (e) {
		if (mine !== asked) return;
		if (status.value.kind === "loaded") toast.error((e as Error).message);
		else status.value = { kind: "error", message: (e as Error).message };
	}
}
function retry() {
	status.value = { kind: "loading" };
	void load();
}
void load();

// The settings dialog opens over this page, and can change a switch here or set up what a tool needs.
watch(settingsOpen, (open) => !open && void load());

type Change = { enabled: boolean } | { config: Record<string, unknown> };

async function save(tool: AdminTool, change: Change, done: string) {
	if (saving.value.has(tool.name)) return;
	saving.value.set(tool.name, change);
	// A list asked for before this change must not put the old values back.
	asked++;
	try {
		const next = await unwrap(admin.tools[":name"].$put({ param: { name: tool.name }, json: change }));
		tools.value = tools.value.map((each) => (each.name === next.name ? next : each));
		toast.success(done);
	} catch (e) {
		toast.error((e as Error).message);
	} finally {
		saving.value.delete(tool.name);
		void load();
	}
}

const setEnabled = (tool: AdminTool, enabled: boolean) => save(tool, { enabled }, enabled ? `${tool.label} is on for everyone` : `${tool.label} is off`);

/** The new value while it saves, and the saved one again if that fails. */
function isOn(tool: AdminTool) {
	const change = saving.value.get(tool.name);
	return change && "enabled" in change ? change.enabled : tool.enabled;
}

/** The settings dialog on that tab. Phones have the Settings page instead (router.ts). */
function openSettings(tab: string) {
	if (isMobile.value) return void router.push({ path: "/settings", hash: `#${tab}` });
	settingsTab.value = tab;
	settingsOpen.value = true;
}
</script>

<template>
	<PageHeaderMobile v-if="isMobile" title="Tools">
		<template #prefix><AccountMenu compact /></template>
	</PageHeaderMobile>
	<PageHeader v-else>
		<div class="mx-auto flex w-full max-w-[61.5rem] items-center gap-2">
			<h1 class="text-lg-semibold text-ink-gray-9">Tools</h1>
		</div>
	</PageHeader>

	<div class="mx-auto w-full max-w-5xl px-3 pb-16 pt-4 sm:px-5 md:pt-6">
		<p class="max-w-[640px] pb-4 text-p-sm text-ink-gray-6">
			Tools are what {{ brandName }} can do in a reply, such as search the web or write a document. A tool that is on works for everyone. A tool that is off is left out of every
			reply.
		</p>

		<EmptyState v-if="status.kind === 'error'" icon="lucide-circle-alert" title="The tools could not load" :body="status.message" alert>
			<Button label="Try again" @click="retry" />
		</EmptyState>

		<div v-else-if="status.kind === 'loading'" class="divide-y divide-outline-gray-1 rounded-6 border border-outline-gray-2 px-4" aria-busy="true" aria-label="Loading tools">
			<div v-for="n in 6" :key="n" class="flex items-start gap-4 py-3.5">
				<div class="min-w-0 flex-1">
					<div class="flex h-5 items-center"><Skeleton class="h-3.5 w-32 rounded-4" /></div>
					<div class="mt-1 text-p-sm">
						<div class="flex h-[1lh] items-center"><Skeleton class="h-3 w-full max-w-md rounded-4" /></div>
					</div>
				</div>
				<Skeleton class="h-5 w-8 shrink-0 rounded-full" />
			</div>
		</div>

		<EmptyState v-else-if="!tools.length" icon="lucide-wrench" title="No tools" body="This server has no built-in tools." />

		<ul v-else class="divide-y divide-outline-gray-1 rounded-6 border border-outline-gray-2 px-4">
			<li v-for="tool in tools" :key="tool.name" :data-tool="tool.name" class="py-3.5">
				<div class="flex items-start gap-4">
					<div class="min-w-0 flex-1">
						<div class="flex min-h-5 flex-wrap items-center gap-x-2 gap-y-1">
							<h2 class="text-base-medium text-ink-gray-8">{{ tool.label }}</h2>
							<Badge theme="gray" variant="subtle" size="sm" :label="CATEGORIES[tool.category]" />
							<Badge v-if="!tool.configValid" theme="red" variant="subtle" size="sm" label="Invalid settings" />
							<Badge v-else-if="!tool.prerequisite.met" theme="amber" variant="subtle" size="sm" label="Needs setup" />
						</div>
						<p class="mt-1 text-p-sm text-ink-gray-6">{{ tool.summary }}</p>
						<div v-if="!tool.configValid" class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2" data-slot="tool-invalid">
							<p class="text-p-sm text-ink-red-6">Its saved settings are not valid, so replies don't have this tool.</p>
							<Button
								size="sm"
								class="touch-target"
								label="Reset settings"
								:disabled="saving.has(tool.name)"
								@click="save(tool, { config: {} }, `${tool.label} has its default settings`)"
							/>
						</div>
						<div v-else-if="!tool.prerequisite.met" class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2" data-slot="tool-prerequisite">
							<p class="text-p-sm text-ink-gray-6">{{ tool.prerequisite.reason }}</p>
							<Button v-if="tool.settingsLink" size="sm" class="touch-target" :label="tool.settingsLink.label" @click="openSettings(tool.settingsLink.tab)" />
						</div>
					</div>
					<Switch
						:model-value="isOn(tool)"
						:disabled="saving.has(tool.name)"
						:aria-label="`${tool.label} on for everyone`"
						:class="SWITCH_TOUCH"
						@update:model-value="(on: boolean) => setEnabled(tool, on)"
					/>
				</div>
				<ToolFields v-if="tool.fields.length" :tool="tool" :saving="saving.has(tool.name)" @save="(config) => save(tool, { config }, `${tool.label} settings saved`)" />
			</li>
		</ul>
	</div>
</template>
