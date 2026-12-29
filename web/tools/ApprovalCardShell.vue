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
import { computed, inject, ref } from "vue";
import { CHAT_FILES_KEY } from "../email/approval";
import { modelName } from "../models";
import { workspaces } from "../workspaces/store";
import type { ApprovalCardSpec, ApprovalRenderContext } from "./registry";

/**
 * A call that asks the person first, drawn from its Tool's ApprovalCardSpec (registry.ts).
 * While it waits it is a card: one question, what the call will do, and longer text on
 * request. What the person approves is on the card itself, never only behind the button.
 * After that it is one line, which can open what the call made.
 */
const props = defineProps<{ part: ToolMessagePart; streaming?: boolean; spec: ApprovalCardSpec }>();
const emit = defineEmits<{ approve: []; deny: [] }>();

const chatFiles = inject(CHAT_FILES_KEY, null);
const workspaceName = (id: unknown) => workspaces.value.find((workspace) => workspace.id === id)?.name;
const context = computed<ApprovalRenderContext>(() => ({ chatFiles: chatFiles?.value, modelName, workspaceName }));
const input = computed(() => (props.part.input ?? {}) as Record<string, unknown>);

const approval = computed(() => (props.part.state === "approval-requested" ? props.part.approval.id : undefined));
const blocked = computed(() => props.spec.blockedReason?.(input.value));
const meta = computed(() => (blocked.value ? [] : (props.spec.meta?.(input.value, context.value) ?? [])));
const details = computed(() => props.spec.details?.(input.value));
const open = ref(false);

const settledDetail = computed(() => props.spec.settledDetail?.(props.part, context.value));
const errorText = computed(() => (props.part.state === "output-error" ? props.part.errorText : props.spec.settledFailure?.(props.part)));
const failed = computed(() => props.part.state === "output-error" || Boolean(errorText.value));
const action = computed(() => (props.part.state === "output-available" && props.part.output ? props.spec.resultAction?.(props.part.output as Record<string, unknown>) : undefined));
</script>

<template>
	<Confirmation v-if="approval" :approval="{ id: approval }" state="approval-requested" :icon="spec.icon" data-slot="confirmation" class="[@media(pointer:coarse)]:gap-y-5">
		<ConfirmationTitle :title="spec.question(input)">
			<template #description>
				<!-- The link wraps to the line's own edge on a phone. -->
				<span class="flex flex-wrap gap-x-2">
					<span>
						<span :class="blocked ? 'text-ink-amber-6' : 'text-ink-gray-6'" :data-slot="spec.slots?.subtitle ?? 'approval-subtitle'">{{
							blocked ?? spec.subtitle(input, context)
						}}</span>
						<!-- On a phone they take their own line, so no line ends on a separator. -->
						<span v-if="meta.length" class="block text-ink-gray-6 [text-wrap:pretty] sm:inline" :data-slot="spec.slots?.meta ?? 'approval-meta'"
							><span class="hidden sm:inline">{{ " · " }}</span
							>{{ meta.join(" · ") }}</span
						>
					</span>
					<button v-if="details" type="button" class="touch-target text-ink-gray-6 underline underline-offset-2 hover:text-ink-gray-9" :aria-expanded="open" @click="open = !open">
						{{ open ? details.hideLabel : details.showLabel }}
					</button>
				</span>
			</template>
		</ConfirmationTitle>
		<ConfirmationActions class="[@media(pointer:coarse)]:gap-4">
			<ConfirmationAction label="Deny" class="touch-target" @click="emit('deny')" />
			<ConfirmationAction label="Approve" variant="solid" class="touch-target" :disabled="Boolean(blocked)" @click="emit('approve')" />
		</ConfirmationActions>
		<div v-if="open && details" class="basis-full border-t border-outline-gray-2 pt-2.5" :data-slot="spec.slots?.details ?? 'approval-details'">
			<!-- On the card's text column, under its question: past the icon and its gap. -->
			<MessageResponse :content="details.markdown" size="sm" class="pl-11" />
		</div>
	</Confirmation>

	<Tool v-else>
		<ToolHeader
			:state="part.state"
			:tool-name="getToolName(part)"
			:title="spec.settledTitle(part)"
			:icon="spec.icon"
			:streaming="streaming"
			:approved="part.approval?.approved"
			:failed="failed"
		/>
		<ToolContent>
			<p v-if="settledDetail" class="text-p-sm text-ink-gray-6" :data-slot="spec.slots?.settledDetail ?? 'approval-settled'">{{ settledDetail }}</p>
			<div v-if="action"><Button size="sm" :label="action.label" class="touch-target" @click="action.onClick()" /></div>
			<ToolOutput v-if="failed" :output="undefined" :error-text="errorText" />
		</ToolContent>
	</Tool>
</template>
