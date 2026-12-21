<script setup lang="ts">
import { Badge } from "frappe-ui";
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";
import { skillTitle } from "../skills/skills";
import type { ConnectorSkill } from "./api";

/**
 * One read-only MCP skill row: humanized title and 2-line summary.
 * Only rows with supporting files or a clamped description become expandable disclosures;
 * self-contained rows render statically so every click reveals real detail.
 */
const props = defineProps<{ skill: ConnectorSkill; dimmed?: boolean }>();

const open = ref(false);
const clamped = ref(false);
const summaryRef = ref<HTMLElement | null>(null);
const panelId = useId();

const title = computed(() => skillTitle(props.skill.name));
const fileBadge = computed(() => {
	const count = props.skill.files.length;
	return count ? `${count} ${count === 1 ? "file" : "files"}` : "";
});
const expandable = computed(() => props.skill.files.length > 0 || clamped.value);

function measureClamp() {
	const el = summaryRef.value;
	if (!el || (open.value && clamped.value)) return;
	clamped.value = el.scrollHeight > el.clientHeight + 1;
}

let observer: ResizeObserver | undefined;
onMounted(() => {
	if (typeof ResizeObserver !== "undefined") observer = new ResizeObserver(measureClamp);
	if (summaryRef.value) observer?.observe(summaryRef.value);
	measureClamp();
});
onBeforeUnmount(() => observer?.disconnect());
watch(summaryRef, (next, prev) => {
	if (prev) observer?.unobserve(prev);
	if (next) observer?.observe(next);
	measureClamp();
});
watch(() => props.skill.description, measureClamp);
watch(expandable, (canExpand) => {
	if (!canExpand) open.value = false;
});
</script>

<template>
	<li>
		<button
			v-if="expandable"
			type="button"
			:aria-expanded="open"
			:aria-controls="panelId"
			class="group -mx-2 flex w-[calc(100%+1rem)] touch-manipulation select-none items-start gap-3 rounded-4 px-2 text-left transition-colors duration-150 ease-out-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-outline-gray-3 active:bg-surface-gray-2"
			:class="open ? (clamped ? 'pb-1 pt-2.5' : 'pb-1.5 pt-2.5') : 'min-h-11 py-2.5 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-gray-1'"
			@click="open = !open"
		>
			<div class="min-w-0 flex-1">
				<div class="flex flex-wrap items-center gap-x-2 gap-y-1">
					<span class="break-words text-base" :class="dimmed ? 'text-ink-gray-6' : 'text-ink-gray-8'">{{ title }}</span>
					<Badge v-if="fileBadge" :label="fileBadge" size="sm" variant="subtle" theme="gray" class="shrink-0 tabular-nums" :class="{ 'opacity-65': dimmed }" />
				</div>
				<div
					v-if="skill.description"
					class="grid transition-[grid-template-rows,opacity] duration-150 ease-out-strong motion-reduce:transition-none"
					:class="open && clamped ? 'grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr] opacity-100'"
					:aria-hidden="(open && clamped) || undefined"
				>
					<div class="overflow-hidden">
						<p ref="summaryRef" class="mt-0.5 line-clamp-2 max-w-[54ch] text-p-sm" :class="dimmed ? 'text-ink-gray-5' : 'text-ink-gray-6'">
							{{ skill.description }}
						</p>
					</div>
				</div>
			</div>
			<span
				class="lucide-chevron-down mt-0.5 size-4 shrink-0 transition-transform duration-150 ease-out-strong motion-reduce:transition-none"
				:class="[
					dimmed ? 'text-ink-gray-4' : 'text-ink-gray-5 [@media(hover:hover)_and_(pointer:fine)]:group-hover:text-ink-gray-7',
					open && (dimmed ? 'rotate-180' : 'rotate-180 text-ink-gray-7'),
				]"
				aria-hidden="true"
			/>
		</button>

		<div v-else class="py-2.5">
			<div class="flex flex-wrap items-center gap-x-2 gap-y-1">
				<span class="break-words text-base" :class="dimmed ? 'text-ink-gray-6' : 'text-ink-gray-8'" :title="skill.name">{{ title }}</span>
			</div>
			<p v-if="skill.description" ref="summaryRef" class="mt-0.5 line-clamp-2 max-w-[54ch] text-p-sm" :class="dimmed ? 'text-ink-gray-5' : 'text-ink-gray-6'">
				{{ skill.description }}
			</p>
		</div>

		<div
			v-if="expandable"
			:id="panelId"
			class="grid transition-[grid-template-rows,opacity] duration-150 ease-out-strong motion-reduce:transition-none"
			:class="open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'"
			:inert="!open || undefined"
		>
			<div class="overflow-hidden">
				<div class="select-text pb-3" :class="clamped ? 'pt-0' : 'pt-1'">
					<p v-if="clamped && skill.description" class="mb-2.5 max-w-[54ch] text-p-sm" :class="dimmed ? 'text-ink-gray-5' : 'text-ink-gray-6'">
						{{ skill.description }}
					</p>
					<dl class="space-y-2.5 border-l-2 border-outline-gray-2 pl-3">
						<div>
							<dt class="text-xs font-medium text-ink-gray-5">Identifier</dt>
							<dd class="mt-0.5">
								<code class="block font-mono text-xs [overflow-wrap:anywhere]" :class="dimmed ? 'text-ink-gray-5' : 'text-ink-gray-7'" :title="skill.uri">{{ skill.name }}</code>
							</dd>
						</div>
						<div v-if="skill.files.length">
							<dt class="text-xs font-medium text-ink-gray-5">Supporting files</dt>
							<dd class="mt-1">
								<ul class="space-y-1">
									<li v-for="file in skill.files" :key="file" class="flex items-start gap-1.5 text-xs" :class="dimmed ? 'text-ink-gray-5' : 'text-ink-gray-7'">
										<span class="lucide-file-text mt-0.5 size-3.5 shrink-0 text-ink-gray-4" aria-hidden="true" />
										<code class="min-w-0 font-mono [overflow-wrap:anywhere]">{{ file }}</code>
									</li>
								</ul>
							</dd>
						</div>
					</dl>
				</div>
			</div>
		</div>
	</li>
</template>
