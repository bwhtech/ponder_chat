<script setup lang="ts">
import { Avatar, Button } from "frappe-ui";
import { computed } from "vue";
import { displayName } from "../../shared/display-name";
import { me } from "../account";
import { count } from "../numbers";
import { canShare, type Member, type WorkspaceDetail, type WorkspaceTeam } from "./store";

/**
 * Who can use the workspace, on its page: everyone in the organisation first while it is open
 * to everyone, then its owner, whom to ask for changes, then each person and team with what they
 * can do. Whoever can share it sees every member and team; an archived team is greyed out. Anyone else sees the owner, themself if they were
 * added, and how many others there are: the server sends the members only to whoever can
 * change them. Share, in the page's header, changes them.
 */
const props = defineProps<{ detail: WorkspaceDetail }>();
const emit = defineEmits<{ share: [] }>();
const shareable = computed(() => canShare(props.detail));

type Row = { key: string; name: string; avatar: string; access: string; member?: boolean };
const ACCESS_LABELS = { ask: "Can ask", edit: "Can edit", owner: "Owner" } as const;

const myName = computed(() => (me.value ? displayName(me.value.user.name, me.value.user.email) : "You"));

const rows = computed<Row[]>(() => {
	const detail = props.detail;
	const owner = detail.access === "owner" ? you("owner") : person(detail.owner.id, detail.owner, "owner");
	if (detail.members) return [owner, ...detail.members.map((member: Member) => ({ ...person(member.id, member, member.access), member: true }))];
	// While it is open, a person who can only ask may not have been added: they are among "everyone".
	return detail.orgAccess !== "none" || detail.access === "none" ? [owner] : [owner, you(detail.access)];
});

const teams = computed(() =>
	(props.detail.teams ?? []).map((team: WorkspaceTeam) => ({
		key: team.id,
		name: team.archived ? `${team.name} (archived)` : team.name,
		access: ACCESS_LABELS[team.access],
		archived: team.archived,
	})),
);

/** Members a member can't see by name. */
const others = computed(() => {
	const detail = props.detail;
	if (detail.members) return 0;
	return detail.orgAccess !== "none" ? detail.memberCount : Math.max(0, detail.memberCount - 1);
});

function person(id: string, who: { name: string; email: string }, access: keyof typeof ACCESS_LABELS): Row {
	const name = displayName(who.name, who.email);
	return { key: id, name, avatar: name, access: ACCESS_LABELS[access] };
}

function you(access: keyof typeof ACCESS_LABELS): Row {
	return { key: "you", name: "You", avatar: myName.value, access: ACCESS_LABELS[access] };
}
</script>

<template>
	<section class="space-y-3" aria-labelledby="workspace-people-heading" data-slot="workspace-sharing">
		<div class="flex h-7 items-center justify-between gap-2">
			<h2 id="workspace-people-heading" class="text-base-semibold text-ink-gray-9">People</h2>
			<!-- On phones Share moves out of the header into ⋯, so surface it right on People. -->
			<Button v-if="shareable" variant="ghost" icon-left="lucide-share-2" label="Share" class="touch-target -mr-2 sm:hidden" @click="emit('share')" />
		</div>
		<ul>
			<li v-if="detail.orgAccess !== 'none'" class="flex h-8 items-center gap-2.5" data-slot="workspace-everyone">
				<span class="flex size-5 shrink-0 items-center justify-center rounded-full bg-surface-gray-2 text-ink-gray-6" aria-hidden="true"><span class="lucide-building-2 size-3" /></span>
				<span class="min-w-0 flex-1 truncate text-sm font-medium text-ink-gray-8" title="Everyone in the organisation">Everyone in the organisation</span>
				<span class="shrink-0 text-xs text-ink-gray-6">Can ask</span>
			</li>
			<li v-for="row in rows" :key="row.key" class="flex h-8 items-center gap-2.5" :data-slot="row.member ? 'workspace-member' : undefined">
				<Avatar :label="row.avatar" size="sm" class="shrink-0" />
				<span class="min-w-0 flex-1 truncate text-sm font-medium text-ink-gray-8" :title="row.name">{{ row.name }}</span>
				<span class="shrink-0 text-xs text-ink-gray-6">{{ row.access }}</span>
			</li>
			<li v-for="team in teams" :key="`team:${team.key}`" class="flex h-8 items-center gap-2.5" data-slot="workspace-team">
				<span
					class="flex size-5 shrink-0 items-center justify-center rounded-full bg-surface-gray-2"
					:class="team.archived ? 'text-ink-gray-4' : 'text-ink-gray-6'"
					aria-hidden="true"
					><span class="lucide-users size-3"
				/></span>
				<span class="min-w-0 flex-1 truncate text-sm font-medium" :class="team.archived ? 'text-ink-gray-6' : 'text-ink-gray-8'" :title="team.name">{{ team.name }}</span>
				<span class="shrink-0 text-xs text-ink-gray-6">{{ team.archived ? "No access" : team.access }}</span>
			</li>
			<li v-if="others" class="flex h-8 items-center gap-2.5">
				<span class="flex size-5 shrink-0 items-center justify-center rounded-full bg-surface-gray-2 text-ink-gray-6" aria-hidden="true"><span class="lucide-users size-3" /></span>
				<span class="min-w-0 flex-1 truncate text-sm text-ink-gray-6">{{ others === 1 ? "1 more person" : `${count(others)} more people` }}</span>
			</li>
		</ul>
	</section>
</template>
