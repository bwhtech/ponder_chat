<script setup lang="ts">
import { ref } from "vue";
import { adminViews } from "./tour";
import Screenshot from "./Screenshot.vue";

const current = ref<(typeof adminViews)[number]>(adminViews[0]);
const highlights = [
	["Teams & delegated admins", "Organise people into teams like HR or Ops, share workspaces with whole teams at once, and delegate invites to team admins."],
	["Email or Microsoft 365 SSO", "Run invite-only with 6-digit codes and links, or enforce Microsoft Entra ID locked to your tenant and organisation email domains."],
	["Your logo & audit trail", "Upload light and dark logos for your organisation, publish shared skills, and review an append-only log of every admin change."],
] as const;
</script>
<template>
	<section id="admin" aria-label="Admin controls">
		<div class="wrap admin-layout">
			<div class="section-head">
				<span class="kicker">Admin &amp; governance</span>
				<h2>Control daily limits.<br /><em>Never read chats.</em></h2>
				<p>
					Own an AI platform for your organisation without surprise bills. Every person gets a daily credit allowance tracked against actual OpenRouter spend — and
					<code>/admin</code> reads usage metrics only, never messages or thread titles.
				</p>
			</div>
			<div class="admin-stage">
				<div class="admin-controls">
					<div class="choices">
						<button type="button" v-for="view of adminViews" :key="view.screen" :aria-pressed="current.screen === view.screen" @click="current = view">
							{{ view.label }}
						</button>
					</div>
					<div class="admin-caption" aria-live="polite">
						<h3>{{ current.title }}</h3>
						<p>{{ current.detail }}</p>
					</div>
				</div>
				<div class="admin-preview">
					<Screenshot :key="current.screen" :screen="current.screen" />
				</div>
			</div>
			<dl class="admin-grid">
				<div v-for="[title, detail] in highlights" :key="title">
					<dt>{{ title }}</dt>
					<dd>{{ detail }}</dd>
				</div>
			</dl>
		</div>
	</section>
</template>
