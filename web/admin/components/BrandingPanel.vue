<script setup lang="ts">
import PanelBody from "../../settings/PanelBody.vue";
import PanelHeader from "../../settings/PanelHeader.vue";
import BrandingSettings from "./BrandingSettings.vue";

/** The Branding tab of the settings dialog: app name (with its own inline Save) and light/dark logos. */
</script>

<template>
	<PanelHeader title="Branding" />
	<PanelBody>
		<BrandingSettings />
	</PanelBody>
</template>
