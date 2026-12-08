<script setup lang="ts">
import { Button, dialog, FormControl, SettingsRow, toast } from "frappe-ui";
import { computed, inject, onBeforeUnmount, reactive, ref, watch } from "vue";
import {
	appName,
	DEFAULT_APP_NAME,
	isLogoVersions,
	logos,
	logoUrl,
	MAX_APP_NAME_LENGTH,
	setAppName,
	setLogos,
	type Theme,
} from "../../brand";
import { when } from "../../dates";
import { isRecord } from "../../json";
import { SETTINGS_DIRTY_KEY } from "../lib/settings-guard";

/**
 * The organisation's branding (server/branding/Branding.ts):
 * - App name (default "Ponder Chat"), saved via its inline Save button and guarded on navigation.
 * - Light and dark mode logos, where uploads and removals save immediately.
 * Both load in brand.ts before the app mounts, so this panel has no loading state.
 */
const MAX_BYTES = 1024 * 1024;
const ACCEPT = "image/svg+xml,image/png,image/jpeg,image/webp";

const ROWS: { theme: Theme; title: string }[] = [
	{ theme: "light", title: "Light mode" },
	{ theme: "dark", title: "Dark mode" },
];

const savedNameInput = computed(() => (appName.value === DEFAULT_APP_NAME ? "" : appName.value));
const nameInput = ref(savedNameInput.value);
const savingName = ref(false);
// Typing the default name while already on default is not a real change.
const nameDirty = computed(() => (nameInput.value.trim() || DEFAULT_APP_NAME) !== appName.value);

watch(savedNameInput, (next, prev) => {
	if (nameInput.value.trim() === prev) nameInput.value = next;
});

const setDirty = inject(SETTINGS_DIRTY_KEY, null);
watch(nameDirty, (dirty) => setDirty?.("branding", dirty), { immediate: true });

const onBeforeUnload = (event: BeforeUnloadEvent) => {
	if (!nameDirty.value) return;
	event.preventDefault();
};
if (typeof addEventListener === "function") addEventListener("beforeunload", onBeforeUnload);
onBeforeUnmount(() => {
	setDirty?.("branding", false);
	if (typeof removeEventListener === "function") removeEventListener("beforeunload", onBeforeUnload);
});

async function saveAppNameValue(next: string, reset = false) {
	if (savingName.value) return;
	savingName.value = true;
	try {
		const response = await fetch("/api/admin/branding/app-name", {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ appName: next }),
		});
		const answer: unknown = await response.json().catch(() => ({}));
		if (!response.ok || !isRecord(answer) || typeof answer.appName !== "string") {
			throw new Error(isRecord(answer) && typeof answer.error === "string" ? answer.error : "The app name could not be saved. Try again.");
		}
		setAppName(answer.appName);
		nameInput.value = answer.appName === DEFAULT_APP_NAME ? "" : answer.appName;
		toast.success(reset || answer.appName === DEFAULT_APP_NAME ? `Back to ${DEFAULT_APP_NAME}` : "App name saved");
	} catch (error) {
		toast.error(error instanceof Error && error.message !== "Failed to fetch" ? error.message : "The app name could not be saved. Try again.");
	} finally {
		savingName.value = false;
	}
}

function saveName() {
	if (!nameDirty.value) return;
	const trimmed = nameInput.value.trim();
	if (trimmed === "") {
		confirmResetName();
		return;
	}
	void saveAppNameValue(trimmed, false);
}

function confirmResetName() {
	if (savingName.value) return;
	dialog.confirm({
		title: "Use default app name?",
		message: `Change the app name back to ${DEFAULT_APP_NAME} across the sidebar, sign-in page, tab title, and outgoing emails?`,
		confirmLabel: "Use default",
		onConfirm: () => saveAppNameValue("", true),
	});
}

const busy = reactive<Record<Theme, "upload" | "remove" | null>>({ light: null, dark: null });
const inputs = ref<Partial<Record<Theme, HTMLInputElement>>>({});

function description(theme: Theme) {
	const version = logos[theme];
	if (version !== null) return `Set ${when(new Date(version).toISOString())}`;
	if (theme === "dark" && logos.light !== null) return "Uses the light-mode logo";
	return undefined;
}

async function upload(theme: Theme, event: Event) {
	const input = event.target as HTMLInputElement;
	const file = input.files?.[0];
	// The same file again must fire change again.
	input.value = "";
	if (!file) return;
	if (file.size > MAX_BYTES) return void toast.error("The logo is larger than 1 MB.");
	const body = new FormData();
	body.append("file", file);
	await change(theme, "upload", () => fetch(`/api/admin/branding/logo/${theme}`, { method: "PUT", body }), "Logo saved");
}

function remove(theme: Theme) {
	return change(theme, "remove", () => fetch(`/api/admin/branding/logo/${theme}`, { method: "DELETE" }), theme === "dark" ? "Dark mode uses the light-mode logo" : "Back to Ponder's logo");
}

async function change(theme: Theme, kind: "upload" | "remove", send: () => Promise<Response>, done: string) {
	busy[theme] = kind;
	try {
		const response = await send();
		const answer: unknown = await response.json().catch(() => ({}));
		if (!response.ok || !isRecord(answer) || !isLogoVersions(answer.logos)) {
			throw new Error(isRecord(answer) && typeof answer.error === "string" ? answer.error : "The logo could not be saved. Try again.");
		}
		setLogos(answer.logos);
		toast.success(done);
	} catch (error) {
		toast.error(error instanceof Error && error.message !== "Failed to fetch" ? error.message : "The logo could not be saved. Try again.");
	} finally {
		busy[theme] = null;
	}
}
</script>

<template>
	<div class="space-y-8 pt-4">
		<section id="branding-app-name" class="space-y-3">
			<h2 class="text-base-semibold text-ink-gray-9">App name</h2>
			<p class="text-pretty text-p-sm text-ink-gray-6">
				Shown in the sidebar, sign-in page, tab title, and emails. Leave blank for {{ DEFAULT_APP_NAME }}.
			</p>
			<form class="flex flex-col gap-2.5 rounded-6 border border-outline-gray-2 p-4 sm:flex-row sm:items-start" @submit.prevent="saveName">
				<FormControl
					v-model="nameInput"
					class="min-w-0 flex-1"
					label="Name"
					:placeholder="DEFAULT_APP_NAME"
					:maxlength="MAX_APP_NAME_LENGTH"
					autocomplete="off"
					:disabled="savingName"
				/>
				<div v-if="nameDirty || savingName || appName !== DEFAULT_APP_NAME" class="flex items-center gap-2 sm:mt-[22px]">
					<Button
						v-if="nameDirty || savingName"
						type="submit"
						class="touch-target shrink-0"
						variant="solid"
						theme="gray"
						:label="savingName ? 'Saving…' : 'Save'"
						:loading="savingName"
						:disabled="savingName"
					/>
					<Button
						v-if="appName !== DEFAULT_APP_NAME && !nameDirty"
						type="button"
						class="touch-target shrink-0"
						variant="ghost"
						label="Use default"
						:disabled="savingName"
						@click="confirmResetName"
					/>
				</div>
			</form>
		</section>

		<section class="space-y-3">
			<h2 class="text-base-semibold text-ink-gray-9">Logo</h2>
			<p class="text-p-sm text-ink-gray-6">
				Square, up to 1 MB. SVG works best. Uploads save immediately.
			</p>
			<div class="divide-y divide-outline-gray-1 rounded-6 border border-outline-gray-2 px-4">
				<SettingsRow v-for="row in ROWS" :key="row.theme" :title="row.title" :description="description(row.theme)">
					<div class="flex items-center gap-2 [@media(pointer:coarse)]:gap-x-3">
						<!-- Each mode's sidebar colour, whatever the page's theme, so the logo shows as people will see it. -->
						<div
							class="mr-1 grid size-11 shrink-0 place-items-center rounded-7 border"
							:class="row.theme === 'dark' ? 'border-[#383838] bg-[#1a1a1a]' : 'border-[#ededed] bg-[#f8f8f8]'"
							:data-testid="`logo-preview-${row.theme}`"
						>
							<img :src="logoUrl(row.theme)" alt="" class="size-7 rounded-[6px] object-contain" />
						</div>
						<input
							:ref="(element) => (inputs[row.theme] = element as HTMLInputElement)"
							type="file"
							:accept="ACCEPT"
							class="hidden"
							:aria-label="`Logo for ${row.title.toLowerCase()}`"
							@change="upload(row.theme, $event)"
						/>
						<Button
							class="touch-target"
							:label="logos[row.theme] === null ? 'Upload' : 'Replace'"
							:loading="busy[row.theme] === 'upload'"
							:disabled="busy[row.theme] !== null"
							@click="inputs[row.theme]?.click()"
						/>
						<Button
							v-if="logos[row.theme] !== null"
							variant="ghost"
							class="touch-target"
							label="Remove"
							:loading="busy[row.theme] === 'remove'"
							:disabled="busy[row.theme] !== null"
							@click="remove(row.theme)"
						/>
					</div>
				</SettingsRow>
			</div>
		</section>
	</div>
</template>
