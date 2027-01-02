<script setup lang="ts">
import { Button } from "frappe-ui";
import { defineAsyncComponent, onBeforeUnmount, watch } from "vue";
import { loadMe, me, meError } from "./account";
import { brandName } from "./brand";
import { dialogsWanted, loadDialogs } from "./dialogs";
import { loadToasts, toastsWanted } from "./toasts";
import { loadModels } from "./models";
import { isConsentPage } from "./oauth";
import { useThreads } from "./threads";
import { loadWorkspaces } from "./workspaces/store";
import Shell from "./Shell.vue";
import EmptyState from "./EmptyState.vue";

/** Sign-in first, then the signed-in shell. Someone signed in never needs the sign-in page, so it loads only when shown. */
const SignIn = defineAsyncComponent(() => import("./SignIn.vue"));
const ConsentPage = defineAsyncComponent(() => import("./ConsentPage.vue"));
const consentRoute = isConsentPage();
// What frappe-ui's FrappeUIProvider mounts, each only once it is needed: the dialogs' host
// when a dialog opens (dialogs.ts), the toasts' host when a toast shows (toasts.ts).
const Dialogs = defineAsyncComponent(() => loadDialogs().then((module) => module.Dialogs));
const ToastsHost = defineAsyncComponent(() => loadToasts().then((module) => module.ToastsHost));
const { init } = useThreads();
let started = false;

void loadMe();
// Offline at first: ask again when the connection comes back, or on Retry.
const retry = () => me.value === undefined && void loadMe();
addEventListener("online", retry);
onBeforeUnmount(() => removeEventListener("online", retry));
// The threads, the workspaces and the model list load once someone is signed in (skipped on /consent).
watch(
	() => Boolean(me.value),
	(ready) => {
		if (!ready || started || consentRoute) return;
		started = true;
		void init();
		void loadWorkspaces();
		void loadModels();
	},
	// The page may say who is signed in already (boot.ts), before this watch starts.
	{ immediate: true },
);
</script>

<template>
	<Teleport to="body">
		<ToastsHost v-if="toastsWanted" />
	</Teleport>
	<EmptyState v-if="me === undefined && meError" icon="lucide-wifi-off" :title="`Can't reach ${brandName}`" :body="meError" alert class="h-dvh bg-surface-base">
		<Button label="Try again" @click="retry" />
	</EmptyState>
	<div v-else-if="me === undefined" class="h-dvh bg-surface-base" aria-busy="true" />
	<SignIn v-else-if="me === null" />
	<ConsentPage v-else-if="consentRoute" />
	<Shell v-else />
	<Dialogs v-if="dialogsWanted" />
</template>
