<script setup lang="ts">
import { Button, SettingsRow } from "frappe-ui";
import { computed } from "vue";
import { me, signOut } from "../account";
import ConnectedAppsList from "./ConnectedAppsList.vue";
import PanelBody from "./PanelBody.vue";
import PanelHeader from "./PanelHeader.vue";
import { openSettings } from "./state";

const canUseMcp = computed(() => me.value?.mcp?.enabled === true);
</script>

<template>
	<PanelHeader title="Account" />
	<PanelBody>
		<div v-if="me" class="space-y-8">
			<div class="divide-y divide-outline-gray-1">
				<SettingsRow title="Signed in as" :description="me.user.email">
					<Button icon-left="lucide-log-out" label="Sign out" @click="signOut" />
				</SettingsRow>
				<SettingsRow v-if="canUseMcp" title="MCP server" description="Copy your OAuth endpoint URL, customize read-only or toolset filters, and manage connected apps.">
					<Button icon-right="lucide-arrow-right" label="Open MCP server" @click="openSettings('mcp-server')" />
				</SettingsRow>
			</div>

			<!-- Always keep Connected apps reachable when MCP server tab is hidden (e.g. after role demotion). -->
			<ConnectedAppsList v-if="!canUseMcp" />
		</div>
	</PanelBody>
</template>
