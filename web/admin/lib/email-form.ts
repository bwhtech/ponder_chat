import { dialog, toast } from "frappe-ui";
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from "vue";
import { SEND_EMAIL } from "../../../shared/email-tool";
import { appName, DEFAULT_APP_NAME } from "../../brand";
import { admin, ApiError, unwrap, type EmailData, type EmailProvider, type SmtpSecurity } from "../api";
import { viewer } from "../store";

/**
 * State and actions for Admin Settings → Outgoing email (server/email/EmailSettings.ts).
 * Shared by EmailPanel (desktop header Save/Discard) and Settings.vue (mobile sticky Save/Discard bar),
 * mirroring useSettingsForm() in settings-form.ts.
 */
export type EmailField = "host" | "port" | "fromEmail" | "username" | "password" | "testTo";

export const EMAIL_PROVIDERS: { value: EmailProvider; label: string; subtitle: string }[] = [
	{ value: "outlook", label: "Outlook", subtitle: "Microsoft 365" },
	{ value: "gmail", label: "Gmail", subtitle: "Google" },
	{ value: "custom", label: "Custom", subtitle: "Any server" },
];

export const PROVIDER_LABELS: Record<EmailProvider, string> = {
	outlook: "Outlook",
	gmail: "Gmail",
	custom: "Custom SMTP",
};

export const PRESET_SERVERS: Record<Exclude<EmailProvider, "custom">, { host: string; port: number; tls: SmtpSecurity }> = {
	outlook: { host: "smtp.office365.com", port: 587, tls: "starttls" },
	gmail: { host: "smtp.gmail.com", port: 587, tls: "starttls" },
};

export const SECURITY_OPTIONS: { label: string; value: SmtpSecurity }[] = [
	{ label: "STARTTLS", value: "starttls" },
	{ label: "SSL / TLS", value: "implicit" },
	{ label: "None", value: "none" },
];

const EMAIL_RE = /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/;
const HOST_RE = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i;

const SERVER_FIELD_OF: Record<string, EmailField> = {
	host: "host",
	port: "port",
	"from-email": "fromEmail",
	username: "username",
	password: "password",
	"auth-failed": "password",
};

export type TestBanner =
	| {
			kind: "ok";
			to: string;
			via: "smtp" | "cloudflare";
			provider: string | null;
			host: string | null;
			stale: boolean;
			forDraft: boolean;
			fingerprint: string;
	  }
	| { kind: "error"; message: string; stale: boolean };

type EmailAction = "idle" | "saving" | "removing" | "testing";
type RawTestResult =
	| { kind: "ok"; to: string; via: "smtp" | "cloudflare"; provider: string | null; host: string | null; forDraft: boolean; fingerprint: string }
	| { kind: "error"; message: string; fingerprint: string };

export function useEmailForm() {
	const data = ref<EmailData | null>(null);
	const loadError = ref("");

	const provider = ref<EmailProvider>("outlook");
	const senderName = ref("");
	const fromEmail = ref("");
	const host = ref("");
	const port = ref("587");
	const tls = ref<SmtpSecurity>("starttls");
	const username = ref("");
	const password = ref("");
	const testTo = ref(viewer.value?.user.email ?? "");

	const action = ref<EmailAction>("idle");
	const saving = computed(() => action.value === "saving");
	const removing = computed(() => action.value === "removing");
	const testing = computed(() => action.value === "testing");
	const savingChatEmail = ref(false);
	/** The switch of the send_email Tool, the same row as on the Tools page. null until it loads. */
	const chatEmailEnabled = ref<boolean | null>(null);
	const chatEmailError = ref("");
	const busy = computed(() => action.value !== "idle");

	const errors = ref<Partial<Record<EmailField, string>>>({});
	const portNote = ref("");
	const rawTestResult = ref<RawTestResult | null>(null);
	let requestSeq = 0;
	let updatingPortFromSecurity = false;

	/** Optional hook set by EmailSettings.vue to focus and scroll the first invalid input into view. */
	let focusFieldHook: ((field: EmailField) => void) | null = null;
	function setFocusHandler(handler: ((field: EmailField) => void) | null) {
		focusFieldHook = handler;
	}

	function clearError(field: EmailField) {
		if (errors.value[field] === undefined) return;
		const next = { ...errors.value };
		delete next[field];
		errors.value = next;
	}

	// Clear only the edited field's error so unrelated validation messages stay visible.
	watch(host, () => clearError("host"));
	watch(port, () => {
		clearError("port");
		if (!updatingPortFromSecurity) portNote.value = "";
	});
	watch(fromEmail, () => clearError("fromEmail"));
	watch(username, () => clearError("username"));
	watch(password, () => clearError("password"));
	watch(testTo, () => clearError("testTo"));
	watch(
		() => viewer.value?.user.email,
		(viewerEmail) => {
			if (testTo.value === "" && viewerEmail !== undefined && viewerEmail !== "") testTo.value = viewerEmail;
		},
	);

	function hydrate(loaded: EmailData) {
		data.value = loaded;
		errors.value = {};
		portNote.value = "";
		if (loaded.smtp) {
			provider.value = loaded.smtp.provider;
			senderName.value = loaded.smtp.senderName;
			fromEmail.value = loaded.smtp.fromEmail;
			host.value = loaded.smtp.provider === "custom" ? loaded.smtp.host : "";
			port.value = String(loaded.smtp.port);
			tls.value = loaded.smtp.tls;
			username.value = loaded.smtp.provider === "custom" && loaded.smtp.username !== loaded.smtp.fromEmail ? loaded.smtp.username : "";
		} else {
			provider.value = "outlook";
			senderName.value = "";
			fromEmail.value = "";
			host.value = "";
			port.value = "587";
			tls.value = "starttls";
			username.value = "";
		}
		password.value = "";
	}

	/** Apart from the sender's settings: a failure here must not hide them. */
	async function loadChatEmail() {
		chatEmailError.value = "";
		chatEmailEnabled.value = null;
		try {
			const { tools } = await unwrap(admin.tools.$get());
			const tool = tools.find(({ name }) => name === SEND_EMAIL);
			if (!tool) throw new Error("This setting could not load.");
			chatEmailEnabled.value = tool.enabled;
		} catch (e) {
			chatEmailError.value = (e as Error).message;
		}
	}

	async function load() {
		void loadChatEmail();
		loadError.value = "";
		data.value = null;
		try {
			hydrate(await unwrap(admin.email.$get()));
		} catch (e) {
			loadError.value = (e as Error).message;
		}
	}
	void load();

	const defaultName = computed(() => appName.value || data.value?.defaultSenderName || DEFAULT_APP_NAME);
	const effectiveSenderName = computed(() => senderName.value.trim() || defaultName.value);
	const effectiveHost = computed(() => (provider.value === "custom" ? host.value.trim().toLowerCase() : PRESET_SERVERS[provider.value].host));
	const effectivePort = computed(() => (provider.value === "custom" ? Number(port.value.trim()) : PRESET_SERVERS[provider.value].port));
	const effectiveTls = computed<SmtpSecurity>(() => (provider.value === "custom" ? tls.value : PRESET_SERVERS[provider.value].tls));
	const effectiveLogin = computed(() => (provider.value === "custom" ? username.value.trim() || fromEmail.value.trim() : fromEmail.value.trim()));

	const matchesSavedConnection = computed(() => {
		const saved = data.value?.smtp;
		if (!saved || saved.passwordUnreadable) return false;
		return (
			saved.provider === provider.value &&
			saved.host === effectiveHost.value &&
			saved.port === effectivePort.value &&
			saved.username.toLowerCase() === effectiveLogin.value.toLowerCase()
		);
	});

	const passwordRequired = computed(() => !matchesSavedConnection.value);

	const isDirty = computed(() => {
		const saved = data.value?.smtp;
		if (!saved) {
			return Boolean(
				senderName.value.trim() ||
				fromEmail.value.trim() ||
				password.value ||
				(provider.value === "custom" && (host.value.trim() || username.value.trim() || port.value.trim() !== "587" || tls.value !== "starttls")),
			);
		}
		const savedUser = saved.provider === "custom" && saved.username !== saved.fromEmail ? saved.username : "";
		const savedHost = saved.provider === "custom" ? saved.host : "";
		return (
			provider.value !== saved.provider ||
			senderName.value.trim() !== saved.senderName ||
			fromEmail.value.trim().toLowerCase() !== saved.fromEmail.toLowerCase() ||
			(provider.value === "custom" &&
				(host.value.trim().toLowerCase() !== savedHost.toLowerCase() ||
					port.value.trim() !== String(saved.port) ||
					tls.value !== saved.tls ||
					username.value.trim() !== savedUser)) ||
			Boolean(password.value)
		);
	});

	// Warn before closing/reloading the browser tab while unsaved email edits exist.
	const onBeforeUnload = (event: BeforeUnloadEvent) => {
		if (!isDirty.value) return;
		event.preventDefault();
	};
	if (typeof addEventListener === "function") addEventListener("beforeunload", onBeforeUnload);
	onBeforeUnmount(() => {
		if (typeof removeEventListener === "function") removeEventListener("beforeunload", onBeforeUnload);
	});

	/**
	 * Deterministic fingerprint of the active form configuration, so a saved config only keeps a
	 * green test banner if the exact tested settings were saved without further edits.
	 */
	const currentFingerprint = computed(() => {
		const normalizedPassword = password.value
			? provider.value === "gmail"
				? password.value.replace(/\s+/g, "")
				: password.value
			: matchesSavedConnection.value
				? "__saved__"
				: "";
		return JSON.stringify([
			provider.value,
			effectiveHost.value,
			effectivePort.value,
			effectiveTls.value,
			fromEmail.value.trim().toLowerCase(),
			effectiveLogin.value.toLowerCase(),
			senderName.value.trim(),
			normalizedPassword,
		]);
	});

	/** Derived banner state: staleness stays in sync automatically whenever any form field changes. */
	const testResult = computed<TestBanner | null>(() => {
		const raw = rawTestResult.value;
		if (!raw) return null;
		const stale = raw.fingerprint !== currentFingerprint.value;
		if (raw.kind === "ok") return { ...raw, stale };
		return { kind: "error", message: raw.message, stale };
	});

	/**
	 * Save is enabled whenever there are unsaved changes (not blocked on missing fields), so
	 * clicking Save on an incomplete draft immediately surfaces and focuses inline field errors.
	 */
	const canSave = computed(() => Boolean(data.value) && !busy.value && isDirty.value);

	/** What clicking "Send test" will actually exercise — never ambiguous. */
	const testTarget = computed<"unsaved" | "saved-smtp" | "cloudflare" | "none">(() => {
		if (!data.value) return "none";
		if (isDirty.value) return "unsaved";
		if (data.value.source === "smtp") return "saved-smtp";
		if (data.value.source === "cloudflare") return "cloudflare";
		return "none";
	});

	/** Enabled whenever a saved sender exists or a draft has been started; validation explains anything missing. */
	const canTest = computed(() => Boolean(data.value) && !busy.value && testTarget.value !== "none");

	function selectProvider(next: EmailProvider) {
		if (busy.value || provider.value === next) return;
		provider.value = next;
		// Never carry an entered password across different mail providers.
		password.value = "";
		errors.value = {};
		portNote.value = "";
	}

	function setSecurity(next: string) {
		if (busy.value) return;
		const security = next as SmtpSecurity;
		const before = tls.value;
		tls.value = security;
		portNote.value = "";
		const defaultPorts: Record<SmtpSecurity, string> = { starttls: "587", implicit: "465", none: "25" };
		const labels: Record<SmtpSecurity, string> = { starttls: "STARTTLS", implicit: "SSL / TLS", none: "unencrypted SMTP" };
		if (port.value.trim() === defaultPorts[before] && defaultPorts[security] !== port.value.trim()) {
			updatingPortFromSecurity = true;
			port.value = defaultPorts[security];
			portNote.value = `Port updated to ${port.value} for ${labels[security]}.`;
			void nextTick(() => {
				updatingPortFromSecurity = false;
			});
		}
	}

	function discard() {
		if (!data.value || busy.value) return;
		hydrate(data.value);
		rawTestResult.value = null;
	}

	function validateSmtp(): EmailField | null {
		const next: Partial<Record<EmailField, string>> = {};
		if (provider.value === "custom") {
			const trimmedHost = host.value.trim();
			if (!trimmedHost || !HOST_RE.test(trimmedHost)) next.host = "Enter a valid SMTP server host name.";
			const parsedPort = Number(port.value.trim());
			if (!port.value.trim() || !Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
				next.port = "Port must be 1–65535.";
			}
		}
		if (!EMAIL_RE.test(fromEmail.value.trim())) next.fromEmail = "Enter a valid email address.";
		if (passwordRequired.value && !password.value) {
			next.password = provider.value === "gmail" ? "Enter your Google App Password." : "Enter the SMTP password.";
		}
		errors.value = { ...errors.value, ...next };
		const order: EmailField[] = ["fromEmail", "host", "port", "username", "password"];
		return order.find((field) => Boolean(next[field])) ?? null;
	}

	function buildSmtpPayload() {
		return {
			provider: provider.value,
			...(provider.value === "custom" && {
				host: host.value.trim(),
				port: Number(port.value.trim()),
				tls: tls.value,
				...(username.value.trim() && { username: username.value.trim() }),
			}),
			fromEmail: fromEmail.value.trim(),
			senderName: senderName.value.trim(),
			...(password.value && { password: password.value }),
		};
	}

	async function save() {
		if (!data.value || busy.value || !isDirty.value) return;
		const firstInvalid = validateSmtp();
		if (firstInvalid) {
			focusFieldHook?.(firstInvalid);
			return;
		}
		const submittedFingerprint = currentFingerprint.value;
		const matchesFreshTest = testResult.value?.kind === "ok" && !testResult.value.stale && testResult.value.fingerprint === submittedFingerprint;

		action.value = "saving";
		const mySeq = ++requestSeq;
		errors.value = {};
		try {
			const saved = await unwrap(admin.email.smtp.$put({ json: buildSmtpPayload() }), "The email settings could not be saved. Try again.");
			if (mySeq !== requestSeq) return;
			hydrate(saved);
			// Only preserve a green test banner if the exact tested settings were saved; never make a stale test look fresh.
			if (matchesFreshTest && rawTestResult.value?.kind === "ok") {
				rawTestResult.value = { ...rawTestResult.value, forDraft: false, fingerprint: currentFingerprint.value };
			} else {
				rawTestResult.value = null;
			}
			toast.success("Email settings saved");
		} catch (e) {
			if (mySeq !== requestSeq) return;
			const field = e instanceof ApiError ? SERVER_FIELD_OF[e.errors[0] ?? ""] : undefined;
			if (field) {
				errors.value = { ...errors.value, [field]: (e as Error).message };
				focusFieldHook?.(field);
			} else {
				toast.error((e as Error).message);
			}
		} finally {
			action.value = "idle";
		}
	}

	async function doRemove() {
		if (busy.value) return;
		action.value = "removing";
		const mySeq = ++requestSeq;
		errors.value = {};
		try {
			const next = await unwrap(admin.email.smtp.$delete(), "The email settings could not be removed. Try again.");
			if (mySeq !== requestSeq) return;
			hydrate(next);
			rawTestResult.value = null;
			toast.success("Email account removed");
		} catch (e) {
			if (mySeq === requestSeq) toast.error((e as Error).message);
		} finally {
			action.value = "idle";
		}
	}

	function confirmRemove() {
		if (!data.value?.smtp || busy.value) return;
		const fallback = data.value.cloudflareFrom
			? `${appName.value} will fall back to Cloudflare (${data.value.cloudflareFrom}).`
			: "Sign-in codes and invites will stop sending by email until you set up another server.";
		const dirtyNote = isDirty.value ? " Your unsaved changes will also be discarded." : "";
		dialog.confirm({
			title: "Remove email account?",
			message: `Remove ${data.value.smtp.fromEmail} (${PROVIDER_LABELS[data.value.smtp.provider]})? ${fallback}${dirtyNote}`,
			confirmLabel: "Remove",
			theme: "red",
			onConfirm: doRemove,
		});
	}

	async function sendTest() {
		if (!data.value || busy.value) return;
		const target = testTarget.value;
		if (target === "none") {
			rawTestResult.value = { kind: "error", message: "Add an email account above before sending a test.", fingerprint: currentFingerprint.value };
			return;
		}
		if (target === "unsaved") {
			const firstInvalid = validateSmtp();
			if (firstInvalid) {
				focusFieldHook?.(firstInvalid);
				return;
			}
		}
		const recipient = testTo.value.trim();
		if (!EMAIL_RE.test(recipient)) {
			errors.value = { ...errors.value, testTo: "Enter a valid recipient email address." };
			focusFieldHook?.("testTo");
			return;
		}

		const testedFingerprint = currentFingerprint.value;
		action.value = "testing";
		const mySeq = ++requestSeq;
		rawTestResult.value = null;
		try {
			const json = {
				to: recipient,
				...(target === "unsaved" || target === "saved-smtp" ? { smtp: buildSmtpPayload() } : {}),
			};
			const result = await unwrap(admin.email.test.$post({ json }), "The test email could not be sent. Try again.");
			if (mySeq !== requestSeq) return;
			rawTestResult.value = {
				kind: "ok",
				to: result.to,
				via: result.via,
				provider: result.provider,
				host: result.host,
				forDraft: target === "unsaved",
				fingerprint: testedFingerprint,
			};
		} catch (e) {
			if (mySeq !== requestSeq) return;
			const message = (e as Error).message;
			const field = e instanceof ApiError ? SERVER_FIELD_OF[e.errors[0] ?? ""] : undefined;
			if (field) {
				errors.value = { ...errors.value, [field]: message };
				focusFieldHook?.(field);
			}
			rawTestResult.value = { kind: "error", message, fingerprint: testedFingerprint };
		} finally {
			action.value = "idle";
		}
	}

	async function setChatEmailEnabled(enabled: boolean) {
		if (chatEmailEnabled.value === null || savingChatEmail.value) return;
		const before = chatEmailEnabled.value;
		chatEmailEnabled.value = enabled;
		savingChatEmail.value = true;
		try {
			const tool = await unwrap(admin.tools[":name"].$put({ param: { name: SEND_EMAIL }, json: { enabled } }), "The setting could not be saved. Try again.");
			chatEmailEnabled.value = tool.enabled;
		} catch (e) {
			chatEmailEnabled.value = before;
			toast.error((e as Error).message);
		} finally {
			savingChatEmail.value = false;
		}
	}

	return reactive({
		data,
		loadError,
		provider,
		senderName,
		fromEmail,
		host,
		port,
		tls,
		username,
		password,
		testTo,
		saving,
		removing,
		testing,
		savingChatEmail,
		chatEmailEnabled,
		chatEmailError,
		loadChatEmail,
		busy,
		errors,
		portNote,
		testResult,
		defaultName,
		effectiveSenderName,
		effectiveHost,
		effectivePort,
		effectiveTls,
		matchesSavedConnection,
		passwordRequired,
		isDirty,
		canSave,
		testTarget,
		canTest,
		load,
		selectProvider,
		setSecurity,
		discard,
		save,
		confirmRemove,
		sendTest,
		setChatEmailEnabled,
		setFocusHandler,
	});
}

export type EmailForm = ReturnType<typeof useEmailForm>;
