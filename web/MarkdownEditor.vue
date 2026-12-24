<script setup lang="ts">
import { markdown } from "@codemirror/lang-markdown";
import { EditorView, type BlockInfo } from "@codemirror/view";
import { CodeEditor, CodeEditorContent, CodeKit, type CodeEditorExposed } from "frappe-ui/code-editor";
import { nextTick, onMounted, useTemplateRef } from "vue";

/**
 * Instructions in frappe-ui's code editor, highlighted as Markdown, with line numbers. Lines
 * wrap, as instructions are mostly prose. A skill's instructions use it in /admin
 * (SkillEdit.vue), and a workspace's in the chat (WorkspaceInstructionsDialog.vue), which
 * loads it with its dialog, as CodeMirror is too large for the first page.
 *
 * A schedule's prompt uses it too (schedules/SchedulePage.vue), `plain`: without line numbers,
 * as a prompt is a short message, not a document, and styled as a form field (red-edged when `invalid`).
 *
 * `label` names the field for screen readers. With `autofocus`, the editor takes the focus
 * when it mounts, with the caret at the end, so the first key adds to the text.
 */
const props = withDefaults(defineProps<{ placeholder: string; label?: string; autofocus?: boolean; plain?: boolean; invalid?: boolean }>(), { label: "Instructions", autofocus: false, plain: false, invalid: false });
const body = defineModel<string>({ required: true });
const code = useTemplateRef<CodeEditorExposed>("code");

/** A click on the line numbers would take the focus from the text: it puts the caret on that line. */
function caretToLine(view: EditorView, line: BlockInfo, event: Event) {
	event.preventDefault();
	view.dispatch({ selection: { anchor: line.from } });
	view.focus();
	return true;
}

const extensions = [
	CodeKit.configure({
		lineNumbers: props.plain ? false : { domEventHandlers: { mousedown: caretToLine } },
		foldGutter: false,
		autocompletion: false,
		placeholder: props.placeholder,
	}),
	EditorView.lineWrapping,
	EditorView.contentAttributes.of({ "aria-label": props.label }),
	markdown(),
	// CodeMirror's own selection colour is a light lavender, which in dark mode sits under light
	// text and hides it. A theme token follows light and dark.
	EditorView.theme({
		"& .cm-selectionLayer .cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground": {
			background: "var(--surface-blue-3)",
		},
	}),
];

// After a tick and a frame, as frappe-ui's Dialog focuses its field then too, so this comes last.
onMounted(() => {
	if (!props.autofocus) return;
	void nextTick(() =>
		requestAnimationFrame(() => {
			const view = code.value?.editor;
			if (!view) return;
			view.focus();
			view.dispatch({ selection: { anchor: view.state.doc.length }, scrollIntoView: true });
		}),
	);
});
</script>

<template>
	<CodeEditor ref="code" v-model="body" :extensions="extensions">
		<CodeEditorContent class="markdown-editor" :class="{ plain, invalid }" />
	</CodeEditor>
</template>

<style scoped>
.markdown-editor {
	--code-bg: var(--surface-gray-1);
	--code-border: var(--outline-gray-2);
	--code-font-size: 13px;
	--code-padding-y: 12px;
	--code-padding-x: 14px;
	/* The text's area fills the box, so a click below the last line puts the caret there. */
	--code-min-height: 100%;
	height: 100%;
}
/* A prompt reads as a message: the page's own type, and no band on the line the caret is in. */
.markdown-editor.plain :deep(.cm-editor .cm-scroller),
.markdown-editor.plain :deep(.cm-editor .cm-content) {
	font-family: inherit;
}
/* In a form it is a field like the others beside it: frappe-ui's subtle surface, no edge at rest, and their 14px. */
.markdown-editor.plain {
	--code-bg: var(--surface-gray-2);
	--code-border: transparent;
	--code-font-size: 14px;
	--code-min-height: 7rem;
}
.markdown-editor.plain.invalid {
	--code-border: var(--outline-red-3);
}
/* It grows with the prompt, from a few lines to about twenty, then scrolls. */
.markdown-editor.plain {
	height: auto;
}
.markdown-editor.plain :deep(.cm-editor) {
	height: auto;
}
.markdown-editor.plain :deep(.cm-editor .cm-scroller) {
	min-height: 7rem;
	max-height: 24rem;
}
.markdown-editor.plain :deep(.cm-editor .cm-activeLine) {
	background-color: transparent;
}
/* Safari on iOS zooms into a field written smaller than 16px, and the editor is one (contenteditable),
   which the 16px rule for inputs on touch screens does not reach. */
@media (pointer: coarse) {
	.markdown-editor,
	.markdown-editor.plain {
		--code-font-size: 16px;
	}
}
</style>
