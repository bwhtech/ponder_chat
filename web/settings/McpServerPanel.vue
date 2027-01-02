<script setup lang="ts">
import { Badge, Button, Switch, TabButtons } from "frappe-ui";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { MCP_PATH, type McpToolset } from "../../shared/mcp-auth";
import { me } from "../account";
import { SWITCH_TOUCH } from "../admin/lib/touch";
import { brandName } from "../brand";
import ConnectedAppsList from "./ConnectedAppsList.vue";
import PanelBody from "./PanelBody.vue";
import PanelHeader from "./PanelHeader.vue";
import { MCP_SERVER_INTRO } from "./state";

type ClientTab = "claude" | "cursor" | "codex" | "oauth";

const CLIENT_TABS: { value: ClientTab; label: string }[] = [
	{ value: "claude", label: "Claude Code" },
	{ value: "cursor", label: "Cursor" },
	{ value: "codex", label: "Codex" },
	{ value: "oauth", label: "Generic OAuth" },
];

const readOnly = ref(false);
const clientTab = ref<ClientTab>("claude");
const copiedUrl = ref(false);
const copiedSnippet = ref(false);

const availableToolsets = computed<McpToolset[]>(() => me.value?.mcp?.toolsets ?? []);
const toolCount = computed(() => me.value?.mcp?.toolCount ?? 0);
const selectedToolsets = ref<McpToolset[]>([...availableToolsets.value]);

watch(
	availableToolsets,
	(next) => {
		const valid = selectedToolsets.value.filter((item) => next.includes(item));
		selectedToolsets.value = valid.length > 0 ? valid : [...next];
	},
	{ immediate: true },
);

const isNarrowedToolsets = computed(() => selectedToolsets.value.length > 0 && selectedToolsets.value.length < availableToolsets.value.length);

const mcpUrl = computed(() => {
	const base = `${location.origin}${MCP_PATH}`;
	const parts: string[] = [];
	if (readOnly.value) parts.push("read_only=true");
	if (isNarrowedToolsets.value) parts.push(`toolsets=${selectedToolsets.value.join(",")}`);
	return parts.length > 0 ? `${base}?${parts.join("&")}` : base;
});

const serverSlug = computed(() => {
	const slug = brandName.value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
	return slug || "mcp-server";
});

const setupSnippet = computed(() => {
	const url = mcpUrl.value;
	if (clientTab.value === "claude") return `claude mcp add --transport http ${serverSlug.value} "${url}"`;
	if (clientTab.value === "cursor") return JSON.stringify({ mcpServers: { [serverSlug.value]: { url } } }, null, 2);
	if (clientTab.value === "codex") return `codex mcp add ${serverSlug.value} --url "${url}"`;
	return [
		`Endpoint:  ${url}`,
		"Transport: Streamable HTTP (OAuth 2.1 + PKCE)",
		"Discovery: /.well-known/oauth-protected-resource/mcp",
		"Auth:      Sign in via browser consent — no static API key",
	].join("\n");
});

const toolCountLabel = computed(() => {
	const total = `${toolCount.value} ${toolCount.value === 1 ? "tool" : "tools"}`;
	return readOnly.value || isNarrowedToolsets.value ? `${total} · filtered` : total;
});

function toggleToolset(toolset: McpToolset) {
	if (selectedToolsets.value.includes(toolset)) {
		if (selectedToolsets.value.length <= 1) return;
		selectedToolsets.value = selectedToolsets.value.filter((item) => item !== toolset);
		return;
	}
	selectedToolsets.value = availableToolsets.value.filter((item) => item === toolset || selectedToolsets.value.includes(item));
}

function resetFilters() {
	readOnly.value = false;
	selectedToolsets.value = [...availableToolsets.value];
}

let urlTimer: ReturnType<typeof setTimeout> | undefined;
let snippetTimer: ReturnType<typeof setTimeout> | undefined;

async function copyText(text: string, which: "url" | "snippet") {
	try {
		await navigator.clipboard.writeText(text);
		if (which === "url") {
			copiedUrl.value = true;
			clearTimeout(urlTimer);
			urlTimer = setTimeout(() => (copiedUrl.value = false), 2000);
		} else {
			copiedSnippet.value = true;
			clearTimeout(snippetTimer);
			snippetTimer = setTimeout(() => (copiedSnippet.value = false), 2000);
		}
	} catch {
		if (which === "url") copiedUrl.value = false;
		else copiedSnippet.value = false;
	}
}

onBeforeUnmount(() => {
	clearTimeout(urlTimer);
	clearTimeout(snippetTimer);
});
</script>

<template>
	<PanelHeader title="MCP server" :description="MCP_SERVER_INTRO">
		<template v-if="toolCount > 0" #actions>
			<Badge :label="toolCountLabel" variant="subtle" theme="green" size="sm" />
		</template>
	</PanelHeader>
	<PanelBody>
		<div v-if="me" class="space-y-6 pt-5">
			<!-- Endpoint URL + live query narrowing builder -->
			<section class="space-y-3">
				<div class="flex flex-wrap items-baseline justify-between gap-2">
					<h3 class="text-base-semibold text-ink-gray-9">Server URL</h3>
					<span class="text-xs text-ink-gray-5">Sign-in happens via browser OAuth — no API key needed</span>
				</div>

				<div class="flex items-center gap-2 rounded-4 border border-outline-gray-1 bg-surface-gray-1 px-3 py-2">
					<code data-slot="mcp-url" class="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-xs text-ink-gray-9">{{ mcpUrl }}</code>
					<Button
						variant="solid"
						theme="gray"
						size="sm"
						:icon-left="copiedUrl ? 'lucide-check' : 'lucide-copy'"
						:label="copiedUrl ? 'Copied' : 'Copy URL'"
						@click="copyText(mcpUrl, 'url')"
					/>
				</div>

				<div class="space-y-3 rounded-5 border border-outline-gray-1 bg-surface-gray-1 p-3.5">
					<div class="flex items-center justify-between gap-4">
						<div class="min-w-0">
							<div class="text-sm-medium text-ink-gray-9">
								Read-only mode
								<code class="ml-1 font-mono text-xs font-normal text-ink-gray-5">?read_only=true</code>
							</div>
							<p class="mt-0.5 text-p-xs text-ink-gray-6">Hides write tools at the server so agents can inspect without modifying anything.</p>
						</div>
						<Switch v-model="readOnly" size="sm" aria-label="Read-only mode" :class="SWITCH_TOUCH" />
					</div>

					<div v-if="availableToolsets.length > 1" class="space-y-2 border-t border-outline-gray-1 pt-3">
						<div class="flex items-center justify-between gap-2">
							<span class="text-xs-medium text-ink-gray-7">Toolsets included in URL</span>
							<div class="flex items-center gap-2">
								<span class="text-xs text-ink-gray-5">
									{{ isNarrowedToolsets ? `${selectedToolsets.length} of ${availableToolsets.length}` : "All available" }}
								</span>
								<Button v-if="readOnly || isNarrowedToolsets" variant="ghost" size="xs" label="Reset" @click="resetFilters" />
							</div>
						</div>
						<div class="flex flex-wrap gap-1.5">
							<button
								v-for="toolset in availableToolsets"
								:key="toolset"
								type="button"
								:aria-pressed="selectedToolsets.includes(toolset)"
								:data-toolset="toolset"
								class="inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition-colors"
								:class="
									selectedToolsets.includes(toolset)
										? 'border-outline-gray-4 bg-surface-elevation-3 font-medium text-ink-gray-9 shadow-sm'
										: 'border-outline-gray-2 bg-surface-base text-ink-gray-6 hover:bg-surface-gray-2'
								"
								@click="toggleToolset(toolset)"
							>
								<span :class="selectedToolsets.includes(toolset) ? 'lucide-check' : 'lucide-plus'" class="size-3" aria-hidden="true" />
								<span>{{ toolset }}</span>
							</button>
						</div>
					</div>
				</div>
			</section>

			<!-- Quick setup snippets -->
			<section class="space-y-2.5">
				<h3 class="text-base-semibold text-ink-gray-9">Quick setup</h3>
				<TabButtons v-model="clientTab" :options="CLIENT_TABS" />
				<div class="flex items-start gap-2 rounded-4 border border-outline-gray-1 bg-surface-gray-1 p-3">
					<pre data-slot="mcp-snippet" class="min-w-0 flex-1 overflow-x-auto whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-ink-gray-9">{{
						setupSnippet
					}}</pre>
					<Button
						variant="subtle"
						size="xs"
						:icon-left="copiedSnippet ? 'lucide-check' : 'lucide-copy'"
						:label="copiedSnippet ? 'Copied' : 'Copy'"
						@click="copyText(setupSnippet, 'snippet')"
					/>
				</div>
			</section>

			<!-- Built-in MCP skill & privacy note -->
			<div class="flex items-start gap-2.5 rounded-5 border border-outline-gray-1 bg-surface-gray-1 px-3.5 py-3 text-p-sm text-ink-gray-7">
				<span class="lucide-sparkles mt-0.5 size-4 shrink-0 text-ink-gray-6" aria-hidden="true" />
				<p>
					<span class="font-medium text-ink-gray-9">Built-in playbook &amp; privacy:</span>
					Agents can load the <code class="rounded-1 border border-outline-gray-1 bg-surface-base px-1 py-0.5 font-mono text-xs">platform-admin</code> MCP skill for maintenance
					workflows. Chat messages, thread contents, private workspaces, and raw credentials are never exposed over
					<code class="rounded-1 border border-outline-gray-1 bg-surface-base px-1 py-0.5 font-mono text-xs">/mcp</code>.
				</p>
			</div>

			<!-- Connected OAuth apps -->
			<ConnectedAppsList />
		</div>
	</PanelBody>
</template>
