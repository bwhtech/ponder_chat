<script setup lang="ts">
import { Button, Dropdown } from "frappe-ui";
import { computed, useTemplateRef } from "vue";
import { documentIcon, failureReason, fileSize, statusLabel, type WorkspaceDocument } from "./documents";

/**
 * One document in the side panel: its name, and its status while it is not Ready ("66 KB",
 * "66 KB · Indexing…", "2.3 MB · Indexing… page 12 of 40", "2.3 MB · Indexing… 45%",
 * "2.3 MB · Could not read page 3"). A person who can edit also sees its
 * size, "Try again" when it failed, and a menu with Details and Delete. Indexing shows a turning
 * icon until the page's poll says Ready or Failed. The name opens the file, whatever its status.
 * The icon and the menu sit in the middle of the name and the line under it: one grid row, with
 * Try again in a row of its own under the text.
 */
/**
 * `previewed`: one of the page's first few, with "View all" under them, where each has the same
 * menu: a phone leaves this row's ⋯ to that list, unless it failed and needs it now.
 */
const props = defineProps<{ document: WorkspaceDocument; editable: boolean; retrying: boolean; previewed?: boolean }>();
/** `details` gives the menu's button: focus goes back to it when Details close. */
const emit = defineEmits<{ open: []; details: [menu: HTMLElement | null]; retry: []; delete: [] }>();
const row = useTemplateRef<HTMLLIElement>("row");

const status = computed(() => props.document.status);
const size = computed(() => (props.editable ? fileSize(props.document.size) : ""));
/** Only the name (someone who can only ask, a Ready document): the row keeps 28px (44px on touch). */
const oneLine = computed(() => !size.value && status.value === "ready");
const statusText = computed(() => (status.value === "failed" ? failureReason(props.document.error) : statusLabel(props.document)));
/** Delete sits apart, under a line, so a tap meant for Details does not land on it. */
const menu = computed(() => [
	{
		group: "Document",
		hideLabel: true,
		options: [{ label: "Details", icon: "lucide-info", onClick: () => emit("details", row.value?.querySelector<HTMLElement>("[data-slot=document-menu]") ?? null) }],
	},
	{ group: "Danger", hideLabel: true, options: [{ label: "Delete", icon: "lucide-trash-2", theme: "red" as const, onClick: () => emit("delete") }] },
]);
</script>

<template>
	<li
		ref="row"
		class="relative isolate grid grid-cols-[1.25rem_minmax(0,1fr)_auto] content-center items-center gap-x-2.5 rounded-4 px-2 py-1.5 transition-colors duration-150 ease-out-strong can-hover:has-[[data-slot=document-name]:hover]:bg-surface-gray-2 has-[[data-slot=document-name]:active]:bg-surface-gray-3 has-[[data-slot=document-name]:active]:duration-0 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-11"
		:class="{ 'min-h-8': oneLine }"
		data-slot="workspace-document"
		:data-status="status"
		:aria-busy="status === 'reading' || undefined"
	>
		<span class="flex w-5 items-center justify-center" aria-hidden="true">
			<span
				:class="[
					status === 'reading' ? 'lucide-loader-circle animate-spin motion-reduce:animate-none' : documentIcon(document),
					status === 'failed' && editable ? 'text-ink-red-6' : 'text-ink-gray-5',
					'size-4',
				]"
			/>
		</span>
		<div class="min-w-0">
			<!-- The name opens the file; its area covers the row, under Try again and the menu. -->
			<button
				type="button"
				class="block w-full truncate text-left text-sm font-medium text-ink-gray-8 max-sm:text-base after:absolute after:inset-0 after:rounded-4 after:content-[''] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-outline-gray-3"
				:title="document.name"
				data-slot="document-name"
				@click="emit('open')"
			>
				{{ document.name }}
			</button>
			<p v-if="size || status !== 'ready'" class="truncate text-xs tabular-nums text-ink-gray-6" :class="{ 'max-sm:hidden': status === 'ready' }" data-slot="document-status">
				{{ size && status !== "ready" ? `${size} · ` : size }}<span v-if="status !== 'ready'" :class="{ 'text-ink-red-6': status === 'failed' && editable }">{{ statusText }}</span>
			</p>
		</div>
		<div v-if="editable" class="relative flex shrink-0 items-center gap-1 [@media(pointer:coarse)]:gap-4" :class="{ 'max-sm:hidden': previewed && status !== 'failed' }">
			<Button v-if="status === 'failed'" variant="outline" size="sm" label="Try again" class="touch-target shrink-0" :loading="retrying" @click="emit('retry')" />
			<Dropdown :options="menu" align="end">
				<Button variant="ghost" icon="lucide-ellipsis" :aria-label="`Actions for “${document.name}”`" class="touch-target -mr-1 shrink-0 max-sm:-mr-2" data-slot="document-menu" />
			</Dropdown>
		</div>
	</li>
</template>
