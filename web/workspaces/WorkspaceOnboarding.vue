<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { dashboardsFeature } from "../account";
import { workspaceDialog } from "./dialogs";
import type { WorkspaceDocument } from "./documents";
import type { SetupHandle, UploadHandle } from "./handles";
import { setupSteps, type SetupStepKey } from "./onboarding";
import type { WorkspaceDetail } from "./store";
import { useDocumentUpload } from "./upload";
import WorkspaceSetup from "./WorkspaceSetup.vue";

/**
 * The top of a workspace page while the person has no chat in it (WorkspacePage.vue): for a
 * person who can edit, a card for each setup step still to do. A person who can only ask has
 * none: the workspace's sections under it are the page. The cards go once each step is done,
 * and all the files picked on them are up. The uploads live here, not in the cards, so each
 * file that arrives reaches the page, and a file the server refused keeps its reason in view
 * after the last card left, until the next upload.
 *
 * A workspace with nothing set up sits a little lower on a wide screen. As the last card
 * goes, the setup fades and folds up, so the sections under it rise with it rather than jump.
 * The status line, for screen readers, stays after the cards: it says what each step added, and
 * when the workspace is set up. Share saves each change while it is open, so what it did is
 * said once it closes: the status line is outside the dialog, which screen readers keep to.
 */
/** `dragging`: files are dragged over the page, and a drop anywhere on it comes here (WorkspacePage.vue). */
const props = defineProps<{ workspace: WorkspaceDetail; dragging?: boolean }>();
const emit = defineEmits<{
	instructions: [];
	connectors: [];
	share: [];
	dashboards: [];
	documents: [documents: WorkspaceDocument[]];
	browseSources: [];
	finished: [];
}>();

const steps = computed(() => setupSteps(props.workspace, dashboardsFeature.value.enabled));
const { uploading, errors, upload } = useDocumentUpload(
	() => props.workspace.id,
	() => props.workspace.documents,
	(documents) => emit("documents", documents),
	{ onMultiUpload: () => emit("browseSources") },
);
const toDo = computed(() => steps.value.some((step) => !step.done) || uploading.value > 0);

const ADDED: Record<SetupStepKey, string> = {
	instructions: "Instructions added.",
	documents: "Sources added.",
	connectors: "Connector added.",
	people: "People added.",
	dashboards: "Dashboard added.",
};
const doneKeys = computed(() => steps.value.filter((step) => step.done).map((step) => step.key));
const announcement = ref("");
watch([doneKeys, toDo], ([now, wanted], [before, wanted0]) => {
	const parts = now
		.filter((key) => !before.includes(key))
		.map((key) => (key === "people" && props.workspace.orgAccess !== "none" ? "Shared with everyone in the organisation." : ADDED[key]));
	if (wanted0 && !wanted) parts.push("Workspace set up.");
	if (parts.length) announce(parts.join(" "));
});

/** Words to say once the dialog that made the change closes. */
let held = "";
watch(
	() => workspaceDialog.open,
	(open) => {
		if (open || !held) return;
		say(held);
		held = "";
	},
);

function announce(text: string) {
	if (workspaceDialog.open) held = text;
	else say(text);
}

/** The same words again would change nothing in the status line, and nothing would be read: empty it first. */
function say(text: string) {
	if (announcement.value !== text) return void (announcement.value = text);
	announcement.value = "";
	void nextTick(() => (announcement.value = text));
}

/**
 * The last card takes its button with it, and the whole setup goes. If focus was there, or
 * comes back there from the dialog or file picker that did the step, it falls to the page:
 * the message box takes it (`finished`), since asking is what is left to do. Focus elsewhere
 * stays. Share is still open when its step is done: the wait starts once it closes.
 */
const REFOCUS_MS = 800;
const setup = ref<SetupHandle>();
let focusLeaves = false;
let refocusFrame = 0;
// Before the setup unmounts, while it can still say where focus is.
watch(toDo, (now) => !now && (focusLeaves = setup.value?.holdsFocus() ?? false), { flush: "pre" });
let stopWaiting: (() => void) | undefined;
function refocusAfterLeave() {
	cancelAnimationFrame(refocusFrame);
	stopWaiting?.();
	if (!focusLeaves) return;
	if (workspaceDialog.open) {
		stopWaiting = watch(
			() => workspaceDialog.open,
			(open) => {
				if (open) return;
				stopWaiting?.();
				refocusAfterLeave();
			},
		);
		return;
	}
	focusLeaves = false;
	const until = performance.now() + REFOCUS_MS;
	const check = () => {
		const openDialog = document.querySelector('[role="dialog"]:not([data-state="closed"])');
		if (!openDialog && (document.activeElement === document.body || document.activeElement === null)) return emit("finished");
		if (performance.now() < until) refocusFrame = requestAnimationFrame(check);
	};
	check();
}
onBeforeUnmount(() => {
	cancelAnimationFrame(refocusFrame);
	stopWaiting?.();
});

/** Files dropped on the page around the setup (WorkspacePage.vue) go up here too, so the Sources step counts them. */
defineExpose<UploadHandle>({ upload });
</script>

<template>
	<!-- The page puts 24px between this and the sections; the setup and the errors carry it at their
	     bottom instead (-mb-6), so it folds away with them. -->
	<div v-if="steps.length" class="-mb-6">
		<p class="sr-only" role="status" data-slot="workspace-setup-status">{{ announcement }}</p>
		<Transition
			leave-active-class="grid transition-[grid-template-rows,opacity] duration-[300ms,150ms] ease-out-strong motion-reduce:transition-[opacity] motion-reduce:duration-150 motion-reduce:ease-out-strong [&>*]:min-h-0 [&>*]:overflow-hidden"
			leave-from-class="grid-rows-[1fr]"
			leave-to-class="grid-rows-[0fr] opacity-0 motion-reduce:grid-rows-[1fr]"
			@after-leave="refocusAfterLeave"
		>
			<!-- The padding is a level down from the folding row, which can then fold to nothing. -->
			<div v-if="toDo">
				<div>
					<WorkspaceSetup
						ref="setup"
						:class="errors.length ? 'pb-3' : 'pb-6'"
						:steps="steps"
						:uploading="uploading"
						:upload="upload"
						:dragging="dragging"
						@instructions="emit('instructions')"
						@connectors="emit('connectors')"
						@share="emit('share')"
						@dashboards="emit('dashboards')"
						@ask-next="emit('finished')"
					/>
				</div>
			</div>
		</Transition>
		<ul v-if="errors.length" class="space-y-1 pb-6" role="alert" data-slot="document-upload-errors">
			<li v-for="error in errors" :key="error" class="break-words text-p-sm text-ink-red-6">{{ error }}</li>
		</ul>
	</div>
</template>
