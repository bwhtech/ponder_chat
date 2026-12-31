<script setup lang="ts">
import { Badge, Button, FormControl, Password, SettingsRow, Skeleton, Switch } from "frappe-ui";
import { computed, inject, onBeforeUnmount, ref } from "vue";
import { appName } from "../../brand";
import EmptyState from "../../EmptyState.vue";
import GmailLogo from "../../GmailLogo.vue";
import OutlookLogo from "../../OutlookLogo.vue";
import { EMAIL_PROVIDERS, PROVIDER_LABELS, SECURITY_OPTIONS, type EmailField, type EmailForm } from "../lib/email-form";
import { date } from "../lib/format";
import { SETTINGS_TAB_KEY } from "../lib/settings-guard";
import { SWITCH_TOUCH } from "../lib/touch";

/**
 * Outgoing email settings (server/email/EmailSettings.ts): configure Outlook / Microsoft 365,
 * Gmail / Google Workspace, or a custom SMTP server, set the sender name used in From headers,
 * sign-in codes and invites, preview how emails appear to recipients, and send a test email.
 *
 * Callers own the Save/Discard controls and pass `form`: EmailPanel renders them in the desktop
 * panel header, and Settings.vue renders a sticky bottom bar on mobile while edits are unsaved.
 */
const props = defineProps<{ form: EmailForm; heading?: boolean }>();
const form = props.form;

const root = ref<HTMLElement | null>(null);
const switchSettingsTab = inject(SETTINGS_TAB_KEY, null);

function openBranding() {
	if (switchSettingsTab) {
		switchSettingsTab("branding");
		return;
	}
	document.getElementById("branding-app-name")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

const FIELD_SELECTOR: Record<EmailField, string> = {
	fromEmail: '[data-field="fromEmail"] input',
	host: '[data-field="host"] input',
	port: '[data-field="port"] input',
	username: '[data-field="username"] input',
	password: '[data-field="password"] input',
	testTo: '[data-field="testTo"] input',
};

form.setFocusHandler((field) => {
	const input = root.value?.querySelector<HTMLInputElement>(FIELD_SELECTOR[field]);
	if (!input) return;
	input.scrollIntoView({ behavior: "smooth", block: "center" });
	input.focus();
});
onBeforeUnmount(() => form.setFocusHandler(null));

const statusBadge = computed(() => {
	const current = form.data;
	if (!current) return null;
	if (current.smtp?.passwordUnreadable) return { theme: "red" as const, label: "Password needs updating" };
	if (current.source === "smtp") return { theme: "green" as const, label: "Configured" };
	if (current.source === "cloudflare") return { theme: "blue" as const, label: "Active" };
	return { theme: "gray" as const, label: "Not set up" };
});

const savedDisplayName = computed(() => form.data?.smtp?.senderName || form.defaultName);

const savedTlsLabel = computed(() => {
	const tls = form.data?.smtp?.tls;
	if (tls === "implicit") return "SSL / TLS";
	if (tls === "starttls") return "STARTTLS";
	return "No encryption";
});

const savedAuditLine = computed(() => {
	const saved = form.data?.smtp;
	if (!saved?.updatedAt) return "";
	return `Updated ${date(saved.updatedAt)} by ${saved.updatedBy ?? "an admin"}`;
});

const emailPlaceholder = computed(() => {
	if (form.provider === "outlook") return "notifications@company.com";
	if (form.provider === "gmail") return "you@gmail.com";
	return "notifications@example.com";
});

const passwordLabel = computed(() => (form.provider === "gmail" ? "App password" : "Password"));
const passwordPlaceholder = computed(() => {
	if (form.matchesSavedConnection) return "Leave blank to keep";
	if (form.provider === "gmail") return "16-character app password";
	return "Enter password";
});

const passwordHelp = computed(() => {
	if (form.data?.smtp?.passwordUnreadable && form.data.smtp.provider === form.provider) {
		return "The saved password can't be read because the server key changed. Enter it again.";
	}
	if (form.matchesSavedConnection) return "Saved encrypted on this server.";
	if (form.provider === "gmail") return "Required. Spaces are stripped automatically.";
	if (form.provider === "outlook") return "Required. Mailbox or Microsoft 365 app password.";
	return "Required. Password or provider API key.";
});

const testTargetNote = computed(() => {
	if (form.testTarget === "unsaved") return "Uses your unsaved changes. Testing doesn't save.";
	if (form.testTarget === "saved-smtp") return "Uses your saved email account above.";
	if (form.testTarget === "cloudflare") {
		return `Uses the server's Cloudflare sender. Enter details above to test ${PROVIDER_LABELS[form.provider]}.`;
	}
	if (form.provider === "gmail") return "Add an email address and app password above to send a test.";
	if (form.provider === "custom") return "Add your SMTP host, email address and password above to send a test.";
	return "Add an email address and password above to send a test.";
});

const chatEmailDescription = computed(() => {
	if (form.chatEmailError) return form.chatEmailError;
	if (form.data?.source === "none") return "Configure an email sender above before people can send emails from chat.";
	return "Lets people email themselves files and summaries from chat, after approving each one.";
});
</script>

<template>
	<div ref="root" class="space-y-4 pt-3">
		<EmptyState v-if="form.loadError" icon="lucide-circle-alert" title="The email settings could not load" :body="form.loadError" alert>
			<Button label="Try again" @click="form.load" />
		</EmptyState>
		<template v-else>
			<section class="space-y-2.5">
				<h2 v-if="heading" class="text-base-semibold text-ink-gray-9">Outgoing email</h2>

				<!-- Current sender summary: honest status badge, provider mark, structured identity + transport + audit lines. -->
				<div class="rounded-6 border px-4 py-3" :class="form.data?.smtp?.passwordUnreadable ? 'border-outline-red-2' : 'border-outline-gray-2'">
					<div v-if="!form.data" class="flex items-center justify-between gap-3">
						<div class="space-y-1.5">
							<Skeleton class="h-4 w-32 rounded-4" />
							<Skeleton class="h-3.5 w-56 rounded-4" />
						</div>
						<Skeleton class="h-5 w-20 rounded-4" />
					</div>
					<div v-else class="flex items-start gap-3">
						<span class="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-4 border border-outline-gray-2 bg-surface-base dark:bg-surface-gray-2" aria-hidden="true">
							<OutlookLogo v-if="form.data.smtp?.provider === 'outlook'" class="size-[18px]" />
							<GmailLogo v-else-if="form.data.smtp?.provider === 'gmail'" class="size-[18px]" />
							<span v-else-if="form.data.smtp?.provider === 'custom'" class="lucide-server size-[18px] text-ink-gray-6" />
							<span v-else class="lucide-mail size-[18px] text-ink-gray-5" />
						</span>
						<div class="min-w-0 flex-1 space-y-1">
							<div class="flex flex-wrap items-center justify-between gap-2">
								<span class="text-base-medium text-ink-gray-9">Current sender</span>
								<Badge v-if="statusBadge" :theme="statusBadge.theme" :label="statusBadge.label" variant="subtle" />
							</div>

							<template v-if="form.data.smtp && !form.data.smtp.passwordUnreadable">
								<p class="text-sm text-ink-gray-8 [overflow-wrap:anywhere]">
									<span class="font-medium text-ink-gray-9">{{ savedDisplayName }}</span>
									<span class="ml-1 font-mono text-xs text-ink-gray-6 dark:text-ink-gray-7">&lt;{{ form.data.smtp.fromEmail }}&gt;</span>
								</p>
								<div class="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-ink-gray-6 dark:text-ink-gray-7">
									<span class="whitespace-nowrap">{{ PROVIDER_LABELS[form.data.smtp.provider] }}<span class="ml-1.5" aria-hidden="true">·</span></span>
									<span class="min-w-0 font-mono [overflow-wrap:anywhere]">{{ form.data.smtp.host }}:{{ form.data.smtp.port }}</span>
									<span class="whitespace-nowrap rounded-2 bg-surface-gray-2 px-1.5 py-0.5 text-[11px] font-medium text-ink-gray-7">{{ savedTlsLabel }}</span>
								</div>
								<p v-if="savedAuditLine" class="text-xs text-ink-gray-5 dark:text-ink-gray-6">{{ savedAuditLine }}</p>
							</template>
							<p v-else-if="form.data.smtp?.passwordUnreadable" class="text-pretty text-sm text-ink-red-7">
								The saved password for <span class="font-mono text-xs">{{ form.data.smtp.fromEmail }}</span> can't be read because the server's encryption secret changed. Re-enter
								it below and save.
							</p>
							<p
								v-else-if="form.data.source === 'cloudflare' && form.data.cloudflareFrom"
								class="text-pretty text-sm text-ink-gray-6 dark:text-ink-gray-7 [overflow-wrap:anywhere]"
							>
								Cloudflare (<span class="font-mono text-xs text-ink-gray-7">{{ form.data.cloudflareFrom }}</span
								>) from the server environment. Saving an account below overrides it.
							</p>
							<p v-else class="text-pretty text-sm text-ink-gray-6 dark:text-ink-gray-7">No email server configured. Sign-in codes and invites are logged on the server.</p>
						</div>
					</div>
				</div>
			</section>

			<!-- Single flat card for Mail provider, Credentials, Live preview, and Test delivery (no nested cards). -->
			<section class="space-y-4 rounded-6 border border-outline-gray-2 p-4">
				<div v-if="!form.data" class="space-y-4">
					<div class="grid grid-cols-3 gap-2">
						<Skeleton class="h-14 rounded-6" />
						<Skeleton class="h-14 rounded-6" />
						<Skeleton class="h-14 rounded-6" />
					</div>
					<div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
						<Skeleton class="h-11 rounded-4" />
						<Skeleton class="h-11 rounded-4" />
					</div>
					<Skeleton class="h-11 w-full rounded-4" />
				</div>

				<template v-else>
					<form class="space-y-4" @submit.prevent="form.save">
						<!-- Provider selector using native radios for complete keyboard & screen-reader support. -->
						<fieldset class="space-y-2" :disabled="form.busy">
							<legend class="text-xs-medium text-ink-gray-6 dark:text-ink-gray-7">Mail provider</legend>
							<div class="grid grid-cols-3 gap-2">
								<label
									v-for="item in EMAIL_PROVIDERS"
									:key="item.value"
									class="relative flex cursor-pointer flex-col items-center gap-1.5 rounded-6 border px-2 py-2.5 text-center transition-colors [&:has(:focus-visible)]:ring-2 [&:has(:focus-visible)]:ring-outline-gray-5 sm:flex-row sm:items-center sm:gap-2.5 sm:px-3 sm:text-left"
									:class="[
										form.provider === item.value
											? 'border-outline-gray-9 bg-surface-gray-2 dark:border-outline-gray-5 dark:bg-surface-gray-3'
											: 'border-outline-gray-2 bg-surface-base hover:border-outline-gray-4 dark:bg-surface-gray-1 dark:hover:border-outline-gray-4',
										form.busy && 'pointer-events-none opacity-60',
									]"
								>
									<input type="radio" name="email-provider" class="sr-only" :value="item.value" :checked="form.provider === item.value" @change="form.selectProvider(item.value)" />
									<span v-if="form.provider === item.value" class="lucide-check absolute right-2 top-2 size-3 text-ink-gray-8" aria-hidden="true" />
									<OutlookLogo v-if="item.value === 'outlook'" class="size-5 shrink-0" />
									<GmailLogo v-else-if="item.value === 'gmail'" class="size-5 shrink-0" />
									<span v-else class="lucide-server size-5 shrink-0 text-ink-gray-7" aria-hidden="true" />
									<span class="min-w-0 flex-1 leading-tight">
										<span class="block text-sm-semibold text-ink-gray-9">{{ item.label }}</span>
										<span class="mt-0.5 hidden text-xs text-ink-gray-6 dark:text-ink-gray-7 sm:block">{{ item.subtitle }}</span>
									</span>
								</label>
							</div>

							<p class="text-pretty text-xs leading-relaxed text-ink-gray-6 dark:text-ink-gray-7">
								<template v-if="form.provider === 'outlook'">
									Uses <code class="rounded-2 bg-surface-gray-2 px-1 py-0.5 font-mono text-[11px] text-ink-gray-8">smtp.office365.com:587</code> (STARTTLS) with
									<a
										href="https://learn.microsoft.com/en-us/exchange/clients-and-mobile-in-exchange-online/authenticated-client-smtp-submission"
										target="_blank"
										rel="noreferrer"
										class="inline-flex items-center gap-0.5 text-ink-gray-8 underline underline-offset-2 hover:text-ink-gray-9"
										>SMTP AUTH<span class="lucide-arrow-up-right size-3" aria-hidden="true"
									/></a>
									enabled.
								</template>
								<template v-else-if="form.provider === 'gmail'">
									Uses <code class="rounded-2 bg-surface-gray-2 px-1 py-0.5 font-mono text-[11px] text-ink-gray-8">smtp.gmail.com:587</code> (STARTTLS) with a
									<a
										href="https://myaccount.google.com/apppasswords"
										target="_blank"
										rel="noreferrer"
										class="inline-flex items-center gap-0.5 text-ink-gray-8 underline underline-offset-2 hover:text-ink-gray-9"
										>Google App Password<span class="lucide-arrow-up-right size-3" aria-hidden="true"
									/></a>
									(requires 2FA).
								</template>
								<template v-else> Connect to Amazon SES, Postmark, Mailgun, or any SMTP server. </template>
							</p>
						</fieldset>

						<!-- Balanced two-column identity row (equal heights, no lopsided descriptions). -->
						<div class="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
							<FormControl v-model="form.senderName" label="Sender name" :placeholder="form.defaultName" autocomplete="off" :disabled="form.busy" />
							<div data-field="fromEmail">
								<FormControl
									v-model="form.fromEmail"
									type="email"
									label="Email address"
									:placeholder="emailPlaceholder"
									autocomplete="off"
									spellcheck="false"
									:disabled="form.busy"
									:error="form.errors.fromEmail"
								/>
							</div>
						</div>

						<!-- Custom SMTP server fields separated cleanly by a hairline divider (no nested box). -->
						<div v-if="form.provider === 'custom'" class="space-y-3 border-t border-outline-gray-1 pt-4">
							<div class="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_5.5rem_8.5rem]">
								<div data-field="host">
									<FormControl
										v-model="form.host"
										label="SMTP host"
										placeholder="smtp.example.com"
										autocomplete="off"
										spellcheck="false"
										:disabled="form.busy"
										:error="form.errors.host"
									/>
								</div>
								<div data-field="port">
									<FormControl
										v-model="form.port"
										type="text"
										inputmode="numeric"
										label="Port"
										placeholder="587"
										autocomplete="off"
										:disabled="form.busy"
										:error="form.errors.port"
									/>
								</div>
								<FormControl
									:model-value="form.tls"
									type="select"
									label="Security"
									:options="SECURITY_OPTIONS"
									:disabled="form.busy"
									@update:model-value="(val: unknown) => form.setSecurity(String(val ?? 'starttls'))"
								/>
							</div>
							<p v-if="form.portNote" class="text-xs text-ink-gray-6 dark:text-ink-gray-7">{{ form.portNote }}</p>
							<p v-if="form.tls === 'none'" class="flex items-center gap-1.5 text-xs text-ink-amber-7">
								<span class="lucide-triangle-alert size-3.5 shrink-0" aria-hidden="true" />
								<span>Unencrypted connection — credentials are sent in plain text.</span>
							</p>
						</div>

						<!-- Credentials row: username + password side-by-side for Custom; full-width password for presets. -->
						<div class="grid grid-cols-1 gap-3.5" :class="{ 'sm:grid-cols-2': form.provider === 'custom' }">
							<div v-if="form.provider === 'custom'" data-field="username">
								<FormControl
									v-model="form.username"
									label="SMTP username (optional)"
									placeholder="Same as email address"
									autocomplete="off"
									spellcheck="false"
									description="Defaults to your email address."
									:disabled="form.busy"
									:error="form.errors.username"
								/>
							</div>
							<div data-field="password">
								<Password
									v-model="form.password"
									:label="passwordLabel"
									:placeholder="passwordPlaceholder"
									autocomplete="off"
									:description="passwordHelp"
									:disabled="form.busy"
									:error="form.errors.password"
								/>
							</div>
						</div>

						<!-- High-contrast mini inbox preview using solid tokens in both light and dark modes. -->
						<div class="rounded-5 border border-outline-gray-2 bg-surface-gray-1 px-3.5 py-2.5 dark:bg-surface-gray-2">
							<div class="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-ink-gray-6 dark:text-ink-gray-7">
								<span class="lucide-mail size-3" aria-hidden="true" />
								<span>What recipients see</span>
							</div>
							<div class="mt-1.5 space-y-0.5 text-xs">
								<div class="flex flex-wrap items-baseline gap-x-1.5 [overflow-wrap:anywhere]">
									<span class="text-ink-gray-6 dark:text-ink-gray-7">From:</span>
									<span class="font-medium text-ink-gray-9">{{ form.effectiveSenderName }}</span>
									<span class="font-mono" :class="form.fromEmail.trim() ? 'text-ink-gray-7' : 'italic text-ink-gray-5'"
										>&lt;{{ form.fromEmail.trim() || emailPlaceholder }}&gt;</span
									>
								</div>
								<div class="flex flex-wrap items-baseline gap-x-1.5 [overflow-wrap:anywhere]">
									<span class="text-ink-gray-6 dark:text-ink-gray-7">Subject:</span>
									<span class="text-ink-gray-8">482910 is your OTP for {{ appName }}.</span>
								</div>
							</div>
							<p v-if="form.effectiveSenderName !== appName" class="mt-1.5 text-xs text-ink-gray-6 dark:text-ink-gray-7">
								Subject uses the app name from
								<button
									type="button"
									class="rounded-2 text-ink-gray-8 underline underline-offset-2 hover:text-ink-gray-9 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-outline-gray-5"
									@click="openBranding"
								>
									Branding</button
								>.
							</p>
						</div>

						<!-- Hidden submit button so pressing Enter inside any credential input submits Save cleanly. -->
						<button type="submit" class="sr-only" tabindex="-1" aria-hidden="true">Save email settings</button>
					</form>

					<!-- Test delivery in its own form so pressing Enter in Recipient sends a test instead of saving. -->
					<form class="space-y-2.5 border-t border-outline-gray-1 pt-4" @submit.prevent="form.sendTest">
						<div class="flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-3">
							<span class="text-sm-medium text-ink-gray-9">Test delivery</span>
							<span class="text-pretty text-xs text-ink-gray-6 dark:text-ink-gray-7">{{ testTargetNote }}</span>
						</div>
						<div class="flex flex-col gap-2.5 sm:flex-row sm:items-start">
							<div data-field="testTo" class="min-w-0 flex-1">
								<FormControl
									v-model="form.testTo"
									type="email"
									label="Recipient"
									placeholder="you@example.com"
									autocomplete="email"
									:disabled="form.busy"
									:error="form.errors.testTo"
								/>
							</div>
							<Button
								type="submit"
								class="touch-target shrink-0 sm:mt-[22px]"
								icon-left="lucide-send"
								:label="form.testing ? 'Sending…' : 'Send test'"
								:loading="form.testing"
								:disabled="!form.canTest"
							/>
						</div>

						<div
							v-if="form.testResult"
							:role="form.testResult.kind === 'error' && !form.testResult.stale ? 'alert' : 'status'"
							class="flex flex-col gap-2 rounded-5 px-3 py-2 text-xs sm:flex-row sm:items-center sm:justify-between sm:gap-3"
							:class="
								form.testResult.stale
									? 'border border-outline-gray-2 bg-surface-gray-1 text-ink-gray-7 dark:bg-surface-gray-2'
									: form.testResult.kind === 'ok'
										? 'bg-surface-green-2 text-ink-green-7 dark:bg-surface-green-1'
										: 'border border-outline-red-2 text-ink-red-7'
							"
						>
							<div class="flex min-w-0 flex-1 items-start gap-2">
								<span
									:class="form.testResult.stale ? 'lucide-info' : form.testResult.kind === 'ok' ? 'lucide-circle-check' : 'lucide-circle-alert'"
									class="mt-0.5 size-3.5 shrink-0"
									aria-hidden="true"
								/>
								<span v-if="form.testResult.stale">Settings changed since the last test. Send another test to verify.</span>
								<span v-else-if="form.testResult.kind === 'ok'" class="[overflow-wrap:anywhere]">
									Accepted by {{ form.testResult.host ?? "Cloudflare" }} for <strong>{{ form.testResult.to }}</strong
									>. Check your inbox and spam folder.
								</span>
								<span v-else class="[overflow-wrap:anywhere]">{{ form.testResult.message }}</span>
							</div>
							<Button
								v-if="!heading && !form.testResult.stale && form.testResult.kind === 'ok' && form.testResult.forDraft && form.canSave"
								type="button"
								size="sm"
								class="shrink-0 self-start sm:self-center"
								variant="outline"
								theme="green"
								label="Save these settings"
								:loading="form.saving"
								@click="form.save"
							/>
						</div>
					</form>
				</template>
			</section>

			<!-- The send_email Tool's switch, the same one as on the Tools page (saved at once, independent of the SMTP form above). -->
			<section class="space-y-3 pt-4">
				<h2 class="text-base-semibold text-ink-gray-9">Chat email</h2>
				<div class="divide-y divide-outline-gray-1 rounded-6 border border-outline-gray-2 px-4">
					<SettingsRow title="Send emails from chat" :description="chatEmailDescription">
						<Button v-if="form.chatEmailError" type="button" class="touch-target" label="Try again" @click="form.loadChatEmail" />
						<Skeleton v-else-if="!form.data || form.chatEmailEnabled === null" class="h-5 w-8 rounded-full" />
						<Switch
							v-else
							:model-value="form.chatEmailEnabled"
							:disabled="form.savingChatEmail || form.data.source === 'none'"
							aria-label="Send emails from chat"
							:class="SWITCH_TOUCH"
							@update:model-value="form.setChatEmailEnabled"
						/>
					</SettingsRow>
				</div>
			</section>

			<!-- Quiet danger row separated from Save so destructive removal is deliberate. -->
			<div v-if="form.data?.smtp" class="flex flex-wrap items-center justify-between gap-3 rounded-6 border border-outline-gray-2 px-4 py-3">
				<div class="min-w-0">
					<p class="text-sm-medium text-ink-gray-9">Remove email account</p>
					<p class="text-pretty text-xs text-ink-gray-6 dark:text-ink-gray-7">
						{{
							form.data.cloudflareFrom
								? `Stops using ${form.data.smtp.fromEmail} and falls back to Cloudflare.`
								: `Stops sending sign-in codes and invites via ${form.data.smtp.fromEmail}.`
						}}
					</p>
				</div>
				<Button
					type="button"
					class="touch-target shrink-0"
					variant="subtle"
					theme="red"
					label="Remove"
					:loading="form.removing"
					:disabled="form.busy"
					@click="form.confirmRemove"
				/>
			</div>
		</template>
	</div>
</template>
