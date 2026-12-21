<script setup lang="ts">
import { PromptInput, PromptInputAttachButton, PromptInputFooter, PromptInputHeader, PromptInputSubmit, PromptInputTextarea, PromptInputTools } from "frappe-ui-ai-elements";
import { computed, ref, watch } from "vue";
import { me } from "../account";
import { useDraft } from "../drafts";
import { OutOfCredits } from "../lazy-alert";
import { acceptedFiles, defaultModel, ModelSelector, models } from "../models";
import { preloadChat } from "../preload";
import { SkillMenu, useSkillPicker } from "../skills/picker";
import { phone } from "../phone";
import { loadSkills, withSkillsHint } from "../skills/skills";
import { SkillChip } from "../transcript-parts";
import type { FirstMessage } from "./first-message";
import type { ComposerHandle, WorkspaceComposerHandle } from "./handles";
import { useWebTools } from "../web-tools";
import WebTools from "../WebTools.vue";

/**
 * The workspace page's message box: a question here starts a new chat in this workspace
 * (Shell.vue hands it to the chat, first-message.ts). The same box as a chat's, with $ for
 * skills; the placeholder names the workspace. What was typed stays per workspace, as a
 * chat's draft does. Web starts off, so the chat answers from the workspace's Sources (web-tools.ts). The box sits at the top of the workspace column, so
 * the $ menu opens below it.
 */
const props = defineProps<{ workspaceId: string; name: string; disabled?: boolean; elevated?: boolean }>();
const emit = defineEmits<{ ask: [message: FirstMessage] }>();

const input = ref("");
useDraft(`workspace:${props.workspaceId}`, input);
// Typing a question: the chat's code loads now, as in a chat, so the chat it opens shows the question at once.
watch(input, () => void preloadChat(), { once: true });
const model = ref(defaultModel.value);
// The page opened before the list of models came.
watch(defaultModel, (fallback) => !model.value && (model.value = fallback));
const outOfCredits = computed(() => (me.value?.credits.remaining ?? 1) <= 0);
const unavailable = computed(() => outOfCredits.value || Boolean(props.disabled));
const { web, research, take: takeWeb } = useWebTools(() => true);
const label = computed(() => (props.name ? `Ask in ${props.name}` : "Ask a question"));
const placeholder = computed(() =>
	props.disabled && !props.name
		? "Loading workspace…"
		: props.disabled
			? label.value
			: research.value
				? "Ask a research question"
				: phone.value
					? label.value
					: withSkillsHint(label.value),
);

const composer = ref<HTMLElement | null>(null);
const field = ref<ComposerHandle>();
defineExpose<WorkspaceComposerHandle>({
	focus: () => field.value?.focus(),
	get draft() {
		return input.value;
	},
});
const skills = useSkillPicker(input, composer);
const skillQuery = skills.typed;
void loadSkills();

function ask({ text, files }: { text: string; files: File[] }) {
	if (!text && !files.length && !skills.chosen.value.length) return;
	// The chat's code loads as the page changes to it.
	void preloadChat();
	// Where the box is now, before the page changes: the chat's box slides from here.
	const box = composer.value?.getBoundingClientRect();
	const from = box && { left: box.left, bottom: box.bottom };
	emit("ask", { text, files, skills: skills.take(), model: model.value || defaultModel.value, workspaceId: props.workspaceId, web: takeWeb(), from });
}
</script>

<template>
	<div class="space-y-2" data-slot="workspace-composer">
		<OutOfCredits v-if="outOfCredits" />
		<div
			ref="composer"
			class="relative transition-opacity duration-150 ease-out-strong motion-reduce:transition-none"
			:class="{ 'pointer-events-none select-none opacity-50': props.disabled }"
			:inert="props.disabled || undefined"
			v-bind="skills.listeners"
		>
			<SkillMenu
				v-if="skills.open.value && skillQuery"
				placement="below"
				:items="skills.matches.value"
				:query="skillQuery.query"
				:active="skills.active.value"
				@choose="skills.choose"
				@hover="(index) => (skills.active.value = index)"
			/>
			<PromptInput
				v-model="input"
				:disabled="unavailable"
				:accept="acceptedFiles"
				:ready="skills.chosen.value.length > 0"
				:class="elevated ? 'shadow-md dark:border-outline-gray-3' : undefined"
				@submit="ask"
			>
				<PromptInputHeader />
				<div v-if="skills.chosen.value.length" data-slot="prompt-input-skills" class="flex flex-wrap gap-1.5 px-3 pt-3 [@media(pointer:coarse)]:gap-y-5">
					<SkillChip v-for="skill in skills.chosen.value" :key="skill" :name="skill" removable @remove="skills.remove(skill)" />
				</div>
				<!-- Keyed: the field sets its height from its text and placeholder when it mounts, and a rename changes the placeholder. -->
				<PromptInputTextarea ref="field" :key="placeholder" :placeholder="placeholder" :aria-label="label" />
				<PromptInputFooter>
					<PromptInputTools class="shrink-0">
						<PromptInputAttachButton />
						<WebTools v-model:web="web" v-model:research="research" in-workspace :disabled="unavailable" />
					</PromptInputTools>
					<!-- The model by Send, as in a chat's box (ChatView.vue). -->
					<div class="flex min-w-0 items-center justify-end gap-1">
						<ModelSelector v-if="models.length" v-model="model" :models="models" label="Model" align="end" />
						<PromptInputSubmit />
					</div>
				</PromptInputFooter>
			</PromptInput>
		</div>
	</div>
</template>
