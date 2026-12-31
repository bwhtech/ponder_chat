<script setup lang="ts">
import {
	Alert,
	Avatar,
	Badge,
	Breadcrumbs,
	Button,
	dialog,
	Dropdown,
	PageHeader,
	PageHeaderBackButton,
	PageHeaderMobile,
	Skeleton,
	TabButtons,
	TextInput,
	Tooltip,
	toast,
} from "frappe-ui";
import { List, ListCell, ListHeader, ListHeaderCell, ListRow, ListRows } from "frappe-ui/list";
import { computed, h, onBeforeUnmount, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { displayName } from "../../../shared/display-name";
import { teamRoleName } from "../../../shared/team-role";
import { fullDate, when } from "../../dates";
import EmptyState from "../../EmptyState.vue";
import { plural } from "../../numbers";
import { admin, ApiError, unwrap, type TeamDetail, type TeamInvite, type TeamMember, type TeamRole } from "../api";
import AddTeamPeopleDialog from "../components/AddTeamPeopleDialog.vue";
import ListSkeleton from "../components/ListSkeleton.vue";
import StatusBadge from "../components/StatusBadge.vue";
import TeamFormDialog from "../components/TeamFormDialog.vue";
import { teamActions } from "../lib/team-actions";
import { isMobile } from "../lib/viewport";
import { askViewer, scope, viewer } from "../store";

/**
 * One team (server/teams/Teams.ts): its name, description and summary, and a unified table
 * of its active members and pending invites. People are added or invited through
 * AddTeamPeopleDialog; roles change inline from each row. Each change answers with the team
 * as it is now.
 */
const props = defineProps<{ id: string }>();
const router = useRouter();

type PageState = { kind: "loading" } | { kind: "loaded"; team: TeamDetail } | { kind: "missing" } | { kind: "error"; message: string };
const state = ref<PageState>({ kind: "loading" });
const team = computed(() => (state.value.kind === "loaded" ? state.value.team : null));

const filter = ref("all");
const search = ref("");

// Declared before the watch below, which calls load() at once.
let asked = 0;

watch(
	() => props.id,
	() => {
		state.value = { kind: "loading" };
		filter.value = "all";
		search.value = "";
		void load();
	},
	{ immediate: true },
);

async function load() {
	const mine = ++asked;
	try {
		const data = await unwrap(admin.teams[":id"].$get({ param: { id: encodeURIComponent(props.id) } }));
		if (mine === asked) state.value = { kind: "loaded", team: data.team };
	} catch (e) {
		if (mine !== asked) return;
		if (e instanceof ApiError && e.status === 404) state.value = { kind: "missing" };
		else if (state.value.kind === "loaded") toast.error((e as Error).message);
		else state.value = { kind: "error", message: (e as Error).message };
	}
}

function retry() {
	state.value = { kind: "loading" };
	void load();
}

/**
 * Shows team `id` as a change left it, when the page still shows that team: an answer that
 * comes after a move to another team is dropped, as is a newer load in flight. Null: the
 * person removed or demoted themselves, so the team is no longer theirs to manage.
 */
function show(id: string, changed: TeamDetail | null) {
	if (!shows(id)) return;
	asked++;
	if (changed) state.value = { kind: "loaded", team: changed };
	else void leave(id);
}

// Their admin scope may have gone with the team: still an admin goes to Teams, otherwise the shell shows NoAccess.
async function leave(id: string) {
	await askViewer();
	if (scope.value && shows(id)) void router.push("/teams");
}

// Whether the page still shows team `id`: not after a move to another team or another page.
let left = false;
onBeforeUnmount(() => (left = true));
const shows = (id: string) => !left && id === props.id;

type TeamRow =
	| { key: string; kind: "member"; member: TeamMember; role: TeamRole; at: string; searchText: string }
	| { key: string; kind: "invite"; invite: TeamInvite; role: TeamRole; at: string; searchText: string };

const ROLE_LABELS: Record<TeamRole, string> = { member: "Member", admin: "Team admin" };

const nameOf = (person: { name: string; email: string }) => displayName(person.name, person.email);
const rowLabel = (row: TeamRow) => (row.kind === "member" ? nameOf(row.member) : row.invite.email);
const isYou = (person: { id: string }) => person.id === viewer.value?.user.id;
// A team admin who demotes or removes themselves can no longer manage the team. Org admins still can.
const losesTeam = (member: TeamMember) => isYou(member) && member.role === "admin" && !team.value?.canOrganise;
const param = (member: { id: string }) => ({ id: encodeURIComponent(props.id), userId: encodeURIComponent(member.id) });

const summary = computed(() => {
	const current = team.value;
	if (!current) return "";
	const admins = current.members.filter((member) => member.role === "admin").length;
	const parts = [plural(current.members.length, "member"), plural(admins, "team admin")];
	if (current.invites.length) parts.push(`${current.invites.length} invited`);
	if (current.grantCount) parts.push(plural(current.grantCount, "workspace"));
	parts.push(`Created ${when(current.createdAt)}`);
	return parts.join(" · ");
});

const allRows = computed<TeamRow[]>(() => {
	const current = team.value;
	if (!current) return [];
	const members: TeamRow[] = current.members.map((member) => ({
		key: `m:${member.id}`,
		kind: "member",
		member,
		role: member.role,
		at: member.addedAt,
		searchText: `${nameOf(member)} ${member.email}`.toLowerCase(),
	}));
	const invites: TeamRow[] = current.invites.map((invite) => ({
		key: `i:${invite.email}`,
		kind: "invite",
		invite,
		role: invite.role,
		at: invite.createdAt,
		searchText: `${invite.email} ${invite.invitedBy}`.toLowerCase(),
	}));
	return [...members, ...invites];
});

const filterTests: Record<string, (row: TeamRow) => boolean> = {
	all: () => true,
	admins: (row) => row.role === "admin",
	invited: (row) => row.kind === "invite",
};
const filters = [
	{ label: "All", value: "all" },
	{ label: "Team admins", value: "admins" },
	{ label: "Invited", value: "invited" },
];
const filterCount = (value: string | number | undefined) => (team.value ? allRows.value.filter(filterTests[String(value)]!).length : null);

const rows = computed(() => {
	const query = search.value.trim().toLowerCase();
	return allRows.value.filter(filterTests[filter.value]!).filter((row) => !query || row.searchText.includes(query));
});

const emptyText = computed(() => {
	if (search.value.trim()) return { title: "No one matches", body: "Try a name or an email." };
	if (filter.value === "invited") return { title: "No pending invites", body: "Everyone invited to this team has signed in." };
	if (filter.value === "admins") return { title: "No team admins", body: "Make a member a team admin so they can manage this team." };
	return { title: "No one in this team", body: "Add people to give them access to workspaces shared with this team." };
});

async function setRole(person: { id: string; name: string; email: string }, role: TeamRole) {
	const id = props.id;
	try {
		show(id, (await unwrap(admin.teams[":id"].members[":userId"].$put({ param: param(person), json: { role } }))).team);
		const as = teamRoleName(role);
		toast.success(isYou(person) ? `You are now ${as}` : `${nameOf(person)} is now ${as}`);
	} catch (e) {
		toast.error((e as Error).message);
	}
}

async function setInviteRole(invite: TeamInvite, role: TeamRole) {
	const id = props.id;
	try {
		const answer = await unwrap(admin.teams[":id"].invites.$post({ param: { id: encodeURIComponent(id) }, json: { email: invite.email, role } }));
		show(id, answer.team);
		toast.success(`${invite.email} is now ${teamRoleName(role)}`);
	} catch (e) {
		toast.error((e as Error).message);
	}
}

async function remove(member: TeamMember) {
	const id = props.id;
	try {
		show(id, (await unwrap(admin.teams[":id"].members[":userId"].$delete({ param: param(member) }))).team);
		toast.success(isYou(member) ? "You left the team" : `Removed ${nameOf(member)} from the team`);
	} catch (e) {
		toast.error((e as Error).message);
	}
}

async function cancelInvite(invite: TeamInvite) {
	const id = props.id;
	try {
		show(id, (await unwrap(admin.teams[":id"].invites[":email"].$delete({ param: { id: encodeURIComponent(id), email: encodeURIComponent(invite.email) } }))).team);
		toast.success(`Cancelled the invite for ${invite.email}`);
	} catch (e) {
		toast.error((e as Error).message);
	}
}

function demoteYourself(member: TeamMember, name: string) {
	dialog.confirm({
		title: `Make yourself a member of ${name}?`,
		message: "You stay in the team, but can no longer manage it here. Another team admin or an org admin can make you a team admin again.",
		confirmLabel: "Make member",
		onConfirm: () => setRole(member, "member"),
	});
}

function leaveTeam(member: TeamMember, name: string) {
	dialog.danger({
		title: `Leave ${name}?`,
		message: "You can no longer manage it here. Another team admin or an org admin can add you again.",
		confirmLabel: "Leave team",
		onConfirm: () => remove(member),
	});
}

function chooseRole(row: TeamRow, role: TeamRole, teamName: string) {
	if (role === row.role) return;
	if (row.kind === "invite") {
		void setInviteRole(row.invite, role);
		return;
	}
	if (role === "member" && losesTeam(row.member)) demoteYourself(row.member, teamName);
	else void setRole(row.member, role);
}

const check = (on: boolean) => ({ suffix: () => (on ? h("span", { class: "lucide-check size-4 shrink-0 text-ink-gray-7" }) : null) });

function roleMenu(row: TeamRow, teamName: string) {
	const option = (role: TeamRole, description: string) => ({
		label: ROLE_LABELS[role],
		description,
		onClick: () => chooseRole(row, role, teamName),
		slots: check(row.role === role),
	});
	return [option("member", "Uses workspaces shared with the team"), option("admin", "Also manages its people")];
}

function desktopRowActions(row: TeamRow, current: TeamDetail) {
	if (row.kind === "invite") {
		return current.canChangePeople ? [{ label: "Cancel invite", icon: "lucide-mail-x", theme: "red" as const, onClick: () => void cancelInvite(row.invite) }] : [];
	}
	return [
		...(current.canOrganise ? [{ label: "Open profile", icon: "lucide-user", onClick: () => void router.push(`/people/${encodeURIComponent(row.member.id)}`) }] : []),
		...(current.canChangePeople
			? [
					{
						label: "Remove from team",
						icon: "lucide-user-round-minus",
						theme: "red" as const,
						onClick: () => (losesTeam(row.member) ? leaveTeam(row.member, current.name) : void remove(row.member)),
					},
				]
			: []),
	];
}

function mobileRowActions(row: TeamRow, current: TeamDetail) {
	if (row.kind === "invite") {
		if (!current.canChangePeople) return [];
		return [
			row.role === "admin"
				? { label: "Make member", icon: "lucide-user-round", onClick: () => void setInviteRole(row.invite, "member") }
				: { label: "Make team admin", icon: "lucide-shield-check", onClick: () => void setInviteRole(row.invite, "admin") },
			{ label: "Cancel invite", icon: "lucide-mail-x", theme: "red" as const, onClick: () => void cancelInvite(row.invite) },
		];
	}
	return [
		...(current.canOrganise ? [{ label: "Open profile", icon: "lucide-user", onClick: () => void router.push(`/people/${encodeURIComponent(row.member.id)}`) }] : []),
		...(current.canChangePeople
			? [
					row.role === "admin"
						? { label: "Make member", icon: "lucide-user-round", onClick: () => chooseRole(row, "member", current.name) }
						: { label: "Make team admin", icon: "lucide-shield-check", onClick: () => chooseRole(row, "admin", current.name) },
					{
						label: "Remove from team",
						icon: "lucide-user-round-minus",
						theme: "red" as const,
						onClick: () => (losesTeam(row.member) ? leaveTeam(row.member, current.name) : void remove(row.member)),
					},
				]
			: []),
	];
}

const editing = ref(false);
const adding = ref(false);

// Org admins: archive and restore, and delete an archived team (team-actions.ts).
const organise = computed(() => {
	const shown = team.value;
	if (!shown) return [];
	return teamActions(shown, {
		shown: (changed) => show(changed.id, changed),
		// A delete that answers after a move elsewhere leaves that page alone.
		deleted: () => {
			if (shows(shown.id)) void router.push("/teams");
		},
	});
});
const canEdit = computed(() => Boolean(team.value?.canOrganise && !team.value.archived));
// Archived teams promote Restore as the single primary button; destructive/rare actions stay in the overflow menu.
const primaryOrganise = computed(() => (team.value?.archived ? (organise.value.find((action) => action.theme !== "red") ?? null) : null));
const overflowOrganise = computed(() => (primaryOrganise.value ? organise.value.filter((action) => action !== primaryOrganise.value) : organise.value));
const mobileActions = computed(() => [...(canEdit.value ? [{ label: "Edit team", icon: "lucide-pencil", onClick: () => (editing.value = true) }] : []), ...organise.value]);
</script>

<template>
	<template v-if="team">
		<PageHeaderMobile v-if="isMobile" :title="team.name">
			<template #prefix><PageHeaderBackButton :fallback-route="{ path: '/teams' }" /></template>
			<template #suffix>
				<div class="flex items-center gap-0.5">
					<Button v-if="team.canChangePeople" variant="ghost" icon="lucide-user-plus" aria-label="Add people" @click="adding = true" />
					<Dropdown v-if="mobileActions.length" :options="mobileActions" align="end">
						<Button variant="ghost" icon="lucide-ellipsis" aria-label="Team actions" />
					</Dropdown>
				</div>
			</template>
		</PageHeaderMobile>
		<PageHeader v-else>
			<div class="mx-auto flex w-full max-w-[61.5rem] items-center gap-2">
				<Breadcrumbs class="-ml-0.5" :items="[{ label: 'Teams', route: '/teams' }, { label: team.name }]" />
				<div class="ml-auto flex items-center gap-2">
					<Button v-if="canEdit" label="Edit" icon-left="lucide-pencil" @click="editing = true" />
					<Dropdown v-if="overflowOrganise.length" :options="overflowOrganise" align="end">
						<Button icon="lucide-ellipsis" aria-label="More actions" />
					</Dropdown>
					<Button v-if="team.canChangePeople" variant="solid" theme="gray" icon-left="lucide-user-plus" label="Add people" @click="adding = true" />
					<Button v-else-if="primaryOrganise" variant="solid" theme="gray" :icon-left="primaryOrganise.icon" :label="primaryOrganise.label" @click="primaryOrganise.onClick" />
				</div>
			</div>
		</PageHeader>

		<div class="mx-auto w-full max-w-5xl space-y-6 px-3 pb-16 pt-4 sm:px-5 md:pt-6">
			<div class="flex items-start gap-3">
				<span
					class="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-4 border border-outline-gray-1 bg-surface-gray-2 text-ink-gray-6 md:size-11"
					aria-hidden="true"
				>
					<span class="lucide-users-round size-5" />
				</span>
				<div class="min-w-0 flex-1 space-y-1">
					<div class="flex flex-wrap items-center gap-x-2 gap-y-1">
						<h1 class="min-w-0 break-words text-xl-semibold text-ink-gray-9 md:text-2xl-semibold">{{ team.name }}</h1>
						<Badge v-if="team.archived" label="Archived" variant="subtle" />
					</div>
					<p v-if="team.description" class="max-w-2xl whitespace-pre-line break-words text-p-base text-ink-gray-6">{{ team.description }}</p>
					<p class="text-sm tabular-nums text-ink-gray-6">{{ summary }}</p>
				</div>
			</div>

			<Alert
				v-if="team.archived"
				theme="amber"
				title="Archived"
				description="Its workspace grants give no access, and no one can change its people or invites. Restore it to change it."
			/>

			<section aria-label="People">
				<div v-if="allRows.length" class="flex flex-col gap-2 pb-3 sm:flex-row sm:items-center">
					<TextInput v-model="search" type="search" placeholder="Search" aria-label="Search people" class="w-full sm:order-2 sm:ml-auto sm:w-60">
						<template #prefix>
							<span class="lucide-search size-4 text-ink-gray-5" aria-hidden="true" />
						</template>
					</TextInput>
					<div class="-mx-3 overflow-x-auto px-3 sm:order-1 sm:mx-0 sm:px-0">
						<TabButtons v-model="filter" :options="filters" class="w-max [&_[data-state=inactive]]:text-ink-gray-6">
							<template #suffix="{ button }">
								<span v-if="filterCount(button.value) != null" class="tabular-nums text-ink-gray-5">{{ filterCount(button.value) }}</span>
							</template>
						</TabButtons>
					</div>
				</div>

				<!-- Phone: one person or invite per row, with role and remove actions in the row menu. -->
				<List v-if="isMobile && rows.length" class="-mx-3 list-row-px-3">
					<ListRows :items="rows" row-key="key" v-slot="{ item }">
						<ListRow class="py-3" :data-member="item.kind === 'member' ? item.member.email : undefined" :data-invite="item.kind === 'invite' ? item.invite.email : undefined">
							<ListCell class="self-start pt-0.5"><Avatar :label="rowLabel(item)" size="lg" /></ListCell>
							<ListCell class="flex-col items-stretch gap-0.5">
								<div class="flex flex-wrap items-center gap-1.5">
									<RouterLink v-if="item.kind === 'member' && team.canOrganise" :to="`/people/${encodeURIComponent(item.member.id)}`" class="truncate text-base text-ink-gray-8">
										{{ rowLabel(item) }}
									</RouterLink>
									<span v-else class="truncate text-base text-ink-gray-8">{{ rowLabel(item) }}</span>
									<Badge v-if="item.role === 'admin'" label="Team admin" variant="outline" size="sm" />
									<Badge v-if="item.kind === 'invite'" label="Invited" theme="blue" variant="subtle" size="sm" />
								</div>
								<span class="truncate text-sm text-ink-gray-6">
									{{ item.kind === "member" ? item.member.email : `Invited by ${item.invite.invitedBy}` }}
								</span>
								<span class="truncate text-sm text-ink-gray-6">
									{{ item.kind === "member" ? `Added ${when(item.at)}` : `Invited ${when(item.at)}` }}
								</span>
							</ListCell>
							<ListCell v-if="mobileRowActions(item, team).length" class="self-start">
								<Dropdown :options="mobileRowActions(item, team)" align="end">
									<Button variant="ghost" icon="lucide-ellipsis" class="touch-target" :aria-label="`Actions for ${rowLabel(item)}`" />
								</Dropdown>
							</ListCell>
						</ListRow>
					</ListRows>
				</List>

				<!-- Desktop: a unified table matching Users and Teams, with inline role switching. -->
				<div v-else-if="!isMobile && rows.length" class="scroll-fade-x scrollbar-thin -mx-3 overflow-x-auto [--scroll-fade-range:24px] [--scroll-fade-size:24px]">
					<List :columns="['minmax(14rem,1fr)', '6.5rem', '9.5rem', '8rem', '2.5rem']" :row-height="60" class="min-w-[42rem] list-row-px-3">
						<ListHeader>
							<ListHeaderCell>Person</ListHeaderCell>
							<ListHeaderCell>Status</ListHeaderCell>
							<ListHeaderCell>Role</ListHeaderCell>
							<ListHeaderCell class="justify-end">Added</ListHeaderCell>
							<ListHeaderCell />
						</ListHeader>
						<ListRows :items="rows" row-key="key" v-slot="{ item }">
							<ListRow
								class="rounded-4 hover:bg-surface-gray-2"
								:data-member="item.kind === 'member' ? item.member.email : undefined"
								:data-invite="item.kind === 'invite' ? item.invite.email : undefined"
							>
								<ListCell class="gap-3">
									<Avatar :label="rowLabel(item)" size="md" />
									<div class="min-w-0">
										<RouterLink
											v-if="item.kind === 'member' && team.canOrganise"
											:to="`/people/${encodeURIComponent(item.member.id)}`"
											class="block truncate text-base text-ink-gray-8 hover:underline"
										>
											{{ rowLabel(item) }}
										</RouterLink>
										<p v-else class="truncate text-base text-ink-gray-8">{{ rowLabel(item) }}</p>
										<p class="truncate text-sm text-ink-gray-6">
											{{ item.kind === "member" ? item.member.email : `Invited by ${item.invite.invitedBy}` }}
										</p>
									</div>
								</ListCell>
								<ListCell>
									<StatusBadge :status="item.kind === 'invite' ? 'invited' : 'active'" />
								</ListCell>
								<ListCell>
									<Dropdown v-if="team.canChangePeople" :options="roleMenu(item, team.name)" align="start">
										<Button
											variant="ghost"
											class="touch-target -ml-2 !justify-between"
											icon-right="lucide-chevron-down"
											:aria-label="`Role for ${rowLabel(item)}: ${ROLE_LABELS[item.role]}`"
										>
											{{ ROLE_LABELS[item.role] }}
										</Button>
									</Dropdown>
									<span v-else class="text-sm text-ink-gray-7">{{ ROLE_LABELS[item.role] }}</span>
								</ListCell>
								<ListCell class="justify-end text-sm text-ink-gray-6">
									<Tooltip :text="fullDate(item.at)">
										<span>{{ when(item.at) }}</span>
									</Tooltip>
								</ListCell>
								<ListCell class="justify-end">
									<Dropdown v-if="desktopRowActions(item, team).length" :options="desktopRowActions(item, team)" align="end">
										<Button variant="ghost" icon="lucide-ellipsis" class="touch-target" :aria-label="`Actions for ${rowLabel(item)}`" />
									</Dropdown>
								</ListCell>
							</ListRow>
						</ListRows>
					</List>
				</div>

				<EmptyState v-else icon="lucide-users-round" :title="emptyText.title" :body="emptyText.body" />
			</section>
		</div>

		<TeamFormDialog v-model:open="editing" :team="team" @saved="(saved) => show(saved.id, saved)" />
		<AddTeamPeopleDialog v-if="team.canChangePeople" v-model:open="adding" :team="team" @updated="(changed) => show(props.id, changed)" />
	</template>

	<!-- Missing, error and loading keep the page's own frame. -->
	<template v-else>
		<PageHeaderMobile v-if="isMobile" :title="state.kind === 'missing' ? 'Not found' : state.kind === 'error' ? 'Could not load' : ''">
			<template #prefix><PageHeaderBackButton :fallback-route="{ path: '/teams' }" /></template>
		</PageHeaderMobile>
		<PageHeader v-else>
			<div class="mx-auto flex w-full max-w-[61.5rem] items-center gap-2">
				<!-- Loading: "Teams" stays a parent link, and a bar stands where the name lands. Same classes as frappe-ui's Breadcrumbs. -->
				<nav v-if="state.kind === 'loading'" aria-label="Breadcrumb" class="-ml-0.5 flex items-center leading-tighter">
					<RouterLink to="/teams" class="rounded-4 px-0.5 py-1 text-lg-medium leading-tighter text-ink-gray-5 hover:text-ink-gray-7">Teams</RouterLink>
					<span class="mx-0.5 text-base text-ink-gray-4" aria-hidden="true">/</span>
					<span class="flex px-0.5 py-1"><Skeleton class="h-3.5 w-16 rounded-4" /></span>
				</nav>
				<Breadcrumbs v-else class="-ml-0.5" :items="[{ label: 'Teams', route: '/teams' }, { label: state.kind === 'missing' ? 'Not found' : 'Could not load' }]" />
			</div>
		</PageHeader>

		<div v-if="state.kind === 'missing' || state.kind === 'error'" class="mx-auto w-full max-w-5xl px-3 pt-4 sm:px-5 md:pt-6">
			<EmptyState v-if="state.kind === 'missing'" icon="lucide-users-round" title="No such team" body="It may have been deleted.">
				<Button label="All teams" route="/teams" />
			</EmptyState>
			<EmptyState v-else icon="lucide-circle-alert" title="This team could not load" :body="state.message" alert>
				<Button label="Try again" @click="retry" />
			</EmptyState>
		</div>
		<div v-else class="mx-auto w-full max-w-5xl space-y-6 px-3 pb-16 pt-4 sm:px-5 md:pt-6" aria-busy="true" aria-label="Loading this team">
			<div class="flex items-start gap-3">
				<span
					class="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-4 border border-outline-gray-1 bg-surface-gray-2 text-ink-gray-6 md:size-11"
					aria-hidden="true"
				>
					<span class="lucide-users-round size-5" />
				</span>
				<div class="min-w-0 flex-1 space-y-1">
					<div class="flex h-[1lh] items-center text-xl-semibold md:text-2xl-semibold"><Skeleton class="h-5 w-40 max-w-full rounded-4" /></div>
					<!-- Most teams have a description: a line stands for it. -->
					<div class="flex h-[1lh] items-center text-p-base"><Skeleton class="h-3.5 w-72 max-w-full rounded-4" /></div>
					<div class="flex h-[1lh] items-center text-sm"><Skeleton class="h-3 w-48 rounded-4" /></div>
				</div>
			</div>

			<section aria-label="People">
				<div class="flex flex-col gap-2 pb-3 sm:flex-row sm:items-center">
					<TextInput model-value="" type="search" placeholder="Search" aria-label="Search people" disabled class="w-full sm:order-2 sm:ml-auto sm:w-60">
						<template #prefix>
							<span class="lucide-search size-4 text-ink-gray-5" aria-hidden="true" />
						</template>
					</TextInput>
					<div class="-mx-3 overflow-x-auto px-3 sm:order-1 sm:mx-0 sm:px-0">
						<TabButtons model-value="all" :options="filters" class="w-max [&_[data-state=inactive]]:text-ink-gray-6" />
					</div>
				</div>

				<div v-if="!isMobile" class="scroll-fade-x scrollbar-thin -mx-3 overflow-x-auto [--scroll-fade-range:24px] [--scroll-fade-size:24px]">
					<List :columns="['minmax(14rem,1fr)', '6.5rem', '9.5rem', '8rem', '2.5rem']" :row-height="60" class="min-w-[42rem] list-row-px-3">
						<ListHeader>
							<ListHeaderCell>Person</ListHeaderCell>
							<ListHeaderCell>Status</ListHeaderCell>
							<ListHeaderCell>Role</ListHeaderCell>
							<ListHeaderCell class="justify-end">Added</ListHeaderCell>
							<ListHeaderCell />
						</ListHeader>
					</List>
				</div>
				<ListSkeleton :rows="3" :avatar="isMobile ? 'lg' : 'md'" two-lines label="Loading people" />
			</section>
		</div>
	</template>
</template>
