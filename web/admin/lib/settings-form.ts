import { dialog, toast } from "frappe-ui";
import { computed, reactive, ref } from "vue";
import { MAX_DOCUMENT_MB, MAX_FILE_MB, MIN_FILE_MB } from "../../../shared/file-size";
import { admin, unwrap, type Admin, type KeyStatus, type Settings } from "../api";
import { settings } from "../store";
import { creditValue, money } from "./format";

/**
 * The General settings: the credit and file size fields with their checks and Save, how PDFs are read,
 * Auto's cost level, the summary, title and suggestions models and Schedules (each saved as soon as it changes), the OpenRouter key's status, and the admins. The settings dialog (desktop) and the Settings page (phones)
 * each make one, which loads the saved values. Reactive, so a template reads
 * `form.defaultCredits` and binds `v-model` to it.
 */
export function useSettingsForm() {
	const saved = ref<Settings | null>(null);
	const admins = ref<Admin[]>([]);
	const openRouterKey = ref<KeyStatus | null>(null);
	const defaultCredits = ref("");
	const perUsd = ref("");
	/** Empty for no limit. */
	const orgCredits = ref("");
	const maxFileMb = ref("");
	const maxDocumentMb = ref("");
	const pdfTextOnServer = ref(true);
	const savingPdf = ref(false);
	const compactionModel = ref("");
	const savingModel = ref(false);
	const titleModel = ref("");
	const savingTitleModel = ref(false);
	const suggestionsModel = ref("");
	const savingSuggestionsModel = ref(false);
	const suggestionsUseChatModel = ref(false);
	const savingSuggestionsChatModel = ref(false);
	const autoCostTier = ref<AutoCostTier>("medium");
	const savingTier = ref(false);
	const schedulesEnabled = ref(true);
	const maxSchedulesPerUser = ref(10);
	const savingSchedules = ref(false);
	const timezone = ref("");
	const savingTimezone = ref(false);
	const models = ref<{ label: string; value: string }[]>([]);
	const saving = ref(false);
	/** Until the saved values load, no control shows: a default there would read as the setting. */
	const status = ref<{ kind: "loading" } | { kind: "loaded" } | { kind: "error"; message: string }>({ kind: "loading" });
	const loading = computed(() => status.value.kind !== "loaded");
	const loadError = computed(() => (status.value.kind === "error" ? status.value.message : ""));

	async function load() {
		status.value = { kind: "loading" };
		try {
			const data = await unwrap(admin.settings.$get());
			show(data);
			admins.value = data.admins;
			openRouterKey.value = data.openRouterKey;
			models.value = data.models.map((model: { id: string; name: string }) => ({ label: model.name, value: model.id }));
			status.value = { kind: "loaded" };
		} catch (e) {
			status.value = { kind: "error", message: (e as Error).message };
		}
	}

	function show(next: Settings) {
		saved.value = {
			defaultDailyCredits: next.defaultDailyCredits,
			creditsPerUsd: next.creditsPerUsd,
			orgDailyCredits: next.orgDailyCredits,
			pdfTextOnServer: next.pdfTextOnServer,
			compactionModel: next.compactionModel,
			titleModel: next.titleModel,
			suggestionsModel: next.suggestionsModel,
			suggestionsUseChatModel: next.suggestionsUseChatModel,
			autoCostTier: next.autoCostTier,
			schedulesEnabled: next.schedulesEnabled,
			maxSchedulesPerUser: next.maxSchedulesPerUser,
			timezone: next.timezone,
			maxFileMb: next.maxFileMb,
			maxDocumentMb: next.maxDocumentMb,
			chatEmailEnabled: next.chatEmailEnabled,
		};
		Object.assign(settings, saved.value);
		schedulesEnabled.value = next.schedulesEnabled;
		maxSchedulesPerUser.value = next.maxSchedulesPerUser;
		timezone.value = next.timezone;
		pdfTextOnServer.value = next.pdfTextOnServer;
		compactionModel.value = next.compactionModel;
		titleModel.value = next.titleModel;
		suggestionsModel.value = next.suggestionsModel;
		suggestionsUseChatModel.value = next.suggestionsUseChatModel;
		autoCostTier.value = next.autoCostTier;
		defaultCredits.value = String(next.defaultDailyCredits);
		perUsd.value = String(next.creditsPerUsd);
		orgCredits.value = next.orgDailyCredits === null ? "" : String(next.orgDailyCredits);
		maxFileMb.value = String(next.maxFileMb);
		maxDocumentMb.value = String(next.maxDocumentMb);
	}

	const wholeNumber = (value: string, min: number) => {
		const n = Number(value);
		return value.trim() !== "" && Number.isInteger(n) && n >= min;
	};
	const defaultError = computed(() => (wholeNumber(defaultCredits.value, 0) ? "" : "Enter a whole number, 0 or more."));
	const perUsdError = computed(() => (wholeNumber(perUsd.value, 1) ? "" : "Enter a whole number, 1 or more."));
	const orgError = computed(() => (orgCredits.value.trim() === "" || wholeNumber(orgCredits.value, 0) ? "" : "Enter a whole number, or leave it empty."));

	const inRange = (value: string, max: number) => (wholeNumber(value, MIN_FILE_MB) && Number(value) <= max ? "" : `Enter a whole number from ${MIN_FILE_MB} to ${max}.`);
	const maxFileMbError = computed(() => inRange(maxFileMb.value, MAX_FILE_MB));
	const maxDocumentMbError = computed(() => inRange(maxDocumentMb.value, MAX_DOCUMENT_MB));

	const valueChanged = computed(() => perUsd.value !== String(saved.value?.creditsPerUsd));
	const creditsChanged = computed(() => defaultCredits.value !== String(saved.value?.defaultDailyCredits) || valueChanged.value);
	const orgChanged = computed(() => orgCredits.value.trim() !== String(saved.value?.orgDailyCredits ?? ""));
	const maxFileMbChanged = computed(() => maxFileMb.value !== String(saved.value?.maxFileMb));
	const maxDocumentMbChanged = computed(() => maxDocumentMb.value !== String(saved.value?.maxDocumentMb));
	const changed = computed(() => creditsChanged.value || orgChanged.value || maxFileMbChanged.value || maxDocumentMbChanged.value);
	const canSave = computed(
		() => Boolean(saved.value) && changed.value && !defaultError.value && !perUsdError.value && !orgError.value && !maxFileMbError.value && !maxDocumentMbError.value,
	);

	async function apply() {
		saving.value = true;
		try {
			if (maxFileMbChanged.value) {
				const limit = await unwrap(admin.settings["max-file-size"].$put({ json: { mb: Number(maxFileMb.value) } }));
				if (saved.value) saved.value.maxFileMb = limit.maxFileMb;
				settings.maxFileMb = limit.maxFileMb;
			}
			if (maxDocumentMbChanged.value) {
				const limit = await unwrap(admin.settings["max-document-size"].$put({ json: { mb: Number(maxDocumentMb.value) } }));
				if (saved.value) saved.value.maxDocumentMb = limit.maxDocumentMb;
				settings.maxDocumentMb = limit.maxDocumentMb;
			}
			// Shown once both are saved: a failed second one keeps the fields as typed, for Save again.
			let next: Settings | undefined;
			if (creditsChanged.value) next = await unwrap(admin.settings.$put({ json: { defaultDailyCredits: Number(defaultCredits.value), creditsPerUsd: Number(perUsd.value) } }));
			if (orgChanged.value) next = await unwrap(admin.settings["org-daily-credits"].$put({ json: { credits: orgCredits.value.trim() === "" ? null : Number(orgCredits.value) } }));
			if (next) show(next);
			toast.success("Settings saved");
		} finally {
			saving.value = false;
		}
	}

	function save() {
		if (!canSave.value || !saved.value) return;
		if (!valueChanged.value) return void apply().catch((e: Error) => toast.error(e.message));
		// A new credit value changes what every limit is worth, today's use included.
		const before = creditValue(saved.value.creditsPerUsd);
		const after = creditValue(Number(perUsd.value));
		const budget = money(Number(defaultCredits.value) / Number(perUsd.value));
		dialog.confirm({
			title: "Change what a credit is worth?",
			message: `One credit goes from ${before} to ${after}. Limits keep their numbers, so a default of ${defaultCredits.value} credits becomes ${budget} a day. Today's use is counted again at the new value.`,
			confirmLabel: "Change it",
			onConfirm: apply,
		});
	}

	/** The switch saves at once; a failure puts it back. */
	async function setPdfReading(onServer: boolean) {
		if (!saved.value) return;
		pdfTextOnServer.value = onServer;
		savingPdf.value = true;
		try {
			const next = await unwrap(admin.settings["pdf-reading"].$put({ json: { onServer } }));
			if (saved.value) saved.value.pdfTextOnServer = next.pdfTextOnServer;
			settings.pdfTextOnServer = next.pdfTextOnServer;
			pdfTextOnServer.value = next.pdfTextOnServer;
			toast.success(onServer ? "PDFs are read on this server" : "PDFs go to the model");
		} catch (e) {
			pdfTextOnServer.value = !onServer;
			toast.error((e as Error).message);
		} finally {
			savingPdf.value = false;
		}
	}

	/** The select saves at once; a failure puts it back. */
	async function setCompactionModel(model: string) {
		if (!saved.value || !model || model === saved.value.compactionModel) return;
		const before = saved.value.compactionModel;
		compactionModel.value = model;
		savingModel.value = true;
		try {
			const next = await unwrap(admin.settings["compaction-model"].$put({ json: { model } }));
			if (saved.value) saved.value.compactionModel = next.compactionModel;
			settings.compactionModel = next.compactionModel;
			compactionModel.value = next.compactionModel;
			toast.success("Summary model saved");
		} catch (e) {
			compactionModel.value = before;
			toast.error((e as Error).message);
		} finally {
			savingModel.value = false;
		}
	}

	/** The select saves at once; a failure puts it back. */
	async function setTitleModel(model: string) {
		if (!saved.value || !model || model === saved.value.titleModel) return;
		const before = saved.value.titleModel;
		titleModel.value = model;
		savingTitleModel.value = true;
		try {
			const next = await unwrap(admin.settings["title-model"].$put({ json: { model } }));
			if (saved.value) saved.value.titleModel = next.titleModel;
			settings.titleModel = next.titleModel;
			titleModel.value = next.titleModel;
			toast.success("Title model saved");
		} catch (e) {
			titleModel.value = before;
			toast.error((e as Error).message);
		} finally {
			savingTitleModel.value = false;
		}
	}

	/** The select saves at once; a failure puts it back. */
	async function setSuggestionsModel(model: string) {
		if (!saved.value || !model || model === saved.value.suggestionsModel) return;
		const before = saved.value.suggestionsModel;
		suggestionsModel.value = model;
		savingSuggestionsModel.value = true;
		try {
			const next = await unwrap(admin.settings["suggestions-model"].$put({ json: { model } }));
			if (saved.value) saved.value.suggestionsModel = next.suggestionsModel;
			settings.suggestionsModel = next.suggestionsModel;
			suggestionsModel.value = next.suggestionsModel;
			toast.success("Suggestions model saved");
		} catch (e) {
			suggestionsModel.value = before;
			toast.error((e as Error).message);
		} finally {
			savingSuggestionsModel.value = false;
		}
	}

	/** The switch saves at once; a failure puts it back. */
	async function setSuggestionsUseChatModel(on: boolean) {
		if (!saved.value) return;
		suggestionsUseChatModel.value = on;
		savingSuggestionsChatModel.value = true;
		try {
			const next = await unwrap(admin.settings["suggestions-chat-model"].$put({ json: { on } }));
			if (saved.value) saved.value.suggestionsUseChatModel = next.suggestionsUseChatModel;
			settings.suggestionsUseChatModel = next.suggestionsUseChatModel;
			suggestionsUseChatModel.value = next.suggestionsUseChatModel;
			toast.success(on ? "Suggestions use the chat's model" : "Suggestions use DeepSeek V4.1 Flash");
		} catch (e) {
			suggestionsUseChatModel.value = !on;
			toast.error((e as Error).message);
		} finally {
			savingSuggestionsChatModel.value = false;
		}
	}

	/** The select saves at once; a failure puts it back. */
	async function setAutoCostTier(tier: AutoCostTier) {
		if (!saved.value || tier === saved.value.autoCostTier) return;
		const before = saved.value.autoCostTier;
		autoCostTier.value = tier;
		savingTier.value = true;
		try {
			const next = await unwrap(admin.settings["auto-cost-tier"].$put({ json: { tier } }));
			if (saved.value) saved.value.autoCostTier = next.autoCostTier;
			settings.autoCostTier = next.autoCostTier;
			autoCostTier.value = next.autoCostTier;
			toast.success("Auto cost level saved");
		} catch (e) {
			autoCostTier.value = before;
			toast.error((e as Error).message);
		} finally {
			savingTier.value = false;
		}
	}

	/** Both save at once; a failure puts them back. */
	async function saveSchedules(change: { enabled: boolean } | { max: number }) {
		if (!saved.value) return;
		const before = { enabled: saved.value.schedulesEnabled, max: saved.value.maxSchedulesPerUser };
		if ("enabled" in change) schedulesEnabled.value = change.enabled;
		else maxSchedulesPerUser.value = change.max;
		savingSchedules.value = true;
		try {
			const next = await unwrap("enabled" in change ? admin.settings.schedules.$put({ json: change }) : admin.settings["max-schedules"].$put({ json: change }));
			if (saved.value) Object.assign(saved.value, { schedulesEnabled: next.schedulesEnabled, maxSchedulesPerUser: next.maxSchedulesPerUser });
			Object.assign(settings, { schedulesEnabled: next.schedulesEnabled, maxSchedulesPerUser: next.maxSchedulesPerUser });
			schedulesEnabled.value = next.schedulesEnabled;
			maxSchedulesPerUser.value = next.maxSchedulesPerUser;
			toast.success("enabled" in change ? (change.enabled ? "Schedules are on" : "Schedules are off") : "Schedule limit saved");
		} catch (e) {
			schedulesEnabled.value = before.enabled;
			maxSchedulesPerUser.value = before.max;
			toast.error((e as Error).message);
		} finally {
			savingSchedules.value = false;
		}
	}

	const setSchedulesEnabled = (enabled: boolean) => saveSchedules({ enabled });
	function setMaxSchedulesPerUser(max: number) {
		if (!saved.value || max === saved.value.maxSchedulesPerUser) return;
		return saveSchedules({ max });
	}

	/** The picker saves at once; a failure puts it back. */
	async function setTimezone(zone: string) {
		if (!saved.value || zone === saved.value.timezone) return;
		const before = saved.value.timezone;
		timezone.value = zone;
		savingTimezone.value = true;
		try {
			const next = await unwrap(admin.settings.timezone.$put({ json: { timezone: zone } }));
			if (saved.value) saved.value.timezone = next.timezone;
			settings.timezone = next.timezone;
			timezone.value = next.timezone;
			toast.success("Time zone saved");
		} catch (e) {
			timezone.value = before;
			toast.error((e as Error).message);
		} finally {
			savingTimezone.value = false;
		}
	}

	void load();
	return reactive({
		saved,
		admins,
		openRouterKey,
		defaultCredits,
		perUsd,
		orgCredits,
		maxFileMb,
		maxDocumentMb,
		pdfTextOnServer,
		savingPdf,
		compactionModel,
		savingModel,
		titleModel,
		savingTitleModel,
		suggestionsModel,
		savingSuggestionsModel,
		suggestionsUseChatModel,
		savingSuggestionsChatModel,
		autoCostTier,
		savingTier,
		schedulesEnabled,
		maxSchedulesPerUser,
		savingSchedules,
		timezone,
		savingTimezone,
		models,
		saving,
		loading,
		loadError,
		load,
		defaultError,
		perUsdError,
		orgError,
		maxFileMbError,
		maxDocumentMbError,
		canSave,
		save,
		setPdfReading,
		setCompactionModel,
		setTitleModel,
		setSuggestionsModel,
		setSuggestionsUseChatModel,
		setAutoCostTier,
		setSchedulesEnabled,
		setMaxSchedulesPerUser,
		setTimezone,
	});
}

export type AutoCostTier = Settings["autoCostTier"];

/** How much Auto may spend on a request (server/models/AutoRouter.ts). */
export const AUTO_COST_OPTIONS: { label: string; value: AutoCostTier }[] = [
	{ label: "Low", value: "low" },
	{ label: "Medium", value: "medium" },
	{ label: "High", value: "high" },
];

/** The most Schedules a person may have (server/settings/Settings.ts allows 1 to 100); the saved one is added when it is not here. */
const MAX_SCHEDULES_CHOICES = [1, 3, 5, 10, 20, 50, 100];
export function maxSchedulesOptions(current: number) {
	const values = MAX_SCHEDULES_CHOICES.includes(current) ? MAX_SCHEDULES_CHOICES : [...MAX_SCHEDULES_CHOICES, current].sort((a, b) => a - b);
	return values.map((value) => ({ label: String(value), value: String(value) }));
}

export type SettingsForm = ReturnType<typeof useSettingsForm>;
