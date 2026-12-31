<script setup lang="ts">
import type { UIMessage } from "ai";
import { provideToolLabels } from "frappe-ui-ai-elements";
import { computed, provide, watch } from "vue";
import { connectors, loadConnectors } from "./connectors/api";
import { connectorLabel } from "./connectors/labels";
import { CHAT_FILES_KEY, extractChatFiles } from "./email/approval";
import { provideCardSend } from "./genui/actions";
import { loadWorkspaceConnectors, workspaceConnectors } from "./workspaces/connectors";
import { webToolRegistry } from "./tools/builtins";
import { drawWith } from "./tools/drawings";
import * as renderers from "./tools/renderers";
import ToolRenderers from "./tools/ToolRenderers.vue";

/**
 * How a chat's replies show their tool calls, for the transcript inside it (ChatView.vue).
 * Part of the transcript's chunk: a new chat, with no replies, loads none of it. What each
 * Tool draws, and how it stands in the reply, comes from the registry (tools/builtins.ts).
 *
 * A Python run shows its code, what it printed, and the files it made. Searches and page
 * reads are one line each, so they fold with the steps around them. A skill Ponder chose
 * (use_skill) stays a line of its own, so the person sees which skill shaped the reply. An
 * artifact (write_artifact) is a card that opens it in the side panel. Connector steps show
 * as "Linear · Create issue", and a search as what it looked for (connectors/labels.ts). A card
 * (show_ui) draws in the reply, and its buttons send messages through `send`. A reply that
 * found no answer in the workspace's Sources says so in a line (offer_web_search). An answer
 * from the workspace's Sources (ask_sources) is the reply itself, with its citations; a
 * search or a read of them is one line. A new schedule waits on a card of its own, which
 * says when it runs, and so does an email to send (tools/ApprovalCardShell.vue).
 */
const props = defineProps<{ messages: UIMessage[]; workspaceId?: string | null; send?: (text: string) => void }>();

// Only a chat with messages shows connector steps, and this mounts with the first message: the connectors load now.
if (!connectors.value) void loadConnectors().catch(() => undefined);
watch(
	() => props.workspaceId,
	(id) => {
		if (id && !workspaceConnectors.has(id)) void loadWorkspaceConnectors(id).catch(() => undefined);
	},
	{ immediate: true },
);

drawWith(renderers);
provide(
	CHAT_FILES_KEY,
	computed(() => extractChatFiles(props.messages)),
);
provideCardSend((text) => props.send?.(text));
provideToolLabels((name, part) => {
	const tool = webToolRegistry.get(name);
	const ofConnector = (toolName: string, call: typeof part) => connectorLabel(toolName, call, props.workspaceId);
	// Replies from before connector_call called each connector's tool by its own name.
	return tool ? tool.label?.(part, { messages: props.messages, connectorLabel: ofConnector }) : ofConnector(name, part);
});
</script>

<template>
	<ToolRenderers :key="webToolRegistry.snapshot().revision"><slot /></ToolRenderers>
</template>
