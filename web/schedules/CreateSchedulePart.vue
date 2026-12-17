<script setup lang="ts">
import { Button } from "frappe-ui";
import {
	Confirmation,
	ConfirmationAction,
	ConfirmationActions,
	ConfirmationTitle,
	getToolName,
	MessageResponse,
	Tool,
	ToolContent,
	ToolHeader,
	ToolOutput,
	type ToolMessagePart,
} from "frappe-ui-ai-elements";
import { computed, ref } from "vue";
import { isAuto } from "../../shared/auto-model";
import { cadenceText, describeRule } from "../../shared/schedules";
import { modelName } from "../models";
import { openSettings } from "../settings/state";
import { workspaces } from "../workspaces/store";
import { browserTimezone, savedTimezone } from "./api";
import { createTitle, previewOf, ruleOf, SCHEDULE_ICON, textOf, useAnswerApproval } from "./approval";

/**
 * A create_schedule call in a reply (server/schedules/tools.ts). While it waits for the
 * person it is a card: one question, when the schedule runs, and the prompt on request.
 * After that it is one line, which opens the schedule in Settings once it is saved.
 */
const props = defineProps<{ part: ToolMessagePart; streaming?: boolean }>();
const answer = useAnswerApproval();

type Input = {
	title?: unknown;
	prompt?: unknown;
	rule?: unknown;
	timezone?: unknown;
	web?: unknown;
	notify?: unknown;
	includeReplyEmail?: unknown;
	model?: unknown;
	workspaceId?: unknown;
};
const input = computed(() => (props.part.input ?? {}) as Input);
const title = computed(() => textOf(input.value.title));
const prompt = computed(() => textOf(input.value.prompt));
const rule = computed(() => ruleOf(input.value.rule));
const preview = computed(() => rule.value && previewOf(rule.value, textOf(input.value.timezone)));

/** The time of a one-time schedule is already behind us: the server would save a schedule that never runs. */
const passed = computed(() => preview.value?.nextRunAt === null);
const when = computed(() => {
	if (!rule.value) return "";
	if (passed.value) return "That time has passed. Ask for a later one.";
	// The zone only when it is not the person's own, as in the list.
	const zone = preview.value?.timezone ?? textOf(input.value.timezone);
	return zone && zone !== (savedTimezone.value ?? browserTimezone()) ? cadenceText(rule.value, zone) : describeRule(rule.value);
});

/** What the schedule does that a plain one does not: nothing to read when it is all defaults. */
const options = computed(() => {
	const workspace = workspaces.value.find((each) => each.id === input.value.workspaceId)?.name;
	const model = textOf(input.value.model);
	return [
		input.value.web === "search" && "Searches the web",
		workspace && `Runs in “${workspace}”`,
		model && model !== "auto" && !isAuto(model) && modelName(model),
		input.value.notify === "failures_only" && "Emails when a run needs you",
		input.value.notify === "off" && "No emails",
		input.value.includeReplyEmail === true && (input.value.notify === undefined || input.value.notify === "every_run") && "Includes the answer in the email",
	].filter(Boolean);
});

const open = ref(false);
const approval = computed(() => (props.part.state === "approval-requested" ? props.part.approval.id : undefined));

const saved = computed(() => {
	if (props.part.state !== "output-available") return undefined;
	const id = (props.part.output as { id?: unknown } | undefined)?.id;
	return typeof id === "string" ? id : undefined;
});
</script>

<template>
	<Confirmation v-if="approval" :approval="{ id: approval }" state="approval-requested" :icon="SCHEDULE_ICON" data-slot="confirmation" class="[@media(pointer:coarse)]:gap-y-5">
		<ConfirmationTitle :title="title ? `Create the schedule “${title}”?` : 'Create this schedule?'">
			<template #description>
				<!-- The link wraps to the line's own edge on a phone. -->
				<span class="flex flex-wrap gap-x-2">
					<span>
						<span :class="passed ? 'text-ink-amber-6' : 'text-ink-gray-6'" data-slot="schedule-when">{{ when }}</span>
						<!-- What it does beyond a plain schedule is part of what the person approves: on the card, not under the prompt. -->
						<!-- On a phone they take their own line, so no line ends on a separator. -->
						<span v-if="options.length && !passed" class="block text-ink-gray-6 [text-wrap:pretty] sm:inline" data-slot="schedule-options"
							><span class="hidden sm:inline">{{ " · " }}</span
							>{{ options.join(" · ") }}</span
						>
					</span>
					<button v-if="prompt" type="button" class="touch-target text-ink-gray-6 underline underline-offset-2 hover:text-ink-gray-9" :aria-expanded="open" @click="open = !open">
						{{ open ? "Hide prompt" : "Show prompt" }}
					</button>
				</span>
			</template>
		</ConfirmationTitle>
		<ConfirmationActions class="[@media(pointer:coarse)]:gap-4">
			<ConfirmationAction label="Deny" class="touch-target" @click="answer(approval, false)" />
			<ConfirmationAction label="Approve" variant="solid" class="touch-target" :disabled="passed" @click="answer(approval, true)" />
		</ConfirmationActions>
		<div v-if="open && prompt" class="basis-full border-t border-outline-gray-2 pt-2.5" data-slot="schedule-prompt">
			<!-- On the card's text column, under its question: past the icon and its gap. -->
			<MessageResponse :content="prompt" size="sm" class="pl-11" />
		</div>
	</Confirmation>

	<Tool v-else>
		<ToolHeader :state="part.state" :tool-name="getToolName(part)" :title="createTitle(part)" :icon="SCHEDULE_ICON" :streaming="streaming" :approved="part.approval?.approved" />
		<ToolContent>
			<p v-if="when" class="text-p-sm text-ink-gray-6">{{ when }}</p>
			<div v-if="saved"><Button size="sm" label="Open schedule" class="touch-target" @click="openSettings('schedules', saved)" /></div>
			<ToolOutput v-if="part.state === 'output-error'" :output="undefined" :error-text="part.errorText" />
		</ToolContent>
	</Tool>
</template>
