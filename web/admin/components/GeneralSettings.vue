<script setup lang="ts">
import { Avatar, Badge, Button, Combobox, Select, SettingsRow, Skeleton, Switch, TextInput } from "frappe-ui";
import { computed, ref } from "vue";
import { creditValue, date, resetTime } from "../lib/format";
import { AUTO_COST_OPTIONS, maxSchedulesOptions, type AutoCostTier, type SettingsForm } from "../lib/settings-form";
import ListSkeleton from "./ListSkeleton.vue";
import OpenRouterKeyDialog from "./OpenRouterKeyDialog.vue";
import EmptyState from "../../EmptyState.vue";
import { MAX_DOCUMENT_MB, MAX_FILE_MB } from "../../../shared/file-size";
import { timezoneOptions } from "../../schedules/api";

/**
 * The General settings: credits, the largest chat file and workspace PDF, the time zone, how PDFs are read, Auto, long chats, titles and suggestions, Schedules, the OpenRouter key and the admins. Save is the parent's,
 * from `form`. Skeletons stand in for the values until they load; if they can't, an alert offers Retry.
 */
/**
 * A 44px area on touch for a Switch, on the control itself. The `touch-target` class would
 * land on frappe-ui's wrapper, whose area then covers the control and takes its taps.
 */
const SWITCH_TOUCH =
	"[&_[data-slot=control]]:relative [@media(pointer:coarse)]:[&_[data-slot=control]]:after:absolute [@media(pointer:coarse)]:[&_[data-slot=control]]:after:left-1/2 [@media(pointer:coarse)]:[&_[data-slot=control]]:after:top-1/2 [@media(pointer:coarse)]:[&_[data-slot=control]]:after:size-11 [@media(pointer:coarse)]:[&_[data-slot=control]]:after:-translate-x-1/2 [@media(pointer:coarse)]:[&_[data-slot=control]]:after:-translate-y-1/2 [@media(pointer:coarse)]:[&_[data-slot=control]]:after:content-['']";

const props = defineProps<{ form: SettingsForm }>();
const zones = computed(() => timezoneOptions(props.form.timezone));

/** Only a change made here opens or closes the suggestions model row with motion; loading the saved value does not. */
const revealsSuggestionsModel = ref(false);
function setSuggestionsUseChatModel(on: boolean) {
	revealsSuggestionsModel.value = true;
	void props.form.setSuggestionsUseChatModel(on);
}

/** Keeps a description's line while there is no text for it, so nothing moves when it comes. */
const NO_TEXT = "\u00a0";

const keyOpen = ref(false);
const key = computed(() => props.form.openRouterKey);
const keyMissing = computed(() => key.value?.source === "none" || key.value?.unreadable);
const keyText = computed(() => {
	if (!key.value) return NO_TEXT;
	if (key.value.source === "none") return "Replies don't work without one.";
	if (key.value.unreadable) return "BETTER_AUTH_SECRET changed. Enter the key again.";
	if (key.value.source === "environment") return "Set on the server";
	return `Changed by ${key.value.updatedBy ?? "an admin"} on ${date(key.value.updatedAt)}`;
});
</script>

<template>
	<div class="space-y-8 pt-4">
		<EmptyState v-if="form.loadError" icon="lucide-circle-alert" title="The settings could not load" :body="form.loadError" alert>
			<Button label="Try again" @click="form.load" />
		</EmptyState>
		<template v-else>
			<section class="space-y-3">
				<h2 class="text-base-semibold text-ink-gray-9">Credits</h2>
				<div class="divide-y divide-outline-gray-1 rounded-6 border border-outline-gray-2 px-4">
					<SettingsRow title="Default daily credits" description="Per person">
						<Skeleton v-if="form.loading" class="h-7 w-28 rounded-4" />
						<div v-else class="flex flex-col items-end gap-1">
							<TextInput v-model="form.defaultCredits" type="number" class="w-28" aria-label="Default daily credits" />
							<span v-if="form.defaultError && form.saved" class="text-xs text-ink-red-6">{{ form.defaultError }}</span>
						</div>
					</SettingsRow>
					<SettingsRow title="Credits per US dollar" :description="form.loading || form.perUsdError || !(Number(form.perUsd) > 0) ? NO_TEXT : `1 credit = ${creditValue(Number(form.perUsd))}`">
						<Skeleton v-if="form.loading" class="h-7 w-28 rounded-4" />
						<div v-else class="flex flex-col items-end gap-1">
							<TextInput v-model="form.perUsd" type="number" class="w-28" aria-label="Credits per US dollar" />
							<span v-if="form.perUsdError && form.saved" class="text-xs text-ink-red-6">{{ form.perUsdError }}</span>
						</div>
					</SettingsRow>
					<SettingsRow title="Daily credits for everyone" description="All people together. Empty for no limit.">
						<Skeleton v-if="form.loading" class="h-7 w-28 rounded-4" />
						<div v-else class="flex flex-col items-end gap-1">
							<TextInput v-model="form.orgCredits" type="number" class="w-28" placeholder="No limit" aria-label="Daily credits for everyone" />
							<span v-if="form.orgError && form.saved" class="text-xs text-ink-red-6">{{ form.orgError }}</span>
						</div>
					</SettingsRow>
					<SettingsRow title="Credits start again":description="`${resetTime()} your time`">
						<span class="whitespace-nowrap text-base text-ink-gray-7">Midnight UTC</span>
					</SettingsRow>
				</div>
			</section>

			<section class="space-y-3">
				<h2 class="text-base-semibold text-ink-gray-9">Uploads</h2>
				<div class="divide-y divide-outline-gray-1 rounded-6 border border-outline-gray-2 px-4">
					<SettingsRow title="Largest chat file, in MB" :description="`Attached in a chat. Up to ${MAX_FILE_MB}.`">
						<Skeleton v-if="form.loading" class="h-7 w-28 rounded-4" />
						<div v-else class="flex flex-col items-end gap-1">
							<TextInput v-model="form.maxFileMb" type="number" class="w-28" aria-label="Largest chat file, in MB" />
							<span v-if="form.maxFileMbError && form.saved" class="text-xs text-ink-red-6">{{ form.maxFileMbError }}</span>
						</div>
					</SettingsRow>
					<SettingsRow title="Largest workspace document, in MB" :description="`Added to a workspace's Sources. Up to ${MAX_DOCUMENT_MB}.`">
						<Skeleton v-if="form.loading" class="h-7 w-28 rounded-4" />
						<div v-else class="flex flex-col items-end gap-1">
							<TextInput v-model="form.maxDocumentMb" type="number" class="w-28" aria-label="Largest workspace document, in MB" />
							<span v-if="form.maxDocumentMbError && form.saved" class="text-xs text-ink-red-6">{{ form.maxDocumentMbError }}</span>
						</div>
					</SettingsRow>
				</div>
			</section>

			<section class="space-y-3">
				<h2 class="text-base-semibold text-ink-gray-9">PDFs</h2>
				<SettingsRow
					class="rounded-6 border border-outline-gray-2 px-4"
					title="Read PDF text on this server"
					description="Costs less. Off keeps tables and layout better."
				>
					<Skeleton v-if="form.loading" class="h-5 w-8 rounded-full" />
					<Switch
						v-else
						:model-value="form.pdfTextOnServer"
						:disabled="form.savingPdf"
						aria-label="Read PDF text on this server"
						@update:model-value="form.setPdfReading"
					/>
				</SettingsRow>
			</section>

			<section class="space-y-3">
				<h2 class="text-base-semibold text-ink-gray-9">Auto</h2>
				<SettingsRow class="rounded-6 border border-outline-gray-2 px-4" title="Cost level">
					<Skeleton v-if="form.loading" class="h-7 w-48 rounded-4" />
					<Select
						v-else
						:model-value="form.autoCostTier"
						:options="AUTO_COST_OPTIONS"
						:disabled="form.savingTier"
						class="w-48"
						aria-label="Auto cost level"
						@update:model-value="(tier) => form.setAutoCostTier(tier as AutoCostTier)"
					/>
				</SettingsRow>
			</section>

			<section class="space-y-3">
				<h2 class="text-base-semibold text-ink-gray-9">Long chats</h2>
				<SettingsRow
					class="rounded-6 border border-outline-gray-2 px-4"
					title="Summary model"
					description="Uses the person's credits"
				>
					<Skeleton v-if="form.loading" class="h-7 w-48 rounded-4" />
					<Select
						v-else
						:model-value="form.compactionModel"
						:options="form.models"
						:disabled="form.savingModel"
						class="w-48"
						aria-label="Summary model"
						@update:model-value="(model) => form.setCompactionModel(String(model ?? ''))"
					/>
				</SettingsRow>
			</section>

			<section class="space-y-3">
				<h2 class="text-base-semibold text-ink-gray-9">Titles and suggestions</h2>
				<div class="rounded-6 border border-outline-gray-2 px-4">
					<SettingsRow title="Title model" description="Names new chats. Costs no credits.">
						<Skeleton v-if="form.loading" class="h-7 w-48 rounded-4" />
						<Select
							v-else
							:model-value="form.titleModel"
							:options="form.models"
							:disabled="form.savingTitleModel"
							class="w-48"
							aria-label="Title model"
							@update:model-value="(model) => form.setTitleModel(String(model ?? ''))"
						/>
					</SettingsRow>
					<SettingsRow
						class="border-t border-outline-gray-1"
						title="Use the chat's model for suggestions"
						description="Off, DeepSeek V4.1 Flash suggests what to ask next. Costs no credits."
					>
						<Skeleton v-if="form.loading" class="h-5 w-8 rounded-full" />
						<Switch
							v-else
							:model-value="form.suggestionsUseChatModel"
							:disabled="form.savingSuggestionsChatModel"
							aria-label="Use the chat's model for suggestions"
							:class="SWITCH_TOUCH"
							@update:model-value="setSuggestionsUseChatModel"
						/>
					</SettingsRow>
					<Transition :name="revealsSuggestionsModel ? 'settings-reveal' : ''">
						<div v-if="form.suggestionsUseChatModel" class="grid grid-rows-[1fr]">
							<div class="min-h-0">
								<SettingsRow class="border-t border-outline-gray-1" title="Suggestions model" description="For a reply that does not name its model">
									<Select
										:model-value="form.suggestionsModel"
										:options="form.models"
										:disabled="form.savingSuggestionsModel"
										class="w-48"
										aria-label="Suggestions model"
										@update:model-value="(model) => form.setSuggestionsModel(String(model ?? ''))"
									/>
								</SettingsRow>
							</div>
						</div>
					</Transition>
				</div>
			</section>

			<section class="space-y-3">
				<h2 class="text-base-semibold text-ink-gray-9">Time zone</h2>
				<SettingsRow class="rounded-6 border border-outline-gray-2 px-4" title="System time zone" description="Sets today's date in chats, for everyone.">
					<Skeleton v-if="form.loading" class="h-7 w-44 rounded-4" />
					<Combobox
						v-else
						:model-value="form.timezone"
						:options="zones"
						:disabled="form.savingTimezone"
						class="w-44"
						placeholder="Search time zones"
						aria-label="System time zone"
						open-on-focus
						@update:model-value="(zone) => zone && form.setTimezone(String(zone))"
					/>
				</SettingsRow>
			</section>

			<section class="space-y-3">
				<h2 class="text-base-semibold text-ink-gray-9">Schedules</h2>
				<div class="divide-y divide-outline-gray-1 rounded-6 border border-outline-gray-2 px-4">
					<SettingsRow title="Allow schedules" description="When off, no schedule runs. Saved ones are kept.">
						<Skeleton v-if="form.loading" class="h-5 w-8 rounded-full" />
						<Switch
							v-else
							:model-value="form.schedulesEnabled"
							:disabled="form.savingSchedules"
							aria-label="Allow schedules"
							:class="SWITCH_TOUCH"
							@update:model-value="form.setSchedulesEnabled"
						/>
					</SettingsRow>
					<SettingsRow title="Schedules per person" description="Including paused ones">
						<Skeleton v-if="form.loading" class="h-7 w-28 rounded-4" />
						<Select
							v-else
							:model-value="String(form.maxSchedulesPerUser)"
							:options="maxSchedulesOptions(form.maxSchedulesPerUser)"
							:disabled="form.savingSchedules"
							class="w-28"
							aria-label="Schedules per person"
							@update:model-value="(max) => form.setMaxSchedulesPerUser(Number(max))"
						/>
					</SettingsRow>
				</div>
			</section>

			<section class="space-y-3">
				<h2 class="text-base-semibold text-ink-gray-9">OpenRouter</h2>
				<SettingsRow class="rounded-6 border border-outline-gray-2 px-4" title="API key" :description="keyText">
					<Skeleton v-if="form.loading" class="h-7 w-32 rounded-4" />
					<div v-else-if="key" class="flex items-center gap-3">
						<Badge v-if="keyMissing" theme="red" :label="key.unreadable ? 'Can\'t be read' : 'Missing'" />
						<Badge v-else theme="green" label="Configured" variant="subtle" />
						<Button :label="key.source === 'none' ? 'Add key' : 'Change'" @click="keyOpen = true" />
					</div>
				</SettingsRow>
				<OpenRouterKeyDialog
					v-model:open="keyOpen"
					:title="key?.source === 'none' ? 'Add the OpenRouter key' : 'Change the OpenRouter key'"
					:source="key?.source ?? 'none'"
					@saved="(status) => (form.openRouterKey = status)"
				/>
			</section>

			<section class="space-y-3">
				<h2 class="text-base-semibold text-ink-gray-9">Admins</h2>
				<div class="divide-y divide-outline-gray-1 rounded-6 border border-outline-gray-2">
					<div class="space-y-2 p-4">
						<p class="text-p-sm text-ink-gray-6">
							Add one from their page in Users, or on the server:
						</p>
						<code class="block overflow-x-auto whitespace-nowrap rounded-4 bg-surface-gray-2 px-2 py-1.5 text-sm text-ink-gray-7"
							>npx tsx scripts/admin.ts grant &lt;email&gt;</code
						>
					</div>
					<ListSkeleton v-if="form.loading" class="px-4" :rows="2" two-lines label="Loading admins" />
					<ul v-else class="divide-y divide-outline-gray-1">
						<li v-for="admin in form.admins" :key="admin.id">
							<RouterLink :to="`/people/${encodeURIComponent(admin.id)}`" class="flex items-center gap-3 px-4 py-2.5 hover:bg-surface-gray-1 [li:last-child>&]:rounded-b-6">
								<Avatar :label="admin.name" size="md" />
								<span class="min-w-0 flex-1">
									<span class="block truncate text-base text-ink-gray-8">{{ admin.name }}</span>
									<span class="block truncate text-sm text-ink-gray-6">{{ admin.email }}</span>
								</span>
								<span class="lucide-chevron-right size-4 text-ink-gray-4" aria-hidden="true" />
							</RouterLink>
						</li>
					</ul>
				</div>
			</section>
		</template>
	</div>
</template>
