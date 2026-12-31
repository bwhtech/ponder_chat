<script setup lang="ts">
import { Avatar, BottomSheet, Button, Popover } from "frappe-ui";
import { computed, ref } from "vue";
import { displayName } from "../../shared/display-name";
import { me } from "../account";
import { avatarTheme } from "../avatar-theme";
import { count } from "../numbers";
import { canShare, isShared, type Member, type WorkspaceDetail, type WorkspaceTeam } from "./store";

/**
 * Overlapping avatar group in the workspace header (WorkspaceHeading.vue) replacing the
 * standalone Share button and floating People card. Shows up to three people/teams/org badges,
 * a "+N" overflow pill, and a trailing dashed "+" circle for people who can share. Clicking
 * opens a Popover on desktop (or BottomSheet on phones) listing everyone with access and a
 * button to open ShareDialog.
 */
const props = defineProps<{ detail: WorkspaceDetail; phone?: boolean; disabled?: boolean }>();
const emit = defineEmits<{ share: [] }>();

type Entry =
	| { key: string; kind: "org"; name: string; access: string }
	| { key: string; kind: "person"; name: string; avatar: string; access: string; member?: boolean }
	| { key: string; kind: "team"; name: string; access: string; archived: boolean };

const ACCESS_LABELS = { ask: "Can ask", edit: "Can edit", owner: "Owner" } as const;
const MAX_VISIBLE_DESKTOP = 3;
const MAX_VISIBLE_PHONE = 2;

const open = ref(false);
const shareable = computed(() => canShare(props.detail));
const shared = computed(() => isShared(props.detail));
const myName = computed(() => (me.value ? displayName(me.value.user.name, me.value.user.email) : "You"));

const entries = computed<Entry[]>(() => {
	const detail = props.detail;
	const list: Entry[] = [];
	if (detail.orgAccess !== "none") {
		list.push({ key: "org", kind: "org", name: "Everyone in the organisation", access: "Can ask" });
	}
	const owner: Entry =
		detail.access === "owner"
			? { key: "you", kind: "person", name: "You", avatar: myName.value, access: ACCESS_LABELS.owner }
			: {
					key: detail.owner.id,
					kind: "person",
					name: displayName(detail.owner.name, detail.owner.email),
					avatar: displayName(detail.owner.name, detail.owner.email),
					access: ACCESS_LABELS.owner,
				};
	list.push(owner);
	if (detail.members) {
		for (const member of detail.members as Member[]) {
			const name = displayName(member.name, member.email);
			list.push({ key: member.id, kind: "person", name, avatar: name, access: ACCESS_LABELS[member.access], member: true });
		}
	} else if (detail.orgAccess === "none" && detail.access !== "none" && detail.access !== "owner") {
		list.push({ key: "you", kind: "person", name: "You", avatar: myName.value, access: ACCESS_LABELS[detail.access] });
	}
	for (const team of (detail.teams ?? []) as WorkspaceTeam[]) {
		list.push({
			key: `team:${team.id}`,
			kind: "team",
			name: team.archived ? `${team.name} (archived)` : team.name,
			access: team.archived ? "No access" : ACCESS_LABELS[team.access],
			archived: team.archived,
		});
	}
	return list;
});

/** Members a non-sharer cannot see by name. */
const others = computed(() => {
	const detail = props.detail;
	if (detail.members) return 0;
	return detail.orgAccess !== "none" ? detail.memberCount : Math.max(0, detail.memberCount - 1);
});

const maxVisible = computed(() => (props.phone ? MAX_VISIBLE_PHONE : MAX_VISIBLE_DESKTOP));
const visibleEntries = computed(() => entries.value.slice(0, maxVisible.value));
const extraCount = computed(() => Math.max(0, entries.value.length - maxVisible.value + others.value));
const totalCount = computed(() => entries.value.length + others.value);

const triggerLabel = computed(() => {
	if (!shared.value) return shareable.value ? "Private workspace — share" : "Private workspace";
	return `Shared with ${count(totalCount.value)}`;
});

let sharesOnceGone = false;
function openShare() {
	open.value = false;
	if (props.phone) sharesOnceGone = true;
	else emit("share");
}

/** The phone's sheet puts focus back on the page just after it has left. In an open Share, that would close its search, so Share opens after it. */
function onSheetGone() {
	if (!sharesOnceGone) return;
	sharesOnceGone = false;
	setTimeout(() => emit("share"));
}
</script>

<template>
	<Popover v-if="!phone" v-model:open="open" align="end" :offset="6">
		<template #trigger>
			<button
				type="button"
				class="group flex h-8 items-center rounded-full px-1 transition-colors duration-150 ease-out-strong can-hover:hover:bg-surface-gray-2 active:bg-surface-gray-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-outline-gray-3 disabled:pointer-events-none disabled:opacity-50"
				:aria-label="triggerLabel"
				:aria-expanded="open"
				:disabled="disabled"
				data-slot="workspace-people-trigger"
			>
				<span class="flex items-center -space-x-2">
					<template v-for="entry in visibleEntries" :key="entry.key">
						<span v-if="entry.kind === 'org'" class="inline-flex shrink-0 rounded-full bg-surface-base p-[2px]" :title="entry.name">
							<span class="flex size-6 items-center justify-center rounded-full bg-surface-gray-2 text-ink-gray-7">
								<span class="lucide-building-2 size-3" aria-hidden="true" />
							</span>
						</span>
						<span v-else-if="entry.kind === 'team'" class="inline-flex shrink-0 rounded-full bg-surface-base p-[2px]" :title="entry.name">
							<span class="flex size-6 items-center justify-center rounded-full bg-surface-gray-2 text-ink-gray-7">
								<span class="lucide-users size-3" aria-hidden="true" />
							</span>
						</span>
						<span v-else class="inline-flex shrink-0 rounded-full bg-surface-base p-[2px]" :title="entry.name">
							<Avatar :label="entry.avatar" :theme="avatarTheme(entry.avatar)" size="sm" />
						</span>
					</template>

					<span v-if="extraCount > 0" class="inline-flex shrink-0 rounded-full bg-surface-base p-[2px]">
						<span class="flex size-6 items-center justify-center rounded-full bg-surface-gray-2 text-2xs font-medium tabular-nums text-ink-gray-7"> +{{ extraCount }} </span>
					</span>

					<span v-if="shareable" class="inline-flex shrink-0 rounded-full bg-surface-base p-[2px]" aria-hidden="true" data-slot="workspace-people-add">
						<span
							class="flex size-6 items-center justify-center rounded-full border border-dashed border-outline-gray-3 bg-surface-base text-ink-gray-6 transition-colors group-hover:border-outline-gray-5 group-hover:bg-surface-gray-1 group-hover:text-ink-gray-9"
						>
							<span class="lucide-plus size-3" />
						</span>
					</span>
				</span>
			</button>
		</template>

		<div class="w-72 p-3" data-slot="workspace-sharing">
			<div class="pb-2.5">
				<p class="text-sm font-semibold text-ink-gray-9">{{ shared ? "Shared with" : "Private to you" }}</p>
				<p class="text-xs text-ink-gray-5">
					{{ shared ? `${count(totalCount)} ${totalCount === 1 ? "member" : "members & teams"}` : "Only you can see this workspace" }}
				</p>
			</div>

			<ul class="max-h-60 divide-y divide-outline-gray-1/70 overflow-y-auto border-t border-outline-gray-1 pt-1">
				<li
					v-for="entry in entries"
					:key="entry.key"
					class="flex items-center gap-2.5 py-2"
					:data-slot="entry.kind === 'org' ? 'workspace-everyone' : entry.kind === 'team' ? 'workspace-team' : entry.member ? 'workspace-member' : undefined"
				>
					<span v-if="entry.kind === 'org'" class="flex size-6 shrink-0 items-center justify-center rounded-full bg-surface-gray-2 text-ink-gray-6" aria-hidden="true">
						<span class="lucide-building-2 size-3.5" />
					</span>
					<span
						v-else-if="entry.kind === 'team'"
						class="flex size-6 shrink-0 items-center justify-center rounded-full bg-surface-gray-2"
						:class="entry.archived ? 'text-ink-gray-4' : 'text-ink-gray-6'"
						aria-hidden="true"
					>
						<span class="lucide-users size-3.5" />
					</span>
					<Avatar v-else :label="entry.avatar" :theme="avatarTheme(entry.avatar)" size="sm" class="shrink-0" />
					<span class="min-w-0 flex-1 truncate text-xs font-medium" :class="entry.kind === 'team' && entry.archived ? 'text-ink-gray-6' : 'text-ink-gray-8'" :title="entry.name">
						{{ entry.name }}
					</span>
					<span class="shrink-0 text-2xs text-ink-gray-6">{{ entry.access }}</span>
				</li>
				<li v-if="others" class="flex items-center gap-2.5 py-2">
					<span class="flex size-6 shrink-0 items-center justify-center rounded-full bg-surface-gray-2 text-ink-gray-6" aria-hidden="true">
						<span class="lucide-users size-3.5" />
					</span>
					<span class="min-w-0 flex-1 truncate text-xs text-ink-gray-6">{{ others === 1 ? "1 more person" : `${count(others)} more people` }}</span>
				</li>
			</ul>

			<div v-if="shareable" class="mt-2.5 border-t border-outline-gray-1 pt-2.5">
				<Button
					variant="solid"
					theme="gray"
					size="sm"
					icon-left="lucide-user-plus"
					:label="shared ? 'Manage sharing' : 'Share workspace'"
					class="w-full"
					data-slot="workspace-share-action"
					@click="openShare"
				/>
			</div>
		</div>
	</Popover>

	<template v-else>
		<button
			type="button"
			class="relative flex h-8 items-center rounded-full px-1 transition-colors duration-150 ease-out-strong after:absolute after:-inset-y-1.5 after:inset-x-0 after:content-[''] active:bg-surface-gray-2 disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none"
			:aria-label="triggerLabel"
			:disabled="disabled"
			data-slot="workspace-people-trigger"
			@click="open = true"
		>
			<span class="flex items-center -space-x-2">
				<template v-for="entry in visibleEntries" :key="entry.key">
					<span v-if="entry.kind === 'org'" class="inline-flex shrink-0 rounded-full bg-surface-base p-[2px]">
						<span class="flex size-6 items-center justify-center rounded-full bg-surface-gray-2 text-ink-gray-7">
							<span class="lucide-building-2 size-3" aria-hidden="true" />
						</span>
					</span>
					<span v-else-if="entry.kind === 'team'" class="inline-flex shrink-0 rounded-full bg-surface-base p-[2px]">
						<span class="flex size-6 items-center justify-center rounded-full bg-surface-gray-2 text-ink-gray-7">
							<span class="lucide-users size-3" aria-hidden="true" />
						</span>
					</span>
					<span v-else class="inline-flex shrink-0 rounded-full bg-surface-base p-[2px]">
						<Avatar :label="entry.avatar" :theme="avatarTheme(entry.avatar)" size="sm" />
					</span>
				</template>
				<span v-if="extraCount > 0" class="inline-flex shrink-0 rounded-full bg-surface-base p-[2px]" aria-hidden="true">
					<span class="flex size-6 items-center justify-center rounded-full bg-surface-gray-2 text-2xs font-medium tabular-nums text-ink-gray-7">+{{ extraCount }}</span>
				</span>
			</span>
		</button>

		<BottomSheet v-model:open="open" :title="shared ? 'Shared with' : 'Private to you'">
			<div class="space-y-3 px-3 pb-6" data-slot="workspace-sharing" @vue:unmounted="onSheetGone">
				<ul class="divide-y divide-outline-gray-1">
					<li v-for="entry in entries" :key="entry.key" class="flex h-11 items-center gap-2.5">
						<span v-if="entry.kind === 'org'" class="flex size-6 shrink-0 items-center justify-center rounded-full bg-surface-gray-2 text-ink-gray-6" aria-hidden="true">
							<span class="lucide-building-2 size-3.5" />
						</span>
						<span v-else-if="entry.kind === 'team'" class="flex size-6 shrink-0 items-center justify-center rounded-full bg-surface-gray-2 text-ink-gray-6" aria-hidden="true">
							<span class="lucide-users size-3.5" />
						</span>
						<Avatar v-else :label="entry.avatar" :theme="avatarTheme(entry.avatar)" size="sm" class="shrink-0" />
						<span class="min-w-0 flex-1 truncate text-sm font-medium" :class="entry.kind === 'team' && entry.archived ? 'text-ink-gray-6' : 'text-ink-gray-8'">
							{{ entry.name }}
						</span>
						<span class="shrink-0 text-xs text-ink-gray-6">{{ entry.access }}</span>
					</li>
					<li v-if="others" class="flex h-11 items-center gap-2.5">
						<span class="flex size-6 shrink-0 items-center justify-center rounded-full bg-surface-gray-2 text-ink-gray-6" aria-hidden="true">
							<span class="lucide-users size-3.5" />
						</span>
						<span class="min-w-0 flex-1 truncate text-sm text-ink-gray-6">{{ others === 1 ? "1 more person" : `${count(others)} more people` }}</span>
					</li>
				</ul>
				<Button
					v-if="shareable"
					variant="solid"
					theme="gray"
					icon-left="lucide-user-plus"
					:label="shared ? 'Manage sharing' : 'Share workspace'"
					class="w-full"
					data-slot="workspace-share-action"
					@click="openShare"
				/>
			</div>
		</BottomSheet>
	</template>
</template>
