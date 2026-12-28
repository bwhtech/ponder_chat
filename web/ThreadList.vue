<script setup lang="ts">
import { Dropdown, ScrollArea, SidebarItem, SidebarLabel, Skeleton, Tooltip } from "frappe-ui";
import { dialog } from "./dialogs";
import { computed, h, nextTick, ref, TransitionGroup, useSlots, watch, type SetupContext } from "vue";
import { ROW_MENU_TRIGGER_CLASS } from "./sidebar";
import SidebarNotice from "./SidebarNotice.vue";
import { excerptPieces, useThreadSearch } from "./thread-search";
import ThreadRowsSkeleton from "./ThreadRowsSkeleton.vue";
import { useThreads, type ThreadSummary } from "./threads";
import { toast } from "./toasts";

/**
 * The person's chats, grouped by local calendar day, with an inline search combobox above.
 * Each row has rename, export and move to trash (separated under a divider), which an Undo in its
 * toast takes back. A schedule's chat shows a calendar clock, calendar-verified non-redundant
 * muted run time/date, and a trailing dot while it is unread.
 */
const props = withDefaults(
	defineProps<{
		/** Highlight the open chat; off while another page fills the main area. */
		highlight?: boolean;
		/** The list scrolls on its own under a fixed search field (the desktop sidebar). Off in the phone sheet, which scrolls as one. */
		scroll?: boolean;
		/** Inside the phone bottom sheet: renders the header + action bar as one opaque sticky strip. */
		sheet?: boolean;
		/** When both workspaces and chats failed initial load, render one combined notice instead of two stacked buttons. */
		combinedError?: { pending: boolean; onRetry: () => void } | null;
	}>(),
	{ highlight: true, scroll: false, sheet: false, combinedError: null },
);
const emit = defineEmits<{
	/** A chat was picked: the shell opens it and closes the sheet on a phone. */
	select: [id: string];
}>();

const { threads, listLoaded, listFailed, listRetrying, current, prefetch, refresh, rename, trash, restore } = useThreads();
const slots = useSlots();
const navRoot = ref<HTMLElement>();
const query = ref("");
const searchOpen = ref(false);
const searchBox = ref<HTMLElement>();
const searchInput = ref<HTMLInputElement>();
const searchTrigger = ref<HTMLButtonElement>();
/** Keyboard-driven search hit index (-1 when using pointer or idle). */
const activeHitIndex = ref(-1);
const searching = computed(() => Boolean(query.value.trim()));
const search = useThreadSearch(query);
const showingSearch = computed(() => !slots.action || searchOpen.value || Boolean(query.value));
const searchStatus = computed(() => {
	if (!searching.value) return "";
	if (search.searching.value || search.retrying.value) return "Searching chats…";
	if (search.failed.value) return "Couldn’t search chats";
	if (!search.hits.value.length) return "No chats match";
	return search.hits.value.length === 1 ? "1 result" : `${search.hits.value.length} results`;
});

const SEARCH_SKELETONS = [
	{ title: "w-36", line1: "w-full", line2: "w-2/3" },
	{ title: "w-44", line1: "w-11/12", line2: "w-1/2" },
	{ title: "w-28", line1: "w-full", line2: "w-3/5" },
];

watch([query, () => search.hits.value], () => {
	activeHitIndex.value = -1;
});

watch(activeHitIndex, async (index) => {
	if (index < 0) return;
	const hit = search.hits.value[index];
	if (!hit) return;
	await nextTick();
	document.getElementById(`search-hit-${hit.id}`)?.scrollIntoView({ block: "nearest" });
});

async function onRetrySearch() {
	const trigger = document.activeElement;
	const wasOnTrigger = trigger instanceof HTMLElement && Boolean(navRoot.value?.contains(trigger));
	const ok = await search.retry();
	const stillOnTrigger = wasOnTrigger && (document.activeElement === trigger || (!trigger.isConnected && document.activeElement === document.body));
	if (ok && stillOnTrigger && showingSearch.value) {
		await nextTick();
		searchInput.value?.focus();
	}
}

async function onRetryChats() {
	const trigger = document.activeElement;
	const wasOnTrigger = trigger instanceof HTMLElement && Boolean(navRoot.value?.contains(trigger));
	await refresh();
	if (!wasOnTrigger || !listLoaded.value) return;
	const stillOnTrigger = document.activeElement === trigger || (!trigger.isConnected && document.activeElement === document.body);
	if (!stillOnTrigger) return;
	await nextTick();
	const target =
		list.value?.querySelector<HTMLElement>('[data-slot="thread-group"] [data-slot="sidebar-item"] > :is(button, a)') ?? navRoot.value?.querySelector<HTMLElement>("button");
	target?.focus();
}

async function openSearch() {
	searchOpen.value = true;
	await nextTick();
	searchInput.value?.focus();
}

async function closeSearch({ restoreFocus = true } = {}) {
	query.value = "";
	searchOpen.value = false;
	activeHitIndex.value = -1;
	if (restoreFocus && slots.action) {
		await nextTick();
		searchTrigger.value?.focus();
	}
}

function isImeComposing(event: KeyboardEvent) {
	return event.isComposing || event.key === "Process";
}

function onSearchEscape(event: KeyboardEvent) {
	if (!showingSearch.value || (!slots.action && !query.value)) return;
	if (isImeComposing(event)) {
		// Let the IME cancel composition without bubbling Escape up to dismiss a parent BottomSheet.
		event.stopPropagation();
		return;
	}
	event.stopPropagation();
	event.preventDefault();
	void closeSearch();
}

function clearOrCloseSearch() {
	if (query.value) {
		query.value = "";
		searchInput.value?.focus();
		return;
	}
	void closeSearch();
}

function onSearchFocusOut(event: FocusEvent) {
	if (event.relatedTarget instanceof Node && searchBox.value?.contains(event.relatedTarget)) return;
	if (!query.value.trim()) void closeSearch({ restoreFocus: false });
}

async function onSearchKeydown(event: KeyboardEvent) {
	if (isImeComposing(event)) return;
	if (event.key === "Enter") {
		if (!searching.value) return;
		event.preventDefault();
		if (!search.stale.value) {
			const hit = search.hits.value[activeHitIndex.value >= 0 ? activeHitIndex.value : 0];
			if (hit) emit("select", hit.id);
			return;
		}
		const submitted = query.value.trim();
		const fresh = await search.flush();
		if (query.value.trim() === submitted && showingSearch.value && fresh[0]) {
			emit("select", fresh[0].id);
		}
		return;
	}
	if (search.stale.value || !search.hits.value.length) return;
	if (event.key === "ArrowDown") {
		event.preventDefault();
		activeHitIndex.value = (activeHitIndex.value + 1) % search.hits.value.length;
	} else if (event.key === "ArrowUp") {
		event.preventDefault();
		activeHitIndex.value = activeHitIndex.value <= 0 ? search.hits.value.length - 1 : activeHitIndex.value - 1;
	}
}

// Desktop sidebar uses frappe-ui's ScrollArea (auto-hiding overlay bar, matching /admin);
// the phone bottom sheet scrolls as one native surface.
const ScrollWrap = (wrapProps: { enabled: boolean }, { slots }: SetupContext) =>
	wrapProps.enabled
		? h(
				ScrollArea,
				{
					class: "-mx-2 min-h-0 flex-1",
					viewportClass: "scroll-fade-y px-2 pb-3 [--scroll-fade-range:20px] [--scroll-fade-size:20px]",
				},
				slots,
			)
		: slots.default?.();

// The open chat stays in view: on load, and when it is opened from elsewhere (a link, a search hit).
const list = ref<HTMLElement>();
watch(
	() => [current.value, listLoaded.value],
	async () => {
		await nextTick();
		list.value?.querySelector('[data-slot="sidebar-item"][data-state="active"]')?.scrollIntoView({ block: "nearest" });
	},
	{ immediate: true },
);

/**
 * A schedule's run is titled "Name · 6 Dec", or "Name · 6 Dec, 9:00 AM" for an hourly one
 * (server/schedules/run.ts). Under Today/Yesterday, omit the date only when it matches that
 * bucket's actual local calendar day so replies on an older run never imply the wrong day.
 */
const RUN_DATE = / · (\d{1,2} [A-Z][a-z]{2,3})(?:, (\d{1,2}:\d{2} [AP]M))?$/;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function calendarDayLabel(date: Date) {
	return `${date.getDate()} ${MONTHS[date.getMonth()]}`;
}

function splitRunTitle(thread: ThreadSummary, bucketDay: string | null) {
	if (!thread.scheduleId) return { name: thread.title, meta: "" };
	const found = RUN_DATE.exec(thread.title);
	if (!found) return { name: thread.title, meta: "" };
	const name = thread.title.slice(0, found.index);
	const day = found[1] ?? "";
	const time = found[2] ?? "";
	if (bucketDay && day === bucketDay) return { name, meta: time };
	return { name, meta: time ? `${day}, ${time}` : day };
}

type ThreadRow = ThreadSummary & { runName: string; runMeta: string; accessibleName: string };

const groups = computed(() => {
	const now = new Date();
	const y = now.getFullYear();
	const m = now.getMonth();
	const d = now.getDate();
	// Use local calendar dates rather than fixed 24h offsets so DST transitions never misgroup chats.
	const todayDate = new Date(y, m, d);
	const yesterdayDate = new Date(y, m, d - 1);
	const weekDate = new Date(y, m, d - 7);
	const startOfToday = todayDate.getTime();
	const startOfYesterday = yesterdayDate.getTime();
	const startOfWeek = weekDate.getTime();
	const todayLabel = calendarDayLabel(todayDate);
	const yesterdayLabel = calendarDayLabel(yesterdayDate);
	const buckets: [string, string | null, (time: number) => boolean][] = [
		["Today", todayLabel, (time) => time >= startOfToday],
		["Yesterday", yesterdayLabel, (time) => time >= startOfYesterday],
		["Previous 7 days", null, (time) => time >= startOfWeek],
		["Older", null, () => true],
	];
	const grouped = buckets.map(([label, bucketDay]) => ({ label, bucketDay, threads: [] as ThreadRow[] }));
	for (const thread of threads.value) {
		const time = new Date(thread.updatedAt).getTime();
		const bucket = grouped[buckets.findIndex(([, , matches]) => matches(time))]!;
		const { name, meta } = splitRunTitle(thread, bucket.bucketDay);
		const tags = [thread.scheduleId ? "scheduled" : "", thread.unread ? "unread" : ""].filter(Boolean);
		const accessibleName = tags.length ? `${thread.title}, ${tags.join(", ")}` : thread.title;
		bucket.threads.push({ ...thread, runName: name, runMeta: meta, accessibleName });
	}
	return grouped.filter((group) => group.threads.length);
});

const FLIP_LIMIT = 20;
const GROUP_TRANSITION = {
	tag: "div",
	leaveActiveClass: "absolute inset-x-0 transition-opacity duration-150 ease-out-strong motion-reduce:transition-none",
	leaveToClass: "opacity-0",
	enterActiveClass: "transition-[opacity,transform] duration-200 ease-out-strong motion-reduce:transition-none",
	enterFromClass: "-translate-y-1 opacity-0",
	moveClass: "transition-transform duration-200 ease-out-strong motion-reduce:transition-none",
};

// Mount Reka UI's Dropdown only for the hovered/focused/open row rather than 200 rows at once.
const activeMenuId = ref<string | null>(null);
const openMenuId = ref<string | null>(null);
const isMenuMounted = (id: string) => activeMenuId.value === id || openMenuId.value === id;

function mountMenu(id: string, focusBack?: HTMLElement | null) {
	const wasMounted = isMenuMounted(id);
	activeMenuId.value = id;
	if (!wasMounted && focusBack) {
		const row = focusBack.closest('[data-slot="sidebar-item"]');
		void nextTick(() => row?.querySelector<HTMLButtonElement>('[data-slot="row-menu-trigger"]')?.focus());
	}
}

function openMenu(id: string) {
	activeMenuId.value = id;
	openMenuId.value = id;
}

function onMenuOpen(id: string, open: boolean) {
	if (open) {
		activeMenuId.value = id;
		openMenuId.value = id;
	} else if (openMenuId.value === id) {
		openMenuId.value = null;
	}
}

function onRowActivate(id: string) {
	mountMenu(id);
	prefetch(id);
}

function menu(thread: ThreadSummary) {
	return [
		{
			group: "Chat",
			hideLabel: true,
			options: [
				{ label: "Rename", icon: "lucide-pencil", onClick: () => askRename(thread) },
				// The export's code loads when it is chosen.
				{
					label: "Export as Markdown",
					icon: "lucide-download",
					onClick: () => void import("./export-markdown").then((module) => module.downloadThreadMarkdown(thread.id, thread.title)),
				},
			],
		},
		{
			group: "Danger",
			hideLabel: true,
			options: [{ label: "Move to trash", icon: "lucide-trash-2", theme: "red" as const, onClick: () => void moveToTrash(thread) }],
		},
	];
}

function askRename(thread: ThreadSummary) {
	dialog.prompt({
		title: "Rename chat",
		fields: [{ name: "title", label: "Name", defaultValue: thread.title, required: true }],
		confirmLabel: "Rename",
		onConfirm: ({ values }) => rename(thread.id, String(values.title)),
	});
}

async function moveToTrash(thread: ThreadSummary) {
	try {
		await trash(thread.id);
	} catch (error) {
		return void toast.error(error instanceof Error ? error.message : String(error));
	}
	toast.success(`Moved “${thread.title}” to the trash`, {
		action: { label: "Undo", onClick: () => void restore(thread.id).catch((error: unknown) => toast.error(error instanceof Error ? error.message : String(error))) },
	});
}
</script>

<template>
	<nav
		ref="navRoot"
		data-slot="thread-list"
		aria-label="Chats"
		class="flex flex-col"
		:class="sheet ? 'gap-0' : scroll ? 'min-h-0 flex-1 gap-3.5' : 'gap-3.5'"
		@keydown.esc="onSearchEscape"
	>
		<div :class="sheet ? 'sheet-sticky-header sticky top-0 z-20 mx-px border-b border-outline-gray-1 bg-surface-base px-[7px] pb-2' : 'shrink-0 pt-1.5'">
			<div v-if="slots.header" class="sheet-account-bar">
				<slot name="header" />
			</div>
			<div class="relative h-8 [@media(pointer:coarse)]:h-11" :class="{ 'mt-1': sheet }">
				<Transition leave-active-class="absolute inset-0 transition-opacity duration-100 ease-out-strong motion-reduce:transition-none" leave-to-class="opacity-0">
					<div v-if="!showingSearch" key="actions" class="h-full">
						<div
							data-slot="sidebar-action-bar"
							class="group flex h-full items-center overflow-hidden rounded-4 border border-outline-gray-2 bg-surface-base shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-[border-color,box-shadow] duration-200 ease-out-strong focus-within:border-outline-gray-4 focus-within:shadow-sm hover:border-outline-gray-3 dark:shadow-[0_1px_2px_rgba(0,0,0,0.2)]"
						>
							<slot name="action" />
							<span
								class="shrink-0 self-stretch border-s border-outline-gray-2 transition-colors duration-200 ease-out-strong group-focus-within:border-outline-gray-4 group-hover:border-outline-gray-3"
								aria-hidden="true"
							/>
							<Tooltip text="Search chats">
								<button
									ref="searchTrigger"
									type="button"
									aria-label="Search chats"
									class="flex h-full w-8 shrink-0 items-center justify-center text-ink-gray-6 transition-colors duration-150 ease-out-strong hover:bg-surface-gray-2 hover:text-ink-gray-9 active:bg-surface-gray-3 focus-visible:bg-surface-gray-2 focus-visible:text-ink-gray-9 focus-visible:outline-none dark:hover:bg-surface-gray-3 [@media(pointer:coarse)]:w-11"
									@click="openSearch"
								>
									<span class="lucide-search size-4" aria-hidden="true" />
								</button>
							</Tooltip>
						</div>
					</div>
					<div v-else key="search" ref="searchBox" class="flex h-full items-center gap-2" @focusout="onSearchFocusOut">
						<div
							class="search-field-reveal group relative flex h-full min-w-0 flex-1 items-center rounded-4 border border-outline-gray-2 bg-surface-base transition-[border-color,box-shadow,background-color] duration-150 ease-out-strong focus-within:border-outline-gray-3 focus-within:ring-2 focus-within:ring-outline-gray-2 dark:bg-surface-gray-2 dark:focus-within:ring-outline-gray-3"
						>
							<!-- Two stacked glyphs crossfade smoothly on opacity once a refinement fetch runs past delay. -->
							<span class="pointer-events-none absolute start-[7px] size-4" aria-hidden="true">
								<span
									class="lucide-search absolute inset-0 size-4 text-ink-gray-5 transition-[color,opacity] duration-150 group-focus-within:text-ink-gray-7"
									:class="search.showSpinner.value ? 'opacity-0' : 'opacity-100'"
								/>
								<span
									class="lucide-loader-circle absolute inset-0 size-4 animate-spin text-ink-gray-7 transition-opacity duration-150 motion-reduce:animate-none"
									:class="search.showSpinner.value ? 'opacity-100' : 'opacity-0'"
								/>
							</span>
							<input
								ref="searchInput"
								v-model="query"
								type="search"
								role="combobox"
								aria-autocomplete="list"
								:aria-expanded="Boolean(search.hits.value.length)"
								:aria-controls="search.hits.value.length ? 'thread-search-listbox' : undefined"
								:aria-activedescendant="
									!search.stale.value && activeHitIndex >= 0 && search.hits.value[activeHitIndex] ? `search-hit-${search.hits.value[activeHitIndex]!.id}` : undefined
								"
								enterkeyhint="search"
								autocomplete="off"
								spellcheck="false"
								placeholder="Search chats…"
								aria-label="Search chats"
								:class="query ? 'pe-8 [@media(pointer:coarse)]:pe-10' : slots.action ? 'pe-11 [@media(pointer:coarse)]:pe-3' : 'pe-2'"
								class="h-full w-full border-0 bg-transparent ps-[31px] text-sm text-ink-gray-9 placeholder:text-ink-gray-5 focus:border-0 focus:outline-none focus:ring-0 focus-visible:outline-none [&::-webkit-search-cancel-button]:hidden"
								@keydown="onSearchKeydown"
							/>
							<button
								v-if="query"
								type="button"
								aria-label="Clear search"
								class="absolute end-1.5 flex size-5 items-center justify-center rounded-full bg-surface-gray-2 text-ink-gray-6 transition-[color,background-color,transform] duration-150 hover:bg-surface-gray-3 hover:text-ink-gray-9 active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-outline-gray-4 dark:bg-surface-gray-3 dark:hover:bg-surface-gray-4 motion-reduce:transform-none [@media(pointer:coarse)]:end-2 [@media(pointer:coarse)]:size-7 [@media(pointer:coarse)]:after:absolute [@media(pointer:coarse)]:after:-inset-2 [@media(pointer:coarse)]:after:content-['']"
								@mousedown.prevent
								@click="clearOrCloseSearch"
							>
								<span class="lucide-x size-3 [@media(pointer:coarse)]:size-3.5" aria-hidden="true" />
							</button>
							<button
								v-else-if="slots.action"
								type="button"
								aria-label="Close search"
								class="absolute end-1.5 flex items-center justify-center rounded-1 border border-outline-gray-1 bg-surface-gray-1 px-1.5 py-0.5 text-[11px] font-medium leading-none text-ink-gray-6 transition-[color,border-color,background-color,transform] duration-150 hover:border-outline-gray-3 hover:text-ink-gray-8 active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-outline-gray-4 dark:border-outline-gray-2 dark:bg-surface-gray-3 motion-reduce:transform-none [@media(pointer:coarse)]:hidden"
								@mousedown.prevent
								@click="clearOrCloseSearch"
							>
								<span>Esc</span>
							</button>
						</div>
						<!-- Native iOS-style Cancel beside the search field on touch devices instead of a second stacked × icon. -->
						<button
							v-if="slots.action"
							type="button"
							class="hidden h-11 shrink-0 items-center rounded-4 px-2 text-[15px] font-medium text-ink-gray-7 transition-[color,transform] duration-150 active:scale-[0.96] active:text-ink-gray-9 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-outline-gray-4 motion-reduce:transform-none [@media(pointer:coarse)]:inline-flex"
							@mousedown.prevent
							@click="void closeSearch()"
						>
							Cancel
						</button>
					</div>
				</Transition>
			</div>
		</div>
		<ScrollWrap :enabled="scroll">
			<div ref="list" class="flex flex-col gap-3.5" :class="{ 'px-2 pb-3 pt-1.5': sheet }">
				<!-- Combined load failure when both Workspaces and Chats failed initial load: one calm notice and one retry button. -->
				<SidebarNotice
					v-if="!searching && combinedError"
					message="Couldn’t load chats and workspaces"
					alert
					action-label="Try again"
					action-aria-label="Try loading chats and workspaces again"
					:pending="combinedError.pending"
					@action="combinedError.onRetry()"
				/>
				<!-- What scrolls with the chats, above them: the workspaces (ChatsPanel.vue). The search finds chats only, so it hides them. -->
				<slot v-else-if="!searching" />
				<div v-if="searching" data-slot="thread-search-results" class="space-y-1.5 pt-0.5" :aria-busy="search.searching.value">
					<span class="sr-only" role="status" aria-live="polite">{{ searchStatus }}</span>
					<!-- Initial search loading: count-line + 76px hit cards (80px pitch) matching rendered results with 0px jump. -->
					<div v-if="search.showSkeleton.value && !search.hits.value.length" aria-label="Searching chats" class="space-y-1.5">
						<div class="flex h-4 items-center px-2">
							<Skeleton class="h-3 w-14 rounded-4" />
						</div>
						<div class="space-y-1">
							<div v-for="row in SEARCH_SKELETONS" :key="row.title + row.line2" class="flex flex-col gap-1 px-2 py-2">
								<div class="flex h-5 items-center">
									<Skeleton :class="['h-3 rounded-4', row.title]" />
								</div>
								<div class="flex h-9 flex-col justify-center gap-[6px]">
									<Skeleton :class="['h-2.5 rounded-4', row.line1]" />
									<Skeleton :class="['h-2.5 rounded-4', row.line2]" />
								</div>
							</div>
						</div>
					</div>
					<SidebarNotice
						v-else-if="search.failed.value"
						message="Couldn’t search chats"
						alert
						compact
						action-label="Try again"
						action-aria-label="Try searching chats again"
						:pending="search.retrying.value"
						@action="void onRetrySearch()"
					/>
					<template v-else-if="search.hits.value.length">
						<p class="px-2 text-xs-medium leading-4 tabular-nums text-ink-gray-6">
							{{ search.hits.value.length === 1 ? "1 result" : `${search.hits.value.length} results` }}
						</p>
						<div id="thread-search-listbox" role="listbox" aria-label="Matching chats" class="space-y-1">
							<button
								v-for="(hit, hitIndex) in search.hits.value"
								:id="`search-hit-${hit.id}`"
								:key="hit.id"
								type="button"
								tabindex="-1"
								role="option"
								:aria-selected="!search.stale.value && activeHitIndex === hitIndex"
								:disabled="search.stale.value"
								class="flex w-full flex-col gap-1 rounded-4 px-2 py-2 text-left transition-[background-color,opacity,transform] duration-150 ease-out-strong motion-reduce:transform-none motion-reduce:transition-none hover:bg-surface-gray-2 active:scale-[0.985] active:bg-surface-gray-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-outline-gray-4"
								:class="{
									'bg-surface-elevation-3 shadow-sm': !sheet && props.highlight && hit.id === current,
									'bg-surface-gray-2 dark:bg-surface-gray-3': sheet && props.highlight && hit.id === current,
									'bg-surface-gray-2': !search.stale.value && activeHitIndex === hitIndex && !(props.highlight && hit.id === current),
									'ring-1 ring-inset ring-outline-gray-3': !search.stale.value && activeHitIndex === hitIndex,
									'pointer-events-none opacity-70': search.showSpinner.value && search.stale.value,
									'pointer-events-none': !search.showSpinner.value && search.stale.value,
								}"
								@click="emit('select', hit.id)"
								@pointerenter="prefetch(hit.id)"
								@pointermove="activeHitIndex >= 0 && (activeHitIndex = -1)"
							>
								<span class="truncate text-sm font-medium leading-5 text-ink-gray-9 [@media(pointer:coarse)]:text-[15px]">{{ hit.title }}</span>
								<span
									v-if="hit.excerpt"
									class="line-clamp-2 text-p-xs leading-[18px]"
									:class="props.highlight && hit.id === current ? 'text-ink-gray-6 dark:text-ink-gray-7' : 'text-ink-gray-6'"
								>
									<template v-for="(piece, index) in excerptPieces(hit.excerpt)" :key="index">
										<mark
											v-if="piece.match"
											class="rounded-[3px] px-0.5 text-ink-gray-9"
											:class="
												props.highlight && hit.id === current ? 'bg-surface-gray-4 font-semibold dark:bg-surface-gray-5' : 'bg-surface-gray-3 font-medium dark:bg-surface-gray-4'
											"
											>{{ piece.text }}</mark
										>
										<template v-else>{{ piece.text }}</template>
									</template>
								</span>
							</button>
						</div>
					</template>
					<SidebarNotice v-else-if="!search.searching.value" message="No chats match" compact />
				</div>
				<!-- Domain separator between Workspaces and chronological Chats when both are present. -->
				<div v-if="!searching && !combinedError && slots.default" class="border-t border-outline-gray-1/80 dark:border-outline-gray-2/70" aria-hidden="true" />
				<!-- A group that starts or empties while the page is open fades smoothly. -->
				<TransitionGroup
					tag="div"
					class="flex flex-col gap-3.5 empty:hidden"
					enter-active-class="transition-opacity duration-150 ease-out-strong motion-reduce:transition-none"
					enter-from-class="opacity-0"
					leave-active-class="transition-opacity duration-150 ease-out-strong motion-reduce:transition-none"
					leave-to-class="opacity-0"
				>
					<div v-for="group in searching || combinedError ? [] : groups" :key="group.label" class="space-y-0.5" data-slot="thread-group">
						<SidebarLabel class="!h-6 [&_h3]:text-xs-medium [&_h3]:text-ink-gray-6">{{ group.label }}</SidebarLabel>
						<!-- A new or newly active chat slides in at the top; skip FLIP on large groups to avoid 200 layout reads per update. -->
						<component
							:is="group.threads.length <= FLIP_LIMIT ? TransitionGroup : 'div'"
							v-bind="group.threads.length <= FLIP_LIMIT ? GROUP_TRANSITION : undefined"
							class="relative space-y-0.5"
						>
							<SidebarItem
								v-for="thread in group.threads"
								:key="thread.id"
								class="menu-over-title !h-7 scroll-my-10 hover:text-ink-gray-8 dark:hover:text-ink-gray-9 [@media(pointer:coarse)]:!h-11"
								:class="{ 'bg-surface-gray-2': openMenuId === thread.id }"
								:label="thread.title"
								:aria-label="thread.accessibleName"
								:aria-current="props.highlight && thread.id === current ? 'page' : undefined"
								:title="thread.title"
								:active="props.highlight && thread.id === current"
								@click="emit('select', thread.id)"
								@pointerenter="onRowActivate(thread.id)"
								@focusin="onRowActivate(thread.id)"
								@touchstart.passive="prefetch(thread.id)"
							>
								<!-- SidebarItem keeps an 8px gap for an icon; these rows have none, so the title takes it back
								     and starts on the sidebar's 16px edge. Schedule icon + time/date + unread dot anchor flush right. -->
								<span class="-ml-2 flex min-w-0 flex-1 items-center gap-1.5" data-slot="row-title">
									<span
										class="min-w-0 flex-1 truncate text-sm leading-tighter [@media(pointer:coarse)]:text-[15px]"
										:class="props.highlight && thread.id === current ? 'font-medium text-ink-gray-9' : thread.unread ? 'font-normal text-ink-gray-9' : ''"
										data-slot="row-title-text"
										>{{ thread.runName }}</span
									>
									<span v-if="thread.scheduleId || thread.unread" class="flex shrink-0 items-center gap-1.5" data-slot="row-meta">
										<span v-if="thread.scheduleId" class="lucide-calendar-clock size-3.5 shrink-0 text-ink-gray-5 dark:text-ink-gray-6" role="img" aria-label="Scheduled" />
										<span v-if="thread.runMeta" class="shrink-0 text-xs font-normal tabular-nums text-ink-gray-6">{{ thread.runMeta }}</span>
										<span v-if="thread.unread" class="size-1.5 shrink-0 rounded-full bg-surface-blue-7 dark:bg-surface-blue-6" role="img" aria-label="Unread" />
									</span>
								</span>
								<template #suffix>
									<Dropdown v-if="isMenuMounted(thread.id)" :open="openMenuId === thread.id" :options="menu(thread)" align="end" @update:open="onMenuOpen(thread.id, $event)">
										<template #trigger>
											<button type="button" data-slot="row-menu-trigger" :class="ROW_MENU_TRIGGER_CLASS" :aria-label="`Actions for “${thread.title}”`">
												<span class="lucide-ellipsis size-4" aria-hidden="true" />
											</button>
										</template>
									</Dropdown>
									<button
										v-else
										type="button"
										data-slot="row-menu-trigger"
										aria-haspopup="menu"
										aria-expanded="false"
										:class="ROW_MENU_TRIGGER_CLASS"
										:aria-label="`Actions for “${thread.title}”`"
										@pointerenter="mountMenu(thread.id)"
										@focus="mountMenu(thread.id, $event.currentTarget as HTMLElement)"
										@click.stop="openMenu(thread.id)"
									>
										<span class="lucide-ellipsis size-4" aria-hidden="true" />
									</button>
								</template>
							</SidebarItem>
						</component>
					</div>
				</TransitionGroup>
				<template v-if="!searching && !combinedError">
					<ThreadRowsSkeleton v-if="!listLoaded && !listFailed" />
					<SidebarNotice
						v-else-if="!listLoaded && listFailed"
						message="Couldn’t load chats"
						alert
						action-label="Try again"
						action-aria-label="Try loading chats again"
						:pending="listRetrying"
						@action="void onRetryChats()"
					/>
					<SidebarNotice v-else-if="listLoaded && !threads.length" message="No chats yet" />
				</template>
			</div>
		</ScrollWrap>
	</nav>
</template>
