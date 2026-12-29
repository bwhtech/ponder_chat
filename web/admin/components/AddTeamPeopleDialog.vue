<script setup lang="ts">
import { Avatar, Badge, Button, Combobox, Dialog, Dropdown, debounce, toast } from "frappe-ui";
import { computed, h, onUnmounted, ref, watch } from "vue";
import { displayName } from "../../../shared/display-name";
import { teamRoleName } from "../../../shared/team-role";
import { client } from "../../api";
import { plural } from "../../numbers";
import { admin, unwrap, type PersonFound, type TeamDetail, type TeamRole } from "../api";

/**
 * Adds existing accounts and invites new emails to a team in one unified flow. Searching
 * finds existing people (GET /api/people); typing any email that has no match offers to
 * add or invite it directly. Multiple people can be staged with individual roles before
 * applying.
 */
const props = defineProps<{ team: TeamDetail }>();
const emit = defineEmits<{ updated: [team: TeamDetail | null] }>();
const open = defineModel<boolean>("open", { default: false });

type StagedEntry =
	{ key: string; kind: "person"; person: PersonFound; role: TeamRole; error: string } | { key: string; kind: "email"; email: string; role: TeamRole; error: string };

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const ROLE_LABELS: Record<TeamRole, string> = { member: "Member", admin: "Team admin" };

const query = ref("");
const results = ref<readonly PersonFound[]>([]);
const searching = ref(false);
const searchError = ref("");
const picked = ref<string | null>(null);
const staged = ref<StagedEntry[]>([]);
const saving = ref(false);

let asked = 0;
const searchSoon = debounce((text: string) => void search(text), 150);
onUnmounted(() => searchSoon.cancel());

watch(
	open,
	(isOpen) => {
		if (!isOpen) return;
		query.value = "";
		picked.value = null;
		staged.value = [];
		searchError.value = "";
		saving.value = false;
		void search("");
	},
	{ immediate: true },
);

watch(query, (text) => searchSoon(text));

async function search(text: string) {
	const mine = ++asked;
	searching.value = true;
	try {
		const found = (await unwrap(client.api.people.$get({ query: { q: text.trim() } }), "People could not load.")).people;
		if (mine === asked) [results.value, searchError.value] = [found, ""];
	} catch (error) {
		if (mine === asked) searchError.value = (error as Error).message;
	} finally {
		if (mine === asked) searching.value = false;
	}
}

const memberIds = computed(() => new Set(props.team.members.map((member) => member.id)));
const memberEmails = computed(() => new Set(props.team.members.map((member) => member.email.toLowerCase())));
const inviteEmails = computed(() => new Set(props.team.invites.map((invite) => invite.email.toLowerCase())));
const stagedIds = computed(() => new Set(staged.value.flatMap((entry) => (entry.kind === "person" ? [entry.person.id] : []))));
const stagedEmails = computed(() => new Set(staged.value.map((entry) => (entry.kind === "person" ? entry.person.email : entry.email).toLowerCase())));

const nameOf = (person: { name: string; email: string }) => displayName(person.name, person.email);
const entryLabel = (entry: StagedEntry) => (entry.kind === "person" ? nameOf(entry.person) : entry.email);

const availablePeople = computed(() =>
	results.value.filter((person) => !memberIds.value.has(person.id) && !stagedIds.value.has(person.id) && !stagedEmails.value.has(person.email.toLowerCase())),
);

/** Valid emails typed or pasted into the search input that are not already handled. */
const typedEmails = computed(() => {
	const tokens = [
		...new Set(
			query.value
				.split(/[\s,;]+/)
				.map((part) => part.trim().toLowerCase())
				.filter(Boolean),
		),
	];
	if (!tokens.length || !tokens.every((token) => EMAIL_RE.test(token))) return [];
	return tokens;
});

const visibleEmails = computed(() => new Set(availablePeople.value.map((person) => person.email.toLowerCase())));

const actionableTypedEmails = computed(() =>
	typedEmails.value.filter((email) => !memberEmails.value.has(email) && !inviteEmails.value.has(email) && !stagedEmails.value.has(email) && !visibleEmails.value.has(email)),
);

function stagePerson(person: PersonFound) {
	if (memberIds.value.has(person.id) || stagedIds.value.has(person.id)) return;
	staged.value.push({ key: `p:${person.id}`, kind: "person", person, role: "member", error: "" });
}

function stageTypedEmails() {
	for (const email of typedEmails.value) {
		if (memberEmails.value.has(email) || inviteEmails.value.has(email) || stagedEmails.value.has(email)) continue;
		const matched = availablePeople.value.find((person) => person.email.toLowerCase() === email);
		if (matched) stagePerson(matched);
		else staged.value.push({ key: `e:${email}`, kind: "email", email, role: "member", error: "" });
	}
	query.value = "";
}

const options = computed(() => {
	const people = availablePeople.value.map((person) => ({
		label: nameOf(person),
		value: person.id,
		description: person.email,
	}));
	const custom = actionableTypedEmails.value.length
		? [
				{
					type: "custom" as const,
					key: "add-typed-emails",
					label: actionableTypedEmails.value.length === 1 ? `Invite ${actionableTypedEmails.value[0]}` : `Add ${actionableTypedEmails.value.length} emails`,
					icon: "lucide-mail-plus",
					description:
						actionableTypedEmails.value.length === 1
							? "Joins the team on first sign-in if they have no account"
							: actionableTypedEmails.value.slice(0, 2).join(", ") + (actionableTypedEmails.value.length > 2 ? ` +${actionableTypedEmails.value.length - 2}` : ""),
					onClick: () => stageTypedEmails(),
				},
			]
		: [];
	return [...people, ...custom];
});

const emptyText = computed(() => {
	if (searchError.value) return searchError.value;
	if (typedEmails.value.length === 1) {
		const email = typedEmails.value[0]!;
		if (memberEmails.value.has(email)) return `${email} is already in this team`;
		if (inviteEmails.value.has(email)) return `${email} is already invited`;
		if (stagedEmails.value.has(email)) return `${email} is already in the list below`;
	}
	return query.value.trim() ? "Nobody matches. Type a full email to invite them." : "Nobody else to add";
});

watch(picked, (id) => {
	if (!id) return;
	const person = availablePeople.value.find((each) => each.id === id);
	if (person) stagePerson(person);
	picked.value = null;
	query.value = "";
});

function onOpen(isOpen: boolean) {
	if (!isOpen) return;
	if (!query.value.trim()) void search("");
}

const check = (on: boolean) => ({ suffix: () => (on ? h("span", { class: "lucide-check size-4 shrink-0 text-ink-gray-7" }) : null) });

function roleMenu(entry: StagedEntry) {
	const option = (role: TeamRole, description: string) => ({
		label: ROLE_LABELS[role],
		description,
		onClick: () => {
			entry.role = role;
		},
		slots: check(entry.role === role),
	});
	return [
		{ group: "Role", hideLabel: true, options: [option("member", "Uses workspaces shared with the team"), option("admin", "Also manages its people")] },
		{
			group: "Remove",
			hideLabel: true,
			options: [{ label: "Remove", theme: "red" as const, onClick: () => (staged.value = staged.value.filter((item) => item.key !== entry.key)) }],
		},
	];
}

const pendingCount = computed(() => staged.value.length + actionableTypedEmails.value.length);
const canSubmit = computed(() => pendingCount.value > 0 && !saving.value);
const submitLabel = computed(() => (pendingCount.value > 1 ? `Add ${pendingCount.value} people` : "Add"));

async function submit() {
	if (!canSubmit.value) return;
	if (actionableTypedEmails.value.length) stageTypedEmails();
	if (!staged.value.length) return;

	saving.value = true;
	const id = props.team.id;
	const queue = [...staged.value];
	const remaining: StagedEntry[] = [];
	let latest: TeamDetail | null | undefined;
	let addedCount = 0;
	let invitedCount = 0;
	let singleSuccess = "";
	let firstError = "";

	for (const entry of queue) {
		entry.error = "";
		try {
			if (entry.kind === "person") {
				const answer = await unwrap(
					admin.teams[":id"].members[":userId"].$put({ param: { id: encodeURIComponent(id), userId: encodeURIComponent(entry.person.id) }, json: { role: entry.role } }),
				);
				latest = answer.team;
				addedCount++;
				singleSuccess = `Added ${nameOf(entry.person)} as ${teamRoleName(entry.role)}`;
			} else {
				const answer = await unwrap(admin.teams[":id"].invites.$post({ param: { id: encodeURIComponent(id) }, json: { email: entry.email, role: entry.role } }));
				latest = answer.team;
				if ("added" in answer) {
					addedCount++;
					singleSuccess = `Added ${entry.email} as ${teamRoleName(entry.role)}`;
				} else {
					invitedCount++;
					singleSuccess = `Invited ${entry.email} as ${teamRoleName(entry.role)}`;
				}
			}
		} catch (error) {
			const message = (error as Error).message;
			entry.error = message;
			if (!firstError) firstError = message;
			remaining.push(entry);
		}
	}

	staged.value = remaining;
	saving.value = false;

	if (latest !== undefined) emit("updated", latest);

	const totalSucceeded = addedCount + invitedCount;
	if (totalSucceeded === 1 && singleSuccess) {
		toast.success(singleSuccess);
	} else if (totalSucceeded > 1) {
		const parts = [addedCount ? `Added ${plural(addedCount, "person", "people")}` : "", invitedCount ? `invited ${invitedCount}` : ""].filter(Boolean);
		const summary = parts.join(", ");
		toast.success(summary.charAt(0).toUpperCase() + summary.slice(1));
	}

	if (firstError) {
		toast.error(firstError);
	} else {
		open.value = false;
	}
}
</script>

<template>
	<Dialog v-model:open="open" :title="`Add people to ${team.name}`" size="lg">
		<div class="space-y-4">
			<div class="space-y-1.5">
				<label class="block text-xs text-ink-gray-6">Person or email</label>
				<Combobox
					v-model="picked"
					v-model:query="query"
					class="w-full"
					:options="options"
					:filterable="false"
					:loading="searching && !options.length"
					:empty-text="emptyText"
					placeholder="Search by name or enter an email"
					aria-label="Search by name or enter an email"
					@update:open="onOpen"
				/>
				<p class="text-xs text-ink-gray-5">Pick existing people or type an email address. Emails with no account get an invite and join on first sign-in.</p>
			</div>

			<ul
				v-if="staged.length"
				class="scroll-fade-y max-h-56 divide-y divide-outline-gray-1 overflow-y-auto rounded-4 border border-outline-gray-1 [--scroll-fade-range:16px] [--scroll-fade-size:16px]"
				aria-label="People to add"
			>
				<li v-for="entry in staged" :key="entry.key" class="flex items-center gap-2.5 px-3 py-2" :data-staged="entry.kind === 'person' ? entry.person.email : entry.email">
					<Avatar :label="entryLabel(entry)" size="md" />
					<div class="min-w-0 flex-1">
						<div class="flex items-center gap-1.5">
							<p class="truncate text-base text-ink-gray-8">{{ entryLabel(entry) }}</p>
							<Badge v-if="entry.kind === 'email'" label="Invite" theme="blue" variant="subtle" size="sm" />
						</div>
						<p v-if="entry.error" role="alert" class="truncate text-xs text-ink-red-6">{{ entry.error }}</p>
						<p v-else class="truncate text-sm text-ink-gray-6">{{ entry.kind === "person" ? entry.person.email : "Joins when they first sign in" }}</p>
					</div>
					<Dropdown :options="roleMenu(entry)" align="end">
						<Button
							variant="ghost"
							class="touch-target shrink-0 sm:w-28 sm:!justify-between"
							icon-right="lucide-chevron-down"
							:aria-label="`Role for ${entryLabel(entry)}: ${ROLE_LABELS[entry.role]}`"
						>
							{{ ROLE_LABELS[entry.role] }}
						</Button>
					</Dropdown>
				</li>
			</ul>

			<div class="flex justify-end gap-2 pt-2">
				<Button label="Cancel" :disabled="saving" @click="open = false" />
				<Button variant="solid" theme="gray" :label="submitLabel" :loading="saving" :disabled="!canSubmit" @click="submit" />
			</div>
		</div>
	</Dialog>
</template>
