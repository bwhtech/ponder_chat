<script setup lang="ts">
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
import { me } from "../account";
import { CHAT_FILES_KEY, EMAIL_ICON, fileIdsOf, sendEmailTitle, textOf, unsentReason } from "./approval";

/**
 * A send_email call in a reply (server/email/tool.ts). While it waits for the person it is
 * a card showing the recipient address, subject and attached filenames visibly by default
 * (never hidden behind a disclosure), with the message body expandable on demand. After
 * that it collapses to a single Tool line.
 */
const props = defineProps<{ part: ToolMessagePart; streaming?: boolean }>();
const emit = defineEmits<{ approve: []; deny: [] }>();

type Input = {
	subject?: unknown;
	body?: unknown;
	fileIds?: unknown;
};
type Output = {
	sent?: unknown;
	to?: unknown;
	subject?: unknown;
	attachments?: { id?: unknown; name?: unknown; size?: unknown }[];
};

const chatFiles = inject(CHAT_FILES_KEY, null);
const input = computed(() => (props.part.input ?? {}) as Input);
const output = computed(() => (props.part.state === "output-available" ? (props.part.output as Output | undefined) : undefined));

const subject = computed(() => textOf(input.value.subject));
const body = computed(() => textOf(input.value.body));
const recipient = computed(() => textOf(output.value?.to) ?? me.value?.user.email ?? "your email address");

const attachmentNames = computed(() => {
	const sent = output.value?.attachments;
	if (Array.isArray(sent) && sent.length) {
		return sent.map((file) => textOf(file.name) ?? textOf(file.id) ?? "Attachment");
	}
	const files = chatFiles?.value;
	return fileIdsOf(input.value.fileIds).map((id) => files?.get(id)?.name ?? id);
});

const attachmentSummary = computed(() => {
	const names = attachmentNames.value;
	if (!names.length) return "";
	return names.length === 1 ? `Attachment: ${names[0]}` : `Attachments: ${names.join(", ")}`;
});

const errorText = computed(() => (props.part.state === "output-error" ? props.part.errorText : unsentReason(props.part)));

const open = ref(false);
const approval = computed(() => (props.part.state === "approval-requested" ? props.part.approval.id : undefined));
</script>

<template>
	<Confirmation v-if="approval" :approval="{ id: approval }" state="approval-requested" :icon="EMAIL_ICON" data-slot="confirmation" class="[@media(pointer:coarse)]:gap-y-5">
		<ConfirmationTitle :title="subject ? `Send email “${subject}”?` : 'Send this email?'">
			<template #description>
				<span class="flex flex-wrap gap-x-2">
					<span>
						<span class="text-ink-gray-6" data-slot="email-to">To {{ recipient }}</span>
						<span v-if="attachmentSummary" class="block text-ink-gray-6 [text-wrap:pretty] sm:inline" data-slot="email-attachments"
							><span class="hidden sm:inline">{{ " · " }}</span
							>{{ attachmentSummary }}</span
						>
					</span>
					<button v-if="body" type="button" class="touch-target text-ink-gray-6 underline underline-offset-2 hover:text-ink-gray-9" :aria-expanded="open" @click="open = !open">
						{{ open ? "Hide message" : "Show message" }}
					</button>
				</span>
			</template>
		</ConfirmationTitle>
		<ConfirmationActions class="[@media(pointer:coarse)]:gap-4">
			<ConfirmationAction label="Deny" class="touch-target" @click="emit('deny')" />
			<ConfirmationAction label="Approve" variant="solid" class="touch-target" @click="emit('approve')" />
		</ConfirmationActions>
		<div v-if="open && body" class="basis-full border-t border-outline-gray-2 pt-2.5" data-slot="email-body">
			<MessageResponse :content="body" size="sm" class="pl-11" />
		</div>
	</Confirmation>

	<Tool v-else>
		<ToolHeader :state="part.state" :tool-name="getToolName(part)" :title="sendEmailTitle(part)" :icon="EMAIL_ICON" :streaming="streaming" :approved="part.approval?.approved" :failed="Boolean(errorText)" />
		<ToolContent>
			<p class="text-p-sm text-ink-gray-6" data-slot="email-details">
				To {{ recipient }}<template v-if="attachmentSummary"> · {{ attachmentSummary }}</template>
			</p>
			<ToolOutput v-if="errorText" :output="undefined" :error-text="errorText" />
		</ToolContent>
	</Tool>
</template>
