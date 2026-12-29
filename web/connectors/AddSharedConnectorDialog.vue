<script setup lang="ts">
import { Alert, Button, Dialog, LoadingIndicator, Password, TextInput } from "frappe-ui";
import { computed, reactive, ref, watch } from "vue";
import type { AuthKind } from "../../shared/connectors";
import { brandName } from "../brand";
import { toast } from "../toasts";
import type { Header } from "./api";
import ConnectorAvatar from "./ConnectorAvatar.vue";
import HeadersInput from "./HeadersInput.vue";
import { nameFromUrl, safeHost, useConnectorProbe } from "./probe";
import type { SharedConnector, SharedConnectorAdapter } from "./shared";

/**
 * Scope-agnostic add & edit dialog for shared MCP server templates (workspace-level today,
 * org-level tomorrow). Probes the URL with `useConnectorProbe` to detect OAuth / API key /
 * no-auth and lets admins/editors configure optional OAuth app credentials or shared headers.
 */
const open = defineModel<boolean>("open", { default: false });
const props = defineProps<{
	adapter: SharedConnectorAdapter;
	/** Present when editing an existing template; null when adding a new one. */
	connector: SharedConnector | null;
	/**
	 * Only a server that signs in this way can be added, such as OAuth for a Dashboard's
	 * Connector (DashboardFormDialog.vue). Another kind says why, and can't be saved.
	 */
	requireAuth?: AuthKind;
	/** The dialog's title when adding, in place of the scope's own. */
	addTitle?: string;
	/** Opened from the connector's details (SharedConnectorDialog.vue): Back and Save return there. */
	fromDetails?: boolean;
}>();
const emit = defineEmits<{
	saved: [connector: SharedConnector];
	authenticateNow: [connector: SharedConnector];
	back: [];
}>();

type Step = { kind: "form"; error: string } | { kind: "saving" } | { kind: "done"; connector: SharedConnector };

const editing = computed(() => props.connector !== null);
const step = ref<Step>({ kind: "form", error: "" });
const form = reactive({ url: "", name: "", clientId: "", clientSecret: "" });
// For auth === "headers": header names each member fills in when authenticating.
const headerNames = ref<string[]>(["Authorization"]);
// For auth === "none" | "oauth": optional shared headers sent with every member's calls.
const sharedHeaders = ref<Header[]>([]);
const replaceSharedHeaders = ref(false);
const advanced = ref(false);
let nameTyped = false;

const {
	probe,
	result,
	probeLine,
	checkUrl: runCheck,
	cancel: cancelProbe,
	reset: resetProbe,
	seed: seedProbe,
} = useConnectorProbe((url, answer) => {
	if (!nameTyped) form.name = answer.name?.trim() || nameFromUrl(url);
	if (answer.auth === "headers" && !headerNames.value.some((name) => name.trim())) headerNames.value = ["Authorization"];
});

const checkUrl = () => runCheck(form.url);

watch(
	() => [open.value, props.connector?.id] as const,
	([isOpen]) => {
		if (!isOpen) return cancelProbe();
		step.value = { kind: "form", error: "" };
		replaceSharedHeaders.value = false;
		const existing = props.connector;
		if (existing) {
			Object.assign(form, { url: existing.url, name: existing.name, clientId: existing.oauthClientId ?? "", clientSecret: "" });
			headerNames.value = existing.auth === "headers" ? (existing.headerNames.length ? [...existing.headerNames] : ["Authorization"]) : [];
			sharedHeaders.value = existing.auth !== "headers" ? existing.headerNames.map((name) => ({ name, value: "" })) : [];
			advanced.value = Boolean(existing.oauthClientId || (existing.auth !== "headers" && existing.headerNames.length));
			seedProbe(existing.url, { ok: true, transport: existing.transport, auth: existing.auth, name: existing.name, message: "" });
			nameTyped = true;
			return;
		}
		Object.assign(form, { url: "", name: "", clientId: "", clientSecret: "" });
		headerNames.value = ["Authorization"];
		sharedHeaders.value = [];
		advanced.value = false;
		resetProbe();
		nameTyped = false;
	},
	{ immediate: true },
);

watch(
	() => form.url,
	(url, before) => !editing.value && url.trim() !== before?.trim() && checkUrl(),
);

/** The server signs in another way than `requireAuth` asks. */
const wrongAuth = computed(() => Boolean(props.requireAuth && !editing.value && result.value && result.value.auth !== props.requireAuth));

const probeMessage = computed(() => {
	if (probe.value.kind === "failed") return probe.value.message;
	if (probe.value.kind !== "ok") return "";
	if (wrongAuth.value && props.requireAuth === "oauth")
		return "This server doesn't sign in with OAuth. A dashboard needs a Frappe site's MCP server, where each person signs in as themselves.";
	const host = safeHost(probe.value.url);
	if (probe.value.found.auth === "oauth") return `Uses sign-in. Each member authenticates with their own account on ${host}.`;
	if (probe.value.found.auth === "headers") return "Uses an API key. Each member enters their own key to authenticate.";
	return `No sign-in needed. Everyone ${props.adapter.copy.inScope} can use this server.`;
});

const canSave = computed(() => {
	if (step.value.kind !== "form" || !form.name.trim()) return false;
	const answer = result.value;
	if (!answer || wrongAuth.value) return false;
	if (answer.auth === "headers") return headerNames.value.some((name) => name.trim());
	return true;
});

function addHeaderName() {
	headerNames.value = [...headerNames.value, ""];
}

function removeHeaderName(index: number) {
	headerNames.value = headerNames.value.filter((_, i) => i !== index);
}

async function save() {
	const answer = result.value;
	if (!answer || step.value.kind !== "form") return;
	const name = form.name.trim();
	step.value = { kind: "saving" };
	try {
		if (props.connector) {
			const existing = props.connector;
			const filledShared = sharedHeaders.value.filter((row) => row.name.trim() || row.value.trim());
			const updated = await props.adapter.update(existing.id, {
				name,
				...(existing.auth === "headers" && { headerNames: headerNames.value.map((each) => each.trim()).filter(Boolean) }),
				...(existing.auth === "oauth" && {
					clientId: form.clientId.trim(),
					...(form.clientSecret.trim() && { clientSecret: form.clientSecret.trim() }),
				}),
				...(existing.auth !== "headers" && replaceSharedHeaders.value && { headers: filledShared }),
			});
			emit("saved", updated);
			toast.success(`Saved ${updated.name}`);
			leave();
			return;
		}

		const filledShared = sharedHeaders.value.filter((row) => row.name.trim() || row.value.trim());
		const created = await props.adapter.add({
			name,
			url: form.url.trim(),
			transport: answer.transport,
			auth: answer.auth,
			...(answer.auth === "headers" && { headerNames: headerNames.value.map((each) => each.trim()).filter(Boolean) }),
			...(answer.auth !== "headers" && filledShared.length && { headers: filledShared }),
			...(answer.auth === "oauth" && form.clientId.trim() && { clientId: form.clientId.trim(), clientSecret: form.clientSecret.trim() || undefined }),
		});
		emit("saved", created);
		step.value = { kind: "done", connector: created };
	} catch (problem) {
		step.value = { kind: "form", error: problem instanceof Error ? problem.message : "The connector could not be saved." };
	}
}

function leave() {
	open.value = false;
	if (props.fromDetails) emit("back");
}

function authenticateNow() {
	if (step.value.kind !== "done") return;
	const connector = step.value.connector;
	open.value = false;
	emit("authenticateNow", connector);
}

const redirectUrl = `${location.origin}/oauth/mcp/callback`;
function copy(text: string, message: string) {
	void navigator.clipboard?.writeText(text);
	toast.success(message);
}

const dialogTitle = computed(() => {
	if (step.value.kind === "done") return "";
	return editing.value ? `Edit ${props.connector?.name ?? "connector"}` : (props.addTitle ?? props.adapter.copy.addTitle);
});
</script>

<template>
	<Dialog v-model:open="open" :title="dialogTitle" size="lg">
		<Transition
			mode="out-in"
			enter-from-class="translate-y-1 opacity-0 motion-reduce:translate-y-0"
			enter-active-class="transition-[opacity,transform] duration-[180ms] ease-out-strong motion-reduce:transition-opacity"
			leave-to-class="-translate-y-1 opacity-0 motion-reduce:translate-y-0"
			leave-active-class="transition-[opacity,transform] duration-[120ms] ease-out-strong motion-reduce:transition-opacity"
		>
			<!-- Added -->
			<div v-if="step.kind === 'done'" key="done" class="flex flex-col items-center gap-3 py-8 text-center" aria-live="polite">
				<div class="relative">
					<ConnectorAvatar :name="step.connector.name" :icon="step.connector.icon" size="2xl" />
					<span class="absolute -bottom-1 -right-1 flex size-6 items-center justify-center rounded-full bg-surface-green-7 text-white ring-2 ring-[--surface-elevation-1]">
						<span class="lucide-check size-3.5" aria-hidden="true" />
					</span>
				</div>
				<p class="text-lg-semibold text-ink-gray-9">
					{{ step.connector.auth === "none" ? `${step.connector.name} is connected` : `${step.connector.name} added` }}
				</p>
				<p class="max-w-sm text-p-sm text-ink-gray-6">
					<template v-if="step.connector.auth === 'none'">
						{{ step.connector.tools.length }} {{ step.connector.tools.length === 1 ? "tool" : "tools" }}. {{ adapter.copy.readyDescription }}
					</template>
					<template v-else>
						{{ adapter.copy.addedDescription(step.connector.name) }}
					</template>
				</p>
				<div class="mt-2 flex gap-2">
					<Button v-if="step.connector.auth !== 'none'" label="Done" @click="open = false" />
					<Button
						v-if="step.connector.auth !== 'none'"
						variant="solid"
						theme="gray"
						:icon-left="step.connector.auth === 'headers' ? 'lucide-key-round' : 'lucide-log-in'"
						label="Authenticate now"
						data-slot="connector-auth-btn"
						@click="authenticateNow"
					/>
					<Button v-else variant="solid" theme="gray" label="Done" @click="open = false" />
				</div>
			</div>

			<!-- Form -->
			<form
				v-else
				key="form"
				class="space-y-4 [&_[data-slot=description]]:text-xs [&_[data-slot=label]]:font-medium [&_[data-slot=label]]:text-ink-gray-8"
				@submit.prevent="canSave && save()"
			>
				<Alert v-if="step.kind === 'form' && step.error" theme="red" :title="step.error" />

				<div v-if="editing && connector" class="space-y-1">
					<p class="text-sm font-medium text-ink-gray-8">Server URL</p>
					<div class="flex items-center gap-2 rounded-4 border border-outline-gray-1 bg-surface-gray-1 px-2.5 py-1.5">
						<span class="min-w-0 flex-1 truncate font-mono text-xs text-ink-gray-7" :title="connector.url">{{ connector.url }}</span>
						<Button variant="ghost" size="sm" icon="lucide-copy" aria-label="Copy the server URL" class="touch-target" @click="copy(connector.url, 'Copied the server URL')" />
					</div>
					<p class="text-xs text-ink-gray-6">The URL can't be changed. To use another one, add a new connector.</p>
				</div>

				<div v-else class="space-y-1.5">
					<TextInput v-model="form.url" label="Server URL" type="url" placeholder="https://mcp.example.com/mcp" required autocomplete="off" />
					<p v-if="probe.kind === 'checking'" class="flex items-center gap-2 text-p-sm text-ink-gray-6"><LoadingIndicator class="size-3.5" /> Checking the server…</p>
					<p
						v-else-if="probe.kind !== 'idle'"
						class="flex items-start gap-2 text-p-sm"
						:class="wrongAuth ? 'text-ink-red-6' : probeLine.tone"
						aria-live="polite"
						data-slot="connector-probe"
					>
						<span :class="wrongAuth ? 'lucide-circle-alert' : probeLine.icon" class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
						<span>{{ probeMessage }}</span>
						<Button v-if="probe.kind === 'failed'" variant="ghost" size="sm" label="Check again" class="-my-1 ml-auto shrink-0" @click="checkUrl" />
					</p>
					<p v-else class="text-xs text-ink-gray-6">Address of a remote MCP server.</p>
				</div>

				<TextInput
					v-model="form.name"
					label="Name"
					placeholder="e.g. Linear"
					:description="`How this connector appears ${adapter.copy.inScope}.`"
					required
					maxlength="60"
					@input="nameTyped = true"
				/>

				<div v-if="result?.auth === 'headers'" class="space-y-2">
					<div>
						<p class="text-sm font-medium text-ink-gray-8">API key headers</p>
						<p class="text-xs text-ink-gray-6">Header names each member fills in with their own key when they authenticate.</p>
					</div>
					<div v-for="(_, index) in headerNames" :key="index" class="flex items-center gap-2">
						<TextInput v-model="headerNames[index]" placeholder="Authorization" aria-label="Header name" autocomplete="off" class="min-w-0 flex-1" />
						<Button v-if="headerNames.length > 1" variant="ghost" icon="lucide-x" aria-label="Remove header" @click="removeHeaderName(index)" />
					</div>
					<Button size="sm" variant="subtle" icon-left="lucide-plus" label="Add header" @click="addHeaderName" />
				</div>

				<div v-if="!result || result.auth !== 'headers'">
					<Button variant="ghost" size="sm" label="Advanced" class="-ml-2" :aria-expanded="advanced" @click="advanced = !advanced">
						<template #prefix>
							<span
								class="lucide-chevron-right size-3.5 transition-transform duration-150 ease-out-strong motion-reduce:transition-none"
								:class="advanced ? 'rotate-90' : ''"
								aria-hidden="true"
							/>
						</template>
					</Button>
					<div
						class="grid transition-[grid-template-rows,opacity] duration-200 ease-out-strong motion-reduce:transition-none"
						:class="advanced ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'"
					>
						<div class="overflow-hidden" :inert="!advanced || undefined">
							<div class="mt-3 space-y-4 rounded-5 border border-outline-gray-1 p-4">
								<div v-if="!result || result.auth === 'oauth'" class="space-y-3">
									<div>
										<p class="text-base-medium text-ink-gray-8">OAuth app</p>
										<p class="text-p-sm text-ink-gray-6">Only if this server needs a pre-registered OAuth client. Leave blank when {{ brandName }} can register itself.</p>
									</div>
									<div class="flex items-center gap-2 rounded-4 bg-surface-gray-1 px-2.5 py-1.5 text-xs">
										<span class="shrink-0 text-ink-gray-6">Redirect URL</span>
										<code class="min-w-0 flex-1 truncate font-mono text-ink-gray-7">{{ redirectUrl }}</code>
										<Button
											variant="ghost"
											size="sm"
											icon="lucide-copy"
											aria-label="Copy the redirect URL"
											class="touch-target"
											@click="copy(redirectUrl, 'Copied the redirect URL')"
										/>
									</div>
									<div class="grid gap-3 sm:grid-cols-2">
										<TextInput v-model="form.clientId" label="Client ID" autocomplete="off" />
										<Password
											v-model="form.clientSecret"
											label="Client secret"
											:placeholder="editing && connector?.oauthClientId ? 'Leave blank to keep saved secret' : ''"
											autocomplete="off"
										/>
									</div>
								</div>
								<div class="space-y-3">
									<div class="flex items-center justify-between gap-2">
										<div>
											<p class="text-base-medium text-ink-gray-8">Shared headers</p>
											<p class="text-p-sm text-ink-gray-6">Optional headers sent with every member's requests. Saved encrypted.</p>
										</div>
										<Button v-if="editing && !replaceSharedHeaders" size="sm" variant="subtle" label="Replace headers" @click="replaceSharedHeaders = true" />
									</div>
									<HeadersInput v-if="!editing || replaceSharedHeaders" v-model="sharedHeaders" />
									<p v-else-if="connector?.headerNames.length" class="text-p-sm text-ink-gray-6">Configured: {{ connector.headerNames.join(", ") }}</p>
									<p v-else class="text-p-sm text-ink-gray-6">None configured.</p>
								</div>
							</div>
						</div>
					</div>
				</div>

				<p class="text-xs text-ink-gray-6">Only add servers your team trusts. Tool results are sent to the model.</p>

				<div class="flex gap-2 pt-2" :class="fromDetails ? 'justify-between' : 'justify-end'">
					<Button v-if="fromDetails" icon-left="lucide-chevron-left" label="Back" :disabled="step.kind === 'saving'" @click="leave" />
					<Button v-else variant="ghost" label="Cancel" @click="leave" />
					<Button type="submit" variant="solid" theme="gray" :label="editing ? 'Save' : 'Add connector'" :loading="step.kind === 'saving'" :disabled="!canSave" />
				</div>
			</form>
		</Transition>
	</Dialog>
</template>
