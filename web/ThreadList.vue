<script setup lang="ts">
import { Dropdown, ScrollArea, SidebarItem, SidebarLabel, Skeleton } from "frappe-ui";
import { dialog } from "./dialogs";
import { computed, h, nextTick, ref, TransitionGroup, useSlots, watch, type SetupContext } from "vue";
import { excerptPieces, useThreadSearch } from "./thread-search";
import ThreadRowsSkeleton from "./ThreadRowsSkeleton.vue";
import { useThreads, type ThreadSummary } from "./threads";
import { toast } from "./toasts";

/**
 * The person's threads, grouped by when they were last active, with a search box above.
 * Each row has rename, export and move to trash, which an Undo in its toast takes back. A schedule's chat shows a calendar clock, and a dot while it is unread. While the box has text, the list shows the
 * chats that match, each with an excerpt.
 */
const props = withDefaults(
	defineProps<{
		/** Highlight the open thread; off while another page fills the main area. */
		highlight?: boolean;
		/** The list scrolls on its own under a fixed search field (the desktop sidebar). Off in the phone sheet, which scrolls as one. */
		scroll?: boolean;
	}>(),
	{ highlight: true, scroll: false },
);
const emit = defineEmits<{
	/** A thread was picked: the shell opens it and closes the sheet on a phone. */
	select: [id: string];
}>();

const { threads, listLoaded, current, prefetch, rename, trash, restore } = useThreads();
const slots = useSlots();
const query = ref("");
const searchOpen = ref(false);
const searchInput = ref<HTMLInputElement>();
const searching = computed(() => Boolean(query.value.trim()));
const search = useThreadSearch(query);
const showingSearch = computed(() => !slots.action || searchOpen.value || Boolean(query.value));

function focusSearch() {
	searchInput.value?.focus();
}

async function openSearch() {
	searchOpen.value = true;
	await nextTick();
	focusSearch();
}

function closeSearch() {
	query.value = "";
	searchOpen.value = false;
}

function clearOrCloseSearch() {
	if (query.value) {
		query.value = "";
		searchInput.value?.focus();
		return;
	}
	searchOpen.value = false;
}

function onSearchBlur() {
	if (!query.value.trim()) searchOpen.value = false;
}

// Desktop sidebar uses frappe-ui's ScrollArea (auto-hiding overlay bar, matching /admin);
// the phone bottom sheet scrolls as one native surface.
const ScrollWrap = (wrapProps: { enabled: boolean }, { slots }: SetupContext) =>
	wrapProps.enabled
		? h(
				ScrollArea,
				{
					class: "-mx-2 min-h-0 flex-1",
					viewportClass: "scroll-fade-y px-2 pb-3 [--scroll-fade-range:32px] [--scroll-fade-size:32px]",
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

const groups = computed(() => {
	const startOfToday = new Date().setHours(0, 0, 0, 0);
	const day = 24 * 60 * 60 * 1000;
	const buckets: [string, (time: number) => boolean][] = [
		["Today", (time) => time >= startOfToday],
		["Yesterday", (time) => time >= startOfToday - day],
		["Previous 7 days", (time) => time >= startOfToday - 7 * day],
		["Older", () => true],
	];
	const grouped = buckets.map(([label]) => ({ label, threads: [] as ThreadSummary[] }));
	for (const thread of threads.value) {
		const time = new Date(thread.updatedAt).getTime();
		grouped[buckets.findIndex(([, matches]) => matches(time))].threads.push(thread);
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

const TRIGGER_CLASS =
	"relative flex size-6 items-center justify-center rounded-4 text-ink-gray-5 opacity-0 transition-[color,opacity] duration-150 ease-out-strong after:absolute after:-inset-1 after:content-[''] [@media(pointer:coarse)]:after:-inset-2.5 hover:text-ink-gray-8 focus-visible:opacity-100 active:text-ink-gray-9 aria-expanded:opacity-100 data-[state=open]:opacity-100 group-hover/sidebar-item:opacity-100 group-focus-within/sidebar-item:opacity-100 motion-reduce:transition-none [@media(pointer:coarse)]:opacity-100";

function menu(thread: ThreadSummary) {
	return [
		{ label: "Rename", icon: "lucide-pencil", onClick: () => askRename(thread) },
		// The export's code loads when it is chosen.
		{
			label: "Export as Markdown",
			icon: "lucide-download",
			onClick: () => void import("./export-markdown").then((module) => module.downloadThreadMarkdown(thread.id, thread.title)),
		},
		{ label: "Move to trash", icon: "lucide-trash-2", theme: "red" as const, onClick: () => void moveToTrash(thread) },
	];
}

function askRename(thread: ThreadSummary) {
	dialog.prompt({
		title: "Rename thread",
		fields: [{ name: "title", label: "Name", defaultValue: thread.title, required: true }],
		confirmLabel: "Rename",
		onConfirm: ({ values }) => rename(thread.id, String(values.title)),
	});
}

/** A schedule's run is titled "Name · 6 Dec", or "Name · 6 Dec, 9:00 AM" for an hourly one (server/schedules/run.ts): its name, and " · 6 Dec" apart. Any other chat is its title. */
const RUN_DATE = / · \d{1,2} [A-Z][a-z]{2,3}(?:, \d{1,2}:\d{2} [AP]M)?$/;
const runDate = (thread: ThreadSummary) => (thread.scheduleId ? (RUN_DATE.exec(thread.title)?.[0] ?? "") : "");
const runName = (thread: ThreadSummary) => thread.title.slice(0, thread.title.length - runDate(thread).length);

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
	<nav data-slot="thread-list" aria-label="Threads" class="flex flex-col gap-4" :class="{ 'min-h-0 flex-1': scroll }">
		<div class="shrink-0 pt-1.5">
			<Transition
				mode="out-in"
				enter-active-class="transition-[opacity,transform] duration-150 ease-out-strong motion-reduce:transition-none"
				enter-from-class="opacity-0 scale-[0.98]"
				leave-active-class="transition-opacity duration-100 ease-out-strong motion-reduce:transition-none"
				leave-to-class="opacity-0"
				@enter="focusSearch"
			>
				<div v-if="!showingSearch" key="actions" class="flex h-8 items-center gap-1 [@media(pointer:coarse)]:h-11">
					<slot name="action" />
					<button
						type="button"
						aria-label="Search chats"
						title="Search chats"
						class="flex size-8 shrink-0 items-center justify-center rounded-4 text-ink-gray-6 transition-colors duration-150 ease-out-strong hover:bg-surface-gray-2 hover:text-ink-gray-9 active:bg-surface-gray-3 [@media(pointer:coarse)]:size-11"
						@click="openSearch"
					>
						<span class="lucide-search size-4" aria-hidden="true" />
					</button>
				</div>
				<div
					v-else
					key="search"
					class="group relative flex h-8 w-full origin-right items-center rounded-4 border border-outline-gray-2 bg-surface-base shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-[border-color,box-shadow,background-color] duration-150 ease-out-strong focus-within:border-outline-gray-4 focus-within:shadow-sm dark:bg-surface-gray-2 dark:shadow-[0_1px_2px_rgba(0,0,0,0.2)] [@media(pointer:coarse)]:h-11"
				>
					<span
						:class="search.searching.value ? 'lucide-loader-circle animate-spin text-ink-gray-7' : 'lucide-search text-ink-gray-5 group-focus-within:text-ink-gray-7'"
						class="pointer-events-none absolute start-2 size-4 transition-colors duration-150"
						aria-hidden="true"
					/>
					<input
						ref="searchInput"
						v-model="query"
						type="search"
						placeholder="Search chats…"
						aria-label="Search chats"
						:class="query ? 'pe-8' : slots.action ? 'pe-11' : 'pe-2'"
						class="h-full w-full border-0 bg-transparent ps-8 text-sm text-ink-gray-9 placeholder:text-ink-gray-5 focus:border-0 focus:outline-none focus:ring-0 focus-visible:outline-none [&::-webkit-search-cancel-button]:hidden"
						@keydown.esc="closeSearch"
						@blur="onSearchBlur"
					/>
					<button
						v-if="query"
						type="button"
						aria-label="Clear search"
						class="absolute end-1.5 flex size-5 items-center justify-center rounded-full bg-surface-gray-2 text-ink-gray-6 transition-colors duration-150 hover:bg-surface-gray-3 hover:text-ink-gray-9 dark:bg-surface-gray-3 dark:hover:bg-surface-gray-4 [@media(pointer:coarse)]:after:absolute [@media(pointer:coarse)]:after:-inset-3 [@media(pointer:coarse)]:after:content-['']"
						@mousedown.prevent
						@click="clearOrCloseSearch"
					>
						<span class="lucide-x size-3" aria-hidden="true" />
					</button>
					<button
						v-else-if="slots.action"
						type="button"
						aria-label="Close search"
						class="absolute end-1.5 flex items-center justify-center rounded-1 border border-outline-gray-2 bg-surface-gray-1 px-1.5 py-0.5 text-[10px] font-medium leading-none text-ink-gray-5 transition-colors duration-150 hover:border-outline-gray-3 hover:text-ink-gray-8 dark:bg-surface-gray-3 [@media(pointer:coarse)]:size-5 [@media(pointer:coarse)]:rounded-full [@media(pointer:coarse)]:border-0 [@media(pointer:coarse)]:p-0 [@media(pointer:coarse)]:after:absolute [@media(pointer:coarse)]:after:-inset-3 [@media(pointer:coarse)]:after:content-['']"
						@mousedown.prevent
						@click="clearOrCloseSearch"
					>
						<span class="[@media(pointer:coarse)]:hidden">Esc</span>
						<span class="lucide-x hidden size-3 [@media(pointer:coarse)]:inline-block" aria-hidden="true" />
					</button>
				</div>
			</Transition>
		</div>
		<ScrollWrap :enabled="scroll">
			<div ref="list" class="flex flex-col gap-4">
				<!-- What scrolls with the chats, above them: the workspaces (ChatsPanel.vue). The search finds chats only, so it hides them. -->
				<slot v-if="!searching" />
				<div v-if="searching" data-slot="thread-search-results" class="space-y-1" :aria-busy="search.searching.value">
					<!-- The first answer: rows shaped like results. A newer search over results already shown dims them instead. -->
					<div v-if="search.searching.value && !search.hits.value.length" aria-label="Searching chats" class="space-y-0.5">
						<div v-for="width in ['w-36', 'w-44', 'w-28']" :key="width" class="flex flex-col gap-1.5 px-2 py-2">
							<Skeleton :class="['h-3.5 rounded-4', width]" />
							<Skeleton class="h-2.5 w-full rounded-4" />
							<Skeleton class="h-2.5 w-3/4 rounded-4" />
						</div>
					</div>
					<template v-else-if="search.hits.value.length">
						<p class="px-2 text-xs-medium text-ink-gray-6">
							{{ search.hits.value.length === 1 ? "1 result" : `${search.hits.value.length} results` }}
						</p>
						<div class="space-y-0.5">
							<button
								v-for="hit in search.hits.value"
								:key="hit.id"
								type="button"
								class="flex w-full flex-col gap-0.5 rounded-4 px-2 py-1.5 text-left transition-[background-color,opacity] duration-150 ease-out-strong motion-reduce:transition-none hover:bg-surface-gray-2 active:bg-surface-gray-3"
								:class="{ 'bg-surface-elevation-3 shadow-sm': props.highlight && hit.id === current, 'opacity-50': search.searching.value }"
								@click="emit('select', hit.id)"
								@pointerenter="prefetch(hit.id)"
							>
								<span class="truncate text-sm font-medium text-ink-gray-9">{{ hit.title }}</span>
								<span v-if="hit.excerpt" class="line-clamp-2 text-p-xs text-ink-gray-6">
									<template v-for="(piece, index) in excerptPieces(hit.excerpt)" :key="index">
										<mark v-if="piece.match" class="rounded-[3px] bg-surface-gray-3 px-0.5 font-medium text-ink-gray-9">{{ piece.text }}</mark>
										<template v-else>{{ piece.text }}</template>
									</template>
								</span>
							</button>
						</div>
					</template>
					<p v-if="search.failed.value" class="px-2 py-2 text-p-sm text-ink-gray-6">Search did not work. Try again.</p>
					<div v-else-if="!search.searching.value && !search.hits.value.length" class="flex flex-col items-start gap-1 px-2 py-3 text-p-sm text-ink-gray-6">
						<span>No chats match.</span>
						<button type="button" class="text-xs font-medium text-ink-gray-7 underline underline-offset-2 hover:text-ink-gray-9" @click="clearOrCloseSearch">Clear search</button>
					</div>
				</div>
				<!-- A group that starts while the page is open (the first chat today) fades in. -->
				<TransitionGroup
					tag="div"
					class="flex flex-col gap-4 empty:hidden"
					enter-active-class="transition-opacity duration-200 ease-out-strong motion-reduce:transition-none"
					enter-from-class="opacity-0"
				>
					<div v-for="group in searching ? [] : groups" :key="group.label" class="space-y-0.5" data-slot="thread-group">
						<SidebarLabel class="[&_h3]:text-xs-medium [&_h3]:text-ink-gray-6">{{ group.label }}</SidebarLabel>
						<!-- A new or newly active chat slides in at the top; skip FLIP on large groups to avoid 200 layout reads per update. -->
						<component
							:is="group.threads.length <= FLIP_LIMIT ? TransitionGroup : 'div'"
							v-bind="group.threads.length <= FLIP_LIMIT ? GROUP_TRANSITION : undefined"
							class="relative space-y-0.5"
						>
							<SidebarItem
								v-for="thread in group.threads"
								:key="thread.id"
								class="menu-over-title !h-7 scroll-my-10 [@media(pointer:coarse)]:!h-11"
								:label="thread.title"
								:active="props.highlight && thread.id === current"
								@click="emit('select', thread.id)"
								@pointerenter="onRowActivate(thread.id)"
								@focusin="onRowActivate(thread.id)"
								@touchstart.passive="onRowActivate(thread.id)"
							>
								<!-- SidebarItem keeps an 8px gap for an icon; these rows have none, so the title takes it back
							     and starts on the sidebar's 16px edge with the search icon, the group label and the credits. -->
								<!-- A schedule's chat has a clock after its title, and a dot until it is opened (threads.ts marks it read). -->
								<span class="-ml-2 flex min-w-0 flex-1 items-center gap-1.5" data-slot="row-title">
									<!-- A run's date is what tells it from the other runs: it stays whole while the name truncates. -->
									<span class="flex min-w-0 text-sm leading-tighter" :class="{ 'font-medium text-ink-gray-9': thread.unread }">
										<span class="truncate">{{ runName(thread) }}</span>
										<span v-if="runDate(thread)" class="shrink-0 whitespace-pre">{{ runDate(thread) }}</span>
									</span>
									<span v-if="thread.scheduleId" class="lucide-calendar-clock size-3.5 shrink-0 text-ink-gray-4" role="img" aria-label="Scheduled" title="Scheduled" />
									<span v-if="thread.unread" class="size-1.5 shrink-0 rounded-full bg-surface-blue-7" role="img" aria-label="Unread" />
								</span>
								<template #suffix>
									<Dropdown v-if="isMenuMounted(thread.id)" :open="openMenuId === thread.id" :options="menu(thread)" align="end" @update:open="onMenuOpen(thread.id, $event)">
										<template #trigger>
											<button
												type="button"
												data-slot="row-menu-trigger"
												:class="[TRIGGER_CLASS, { 'opacity-100': props.highlight && thread.id === current }]"
												:aria-label="`Actions for ${thread.title}`"
											>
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
										:class="[TRIGGER_CLASS, { 'opacity-100': props.highlight && thread.id === current }]"
										:aria-label="`Actions for ${thread.title}`"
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
				<ThreadRowsSkeleton v-if="!listLoaded && !searching" />
			</div>
		</ScrollWrap>
	</nav>
</template>
