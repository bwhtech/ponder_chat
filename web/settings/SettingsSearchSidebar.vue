<script setup lang="ts">
import { Badge, ScrollArea, SettingsNavGroup, SettingsNavItem, SettingsSidebar } from "frappe-ui";
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { ADMIN_ORG_TABS, ADMIN_SYSTEM_TABS, matchSettingsTab, SETTINGS_TABS, type SettingsTab, type SettingsTabMeta } from "./state";

/**
 * Searchable sidebar for the unified SettingsDialog.
 * Pins a compact search bar above the nav groups so users can filter by section title or
 * inner-setting keyword (e.g. "smtp", "openrouter", "logo", "microsoft", "credits").
 * Regular members see Personal; org admins unlock Organization and System groups.
 */
const props = withDefaults(
	defineProps<{
		open: boolean;
		adminScope: "org" | "team" | null;
		mcpEnabled?: boolean;
		connectorAttention?: number;
		scheduleAttention?: number;
		pendingRequests?: number;
		invitedCount?: number;
	}>(),
	{
		mcpEnabled: false,
		connectorAttention: 0,
		scheduleAttention: 0,
		pendingRequests: 0,
		invitedCount: 0,
	},
);

const emit = defineEmits<{
	select: [tab: SettingsTab];
}>();

const query = ref("");
const inputRef = ref<HTMLInputElement>();
const highlightIndex = ref(0);
const collapsed = reactive<Record<string, boolean>>({
	personal: false,
	organization: false,
	system: false,
});

interface FilteredGroup {
	key: string;
	label: string;
	items: { tab: SettingsTabMeta; hint: string }[];
}

const groups = computed<FilteredGroup[]>(() => {
	const personalTabs = props.mcpEnabled ? SETTINGS_TABS : SETTINGS_TABS.filter((tab) => tab.value !== "mcp-server");
	const raw: { key: string; label: string; items: SettingsTabMeta[] }[] = [{ key: "personal", label: "Personal", items: personalTabs }];
	if (props.adminScope === "org") {
		raw.push({ key: "organization", label: "Organization", items: ADMIN_ORG_TABS }, { key: "system", label: "System", items: ADMIN_SYSTEM_TABS });
	}
	return raw
		.map((group) => ({
			key: group.key,
			label: group.label,
			items: group.items
				.map((tab) => {
					const matched = matchSettingsTab(tab, query.value);
					return matched.matched ? { tab, hint: matched.hint } : null;
				})
				.filter((entry): entry is { tab: SettingsTabMeta; hint: string } => Boolean(entry)),
		}))
		.filter((group) => group.items.length > 0);
});

const flatResults = computed(() => groups.value.flatMap((group) => group.items));
const searching = computed(() => query.value.trim().length > 0);

watch(query, () => {
	highlightIndex.value = 0;
});

watch(
	() => props.open,
	(isOpen) => {
		if (!isOpen) query.value = "";
	},
);

function clearSearch() {
	query.value = "";
	inputRef.value?.focus();
}

function onSearchKeydown(event: KeyboardEvent) {
	if (event.key === "Escape") {
		if (query.value) {
			event.preventDefault();
			event.stopPropagation();
			query.value = "";
		}
		return;
	}
	if (!flatResults.value.length) return;
	if (event.key === "ArrowDown") {
		event.preventDefault();
		highlightIndex.value = (highlightIndex.value + 1) % flatResults.value.length;
		const next = flatResults.value.at(highlightIndex.value);
		if (next !== undefined) emit("select", next.tab.value);
	} else if (event.key === "ArrowUp") {
		event.preventDefault();
		highlightIndex.value = (highlightIndex.value - 1 + flatResults.value.length) % flatResults.value.length;
		const prev = flatResults.value.at(highlightIndex.value);
		if (prev !== undefined) emit("select", prev.tab.value);
	} else if (event.key === "Enter") {
		event.preventDefault();
		const target = flatResults.value[highlightIndex.value] ?? flatResults.value[0];
		if (target) emit("select", target.tab.value);
	}
}

function onGlobalKeydown(event: KeyboardEvent) {
	if (!props.open || event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
	const el = event.target as HTMLElement | null;
	if (el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable)) return;
	event.preventDefault();
	inputRef.value?.focus();
}

onMounted(() => addEventListener("keydown", onGlobalKeydown));
onBeforeUnmount(() => removeEventListener("keydown", onGlobalKeydown));
</script>

<template>
	<div
		data-slot="settings-sidebar-column"
		class="flex max-h-[42vh] w-full shrink-0 flex-col border-b border-outline-gray-1 bg-surface-sidebar sm:max-h-none sm:w-[232px] sm:border-b-0 sm:border-e"
	>
		<!-- Compact search bar pinned above the settings sidebar -->
		<div class="shrink-0 px-2 pb-1.5 pt-2.5">
			<div
				class="flex h-8 items-center gap-1.5 rounded-4 border border-outline-gray-2 bg-surface-base px-2 transition-colors focus-within:border-outline-gray-4 focus-within:ring-2 focus-within:ring-outline-gray-2"
			>
				<span class="lucide-search size-3.5 shrink-0 text-ink-gray-5" aria-hidden="true" />
				<input
					ref="inputRef"
					v-model="query"
					type="text"
					placeholder="Search settings…"
					aria-label="Search settings"
					data-slot="settings-search"
					class="settings-search-input min-w-0 flex-1 text-sm text-ink-gray-9 placeholder:text-ink-gray-5"
					@keydown="onSearchKeydown"
				/>
				<button
					v-if="query"
					type="button"
					class="flex size-5 shrink-0 items-center justify-center rounded-4 text-ink-gray-5 hover:bg-surface-gray-2 hover:text-ink-gray-8"
					aria-label="Clear search"
					data-slot="settings-search-clear"
					@click="clearSearch"
				>
					<span class="lucide-x size-3" aria-hidden="true" />
				</button>
				<kbd
					v-else
					class="hidden shrink-0 rounded-4 border border-outline-gray-2 bg-surface-gray-1 px-1.5 py-0.5 font-mono text-[10px] leading-none text-ink-gray-5 sm:inline-block"
					aria-hidden="true"
				>
					/
				</kbd>
			</div>
		</div>

		<ScrollArea class="min-h-0 flex-1" viewport-class="px-2 pb-3 pt-1">
			<div v-if="searching && groups.length === 0" class="px-2 py-8 text-center" data-slot="settings-search-empty">
				<p class="text-sm text-ink-gray-6">No settings match “{{ query }}”</p>
				<button type="button" class="mt-2 rounded-4 px-2 py-1 text-xs font-medium text-ink-gray-7 hover:bg-surface-gray-2 hover:text-ink-gray-9" @click="clearSearch">
					Clear search
				</button>
			</div>

			<SettingsSidebar v-else class="!max-h-none !w-full !overflow-visible !border-0 !bg-transparent !p-0">
				<SettingsNavGroup v-for="group in groups" :key="group.key" class="[&>div:first-child]:text-xs-medium">
					<template #label>
						<button
							v-if="adminScope === 'org' && !searching"
							type="button"
							class="flex w-full items-center justify-between text-xs-medium text-ink-gray-5 hover:text-ink-gray-8"
							:aria-expanded="!collapsed[group.key]"
							@click="collapsed[group.key] = !collapsed[group.key]"
						>
							<span>{{ group.label }}</span>
							<span class="flex items-center gap-1.5">
								<Badge v-if="collapsed[group.key] && group.key === 'organization' && pendingRequests" theme="amber" variant="solid" size="sm" :label="String(pendingRequests)" />
								<span :class="collapsed[group.key] ? 'lucide-chevron-right' : 'lucide-chevron-down'" class="size-3.5" aria-hidden="true" />
							</span>
						</button>
						<span v-else>{{ group.label }}</span>
					</template>

					<template v-if="searching || adminScope !== 'org' || !collapsed[group.key]">
						<SettingsNavItem
							v-for="entry in group.items"
							:key="entry.tab.value"
							:value="entry.tab.value"
							class="!text-sm [@media(pointer:coarse)]:!h-11"
							:class="entry.hint ? '!h-auto !py-1.5' : ''"
						>
							<template #prefix>
								<span :class="[entry.tab.icon, 'size-4 shrink-0 text-ink-gray-6']" aria-hidden="true" />
							</template>
							<div v-if="entry.hint" class="min-w-0 leading-tight">
								<div class="truncate">{{ entry.tab.label }}</div>
								<div class="mt-0.5 truncate text-[11px] font-normal text-ink-gray-5">{{ entry.hint }}</div>
							</div>
							<template v-else>{{ entry.tab.label }}</template>

							<template v-if="entry.tab.value === 'connectors' && connectorAttention" #suffix>
								<span class="size-2 rounded-full bg-surface-amber-7" role="img" :aria-label="`${connectorAttention} need attention`" />
							</template>
							<template v-else-if="entry.tab.value === 'schedules' && scheduleAttention" #suffix>
								<span class="size-2 rounded-full bg-surface-amber-7" role="img" :aria-label="`${scheduleAttention} need attention`" />
							</template>
							<template v-else-if="entry.tab.value === 'teams' && adminScope === 'team'" #suffix>
								<span class="text-xs text-ink-gray-5">Manage</span>
							</template>
							<template v-else-if="entry.tab.value === 'requests' && pendingRequests" #suffix>
								<Badge theme="amber" variant="solid" size="sm" :label="String(pendingRequests)" :aria-label="`${pendingRequests} waiting`" />
							</template>
							<template v-else-if="entry.tab.value === 'people' && invitedCount" #suffix>
								<span class="text-xs tabular-nums text-ink-gray-5">{{ invitedCount }} invited</span>
							</template>
						</SettingsNavItem>
					</template>
				</SettingsNavGroup>
			</SettingsSidebar>
		</ScrollArea>
	</div>
</template>
