<script setup lang="ts">
import { Button, Checkbox, Combobox, Dialog, Dropdown, FormControl, toast } from "frappe-ui";
import { computed, h, ref, watch } from "vue";
import { plural } from "../../numbers";
import { admin, unwrap, workspaces, type TeamRole, type TeamSummary, type WorkspaceOption } from "../api";
import { credits } from "../lib/format";
import { settings } from "../store";

/** Invite people: adds them to the invite list, assigns optional teams and workspaces, and optionally emails them. */
const props = defineProps<{ taken: string[] }>();
const emit = defineEmits<{ invited: [] }>();
const open = defineModel<boolean>("open", { default: false });

type WorkspaceAccess = "ask" | "edit";
type SelectedTeam = { id: string; name: string; memberCount: number; role: TeamRole };
type SelectedWorkspace = { id: string; name: string; orgAccess: "none" | "ask"; access: WorkspaceAccess };

const TEAM_PREFIX = "team:";
const WORKSPACE_PREFIX = "workspace:";
const TEAM_ROLE_LABELS: Record<TeamRole, string> = { member: "Member", admin: "Team admin" };
const WORKSPACE_ACCESS_LABELS: Record<WorkspaceAccess, string> = { ask: "Can ask", edit: "Can edit" };

const emails = ref("");
const note = ref("");
const dailyCredits = ref("");
const sendEmail = ref(true);
const saving = ref(false);

const availableTeams = ref<TeamSummary[]>([]);
const availableWorkspaces = ref<WorkspaceOption[]>([]);
const loadingOptions = ref(false);
const optionsError = ref("");
const selectedTeams = ref<SelectedTeam[]>([]);
const selectedWorkspaces = ref<SelectedWorkspace[]>([]);
const picked = ref<string | null>(null);
const pickerQuery = ref("");

let optionsRequest = 0;

async function loadOptions() {
	const mine = ++optionsRequest;
	loadingOptions.value = true;
	optionsError.value = "";
	const [teamsResult, workspacesResult] = await Promise.allSettled([unwrap(admin.teams.$get()), unwrap(workspaces.$get())]);
	if (mine !== optionsRequest) return;
	if (teamsResult.status === "fulfilled") {
		availableTeams.value = teamsResult.value.teams.filter((team) => !team.archived).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
	}
	if (workspacesResult.status === "fulfilled") {
		availableWorkspaces.value = workspacesResult.value.workspaces
			.filter((workspace) => workspace.access === "owner" || workspace.access === "edit")
			.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
	}
	if (teamsResult.status === "rejected" || workspacesResult.status === "rejected") {
		optionsError.value = "Some teams or workspaces could not load.";
	}
	loadingOptions.value = false;
}

watch(
	open,
	(isOpen) => {
		if (isOpen) void loadOptions();
	},
	{ immediate: true },
);

const pickerOptions = computed(() => {
	const selectedTeamIds = new Set(selectedTeams.value.map((team) => team.id));
	const selectedWorkspaceIds = new Set(selectedWorkspaces.value.map((workspace) => workspace.id));
	const teams = availableTeams.value
		.filter((team) => !selectedTeamIds.has(team.id))
		.map((team) => ({
			label: team.name,
			value: TEAM_PREFIX + team.id,
			icon: "lucide-users",
			description: plural(team.memberCount, "member"),
		}));
	const ws = availableWorkspaces.value
		.filter((workspace) => !selectedWorkspaceIds.has(workspace.id))
		.map((workspace) => ({
			label: workspace.name,
			value: WORKSPACE_PREFIX + workspace.id,
			icon: "lucide-layers",
			description: workspace.orgAccess === "ask" ? "Org-wide" : "Private",
		}));
	return [
		{ group: "Teams", options: teams },
		{ group: "Workspaces", options: ws },
	].filter((group) => group.options.length > 0);
});

const pickerEmptyText = computed(() => {
	if (optionsError.value && !pickerOptions.value.length) return optionsError.value;
	if (pickerQuery.value.trim()) return "No matching teams or workspaces";
	return availableTeams.value.length || availableWorkspaces.value.length ? "Everything available is added" : "No teams or shareable workspaces yet";
});

watch(picked, (value) => {
	if (!value) return;
	if (value.startsWith(TEAM_PREFIX)) {
		const id = value.slice(TEAM_PREFIX.length);
		const found = availableTeams.value.find((team) => team.id === id);
		if (found && !selectedTeams.value.some((team) => team.id === id)) {
			selectedTeams.value.push({ id: found.id, name: found.name, memberCount: found.memberCount, role: "member" });
		}
	} else if (value.startsWith(WORKSPACE_PREFIX)) {
		const id = value.slice(WORKSPACE_PREFIX.length);
		const found = availableWorkspaces.value.find((workspace) => workspace.id === id);
		if (found && !selectedWorkspaces.value.some((workspace) => workspace.id === id)) {
			selectedWorkspaces.value.push({ id: found.id, name: found.name, orgAccess: found.orgAccess, access: "ask" });
		}
	}
	picked.value = null;
	pickerQuery.value = "";
});

// After a refusal the options load again: a picked team or workspace that is no longer one of them can only be removed.
const isAvailable = (option: { id: string }, options: { id: string }[]) => options.some(({ id }) => id === option.id);
const removeTeam = (id: string) => (selectedTeams.value = selectedTeams.value.filter((team) => team.id !== id));
const removeWorkspace = (id: string) => (selectedWorkspaces.value = selectedWorkspaces.value.filter((workspace) => workspace.id !== id));

const check = (on: boolean) => ({ suffix: () => (on ? h("span", { class: "lucide-check size-4 shrink-0 text-ink-gray-7" }) : null) });

function teamRoleMenu(team: SelectedTeam) {
	const option = (role: TeamRole, description: string) => ({
		label: TEAM_ROLE_LABELS[role],
		description,
		onClick: () => {
			team.role = role;
		},
		slots: check(team.role === role),
	});
	return [
		{ group: "Role", hideLabel: true, options: [option("member", "Uses workspaces shared with the team"), option("admin", "Also manages its people")] },
		{
			group: "Remove",
			hideLabel: true,
			options: [{ label: "Remove", theme: "red" as const, onClick: () => removeTeam(team.id) }],
		},
	];
}

function workspaceAccessMenu(workspace: SelectedWorkspace) {
	const option = (access: WorkspaceAccess, description: string) => ({
		label: WORKSPACE_ACCESS_LABELS[access],
		description,
		onClick: () => {
			workspace.access = access;
		},
		slots: check(workspace.access === access),
	});
	return [
		{ group: "Access", hideLabel: true, options: [option("ask", "Asks with its sources"), option("edit", "Also changes and shares it")] },
		{
			group: "Remove",
			hideLabel: true,
			options: [
				{
					label: "Remove",
					theme: "red" as const,
					onClick: () => removeWorkspace(workspace.id),
				},
			],
		},
	];
}

const parsed = computed(() => [
	...new Set(
		emails.value
			.split(/[\s,;]+/)
			.map((e) => e.trim().toLowerCase())
			.filter(Boolean),
	),
]);
const invalid = computed(() => parsed.value.filter((e) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)));
const already = computed(() => parsed.value.filter((e) => props.taken.includes(e)));
const emailError = computed(() => {
	if (invalid.value.length) return `Not an email address: ${invalid.value.join(", ")}`;
	if (already.value.length) return `Already invited: ${already.value.join(", ")}`;
	return "";
});
const creditsError = computed(() => {
	if (!dailyCredits.value) return "";
	const n = Number(dailyCredits.value);
	return Number.isInteger(n) && n >= 0 ? "" : "Enter a whole number, or leave it empty.";
});
const canInvite = computed(() => parsed.value.length > 0 && !emailError.value && !creditsError.value);

async function invite() {
	if (!canInvite.value) return;
	saving.value = true;
	try {
		const body = {
			emails: parsed.value,
			note: note.value.trim(),
			dailyCredits: dailyCredits.value ? Number(dailyCredits.value) : null,
			sendEmail: sendEmail.value,
			...(selectedTeams.value.length ? { teams: selectedTeams.value.map(({ id, role }) => ({ id, role })) } : {}),
			...(selectedWorkspaces.value.length ? { workspaces: selectedWorkspaces.value.map(({ id, access }) => ({ id, access })) } : {}),
		};
		const result = await unwrap(admin.invites.$post({ json: body }));
		toast.success(result.invited === 1 ? `Invited ${parsed.value[0]}` : `Invited ${result.invited} people`);
		if (result.notSent.length) toast.warning(`The email could not be sent to ${result.notSent.join(", ")}`);
		emails.value = "";
		note.value = "";
		dailyCredits.value = "";
		selectedTeams.value = [];
		selectedWorkspaces.value = [];
		open.value = false;
		emit("invited");
	} catch (e) {
		toast.error((e as Error).message);
		void loadOptions();
	} finally {
		saving.value = false;
	}
}
</script>

<template>
	<Dialog v-model:open="open" title="Invite people" size="lg">
		<div class="space-y-4">
			<FormControl v-model="emails" type="textarea" label="Emails" description="One per line, or with commas." :rows="4" :error="emailError" required />
			<FormControl v-model="note" label="Note" description="Shown in the users list." />
			<FormControl
				v-model="dailyCredits"
				type="number"
				label="Daily credits"
				:description="`Empty: the default, ${credits(settings.defaultDailyCredits)}.`"
				:error="creditsError"
			/>

			<div class="space-y-2">
				<div class="space-y-1">
					<label class="block text-xs text-ink-gray-6">Teams and workspaces</label>
					<Combobox
						v-model="picked"
						v-model:query="pickerQuery"
						class="w-full"
						:options="pickerOptions"
						:loading="loadingOptions && !pickerOptions.length"
						:empty-text="pickerEmptyText"
						placeholder="Add teams or workspaces"
						aria-label="Add teams or workspaces"
					/>
					<p class="text-xs text-ink-gray-5">
						{{ optionsError || "Optional. Applied when they first sign in." }}
					</p>
				</div>

				<ul
					v-if="selectedTeams.length || selectedWorkspaces.length"
					class="scroll-fade-y max-h-44 space-y-1 overflow-y-auto pt-1 [--scroll-fade-range:16px] [--scroll-fade-size:16px]"
					aria-label="Assigned teams and workspaces"
				>
					<li v-for="team in selectedTeams" :key="`team:${team.id}`" class="flex items-center gap-2.5 py-1 sm:h-8 sm:py-0" data-slot="invite-team">
						<span class="flex size-5 shrink-0 items-center justify-center rounded-full bg-surface-gray-2 text-ink-gray-6" aria-hidden="true">
							<span class="lucide-users size-3" />
						</span>
						<div class="min-w-0 flex-1 text-sm sm:flex sm:items-baseline sm:gap-1.5">
							<p class="truncate" :class="isAvailable(team, availableTeams) ? 'text-ink-gray-8' : 'text-ink-gray-6'">{{ team.name }}</p>
							<p v-if="isAvailable(team, availableTeams)" class="truncate text-xs text-ink-gray-6 sm:text-sm">Team</p>
							<p v-else class="truncate text-xs text-ink-red-6 sm:text-sm">Archived or deleted</p>
						</div>
						<Button
							v-if="!isAvailable(team, availableTeams)"
							variant="ghost"
							class="touch-target shrink-0 !text-ink-gray-6 sm:w-32 sm:!justify-start"
							:aria-label="`Remove ${team.name}`"
							@click="removeTeam(team.id)"
						>
							Remove
						</Button>
						<Dropdown v-else :options="teamRoleMenu(team)" align="end">
							<Button
								variant="ghost"
								class="touch-target shrink-0 sm:w-32 sm:!justify-between"
								icon-right="lucide-chevron-down"
								:aria-label="`Role in ${team.name}: ${TEAM_ROLE_LABELS[team.role]}`"
							>
								{{ TEAM_ROLE_LABELS[team.role] }}
							</Button>
						</Dropdown>
					</li>

					<li v-for="workspace in selectedWorkspaces" :key="`workspace:${workspace.id}`" class="flex items-center gap-2.5 py-1 sm:h-8 sm:py-0" data-slot="invite-workspace">
						<span class="flex size-5 shrink-0 items-center justify-center rounded-full bg-surface-gray-2 text-ink-gray-6" aria-hidden="true">
							<span class="lucide-layers size-3" />
						</span>
						<div class="min-w-0 flex-1 text-sm sm:flex sm:items-baseline sm:gap-1.5">
							<p class="truncate" :class="isAvailable(workspace, availableWorkspaces) ? 'text-ink-gray-8' : 'text-ink-gray-6'">{{ workspace.name }}</p>
							<p v-if="isAvailable(workspace, availableWorkspaces)" class="truncate text-xs text-ink-gray-6 sm:text-sm">
								{{ workspace.orgAccess === "ask" ? "Org-wide" : "Workspace" }}
							</p>
							<p v-else class="truncate text-xs text-ink-red-6 sm:text-sm">Can no longer be shared</p>
						</div>
						<Button
							v-if="!isAvailable(workspace, availableWorkspaces)"
							variant="ghost"
							class="touch-target shrink-0 !text-ink-gray-6 sm:w-32 sm:!justify-start"
							:aria-label="`Remove ${workspace.name}`"
							@click="removeWorkspace(workspace.id)"
						>
							Remove
						</Button>
						<Dropdown v-else :options="workspaceAccessMenu(workspace)" align="end">
							<Button
								variant="ghost"
								class="touch-target shrink-0 sm:w-32 sm:!justify-between"
								icon-right="lucide-chevron-down"
								:aria-label="`Access to ${workspace.name}: ${WORKSPACE_ACCESS_LABELS[workspace.access]}`"
							>
								{{ WORKSPACE_ACCESS_LABELS[workspace.access] }}
							</Button>
						</Dropdown>
					</li>
				</ul>
			</div>

			<Checkbox v-model="sendEmail" label="Email them that they can sign in" />
			<div class="flex justify-end gap-2 pt-2">
				<Button label="Cancel" @click="open = false" />
				<Button variant="solid" theme="gray" :label="parsed.length > 1 ? `Invite ${parsed.length} people` : 'Invite'" :loading="saving" :disabled="!canInvite" @click="invite" />
			</div>
		</div>
	</Dialog>
</template>
