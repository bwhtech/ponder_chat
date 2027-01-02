import { dialog, toast } from "frappe-ui";
import { computed, reactive, ref, type Ref } from "vue";
import { MAX_DOCUMENT_MB, MAX_FILE_MB, MIN_FILE_MB } from "../../../shared/file-size";
import { admin, unwrap, type Admin, type KeyStatus, type Settings } from "../api";
import { settings } from "../store";
import { creditValue, money } from "./format";

type SaveLock = "pdf" | "model" | "titleModel" | "suggestionsModel" | "suggestionsChatModel" | "tier" | "schedules" | "timezone";

/**
 * The General settings: the credit and file size fields with their checks and Save, how PDFs are read,
 * Auto's cost level, the summary, title and suggestions models and Schedules (each saved as soon as it changes),
 * the OpenRouter key's status, and the admins. The settings dialog (desktop) and the Settings page (phones)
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
	const compactionModel = ref("");
	const titleModel = ref("");
	const suggestionsModel = ref("");
	const suggestionsUseChatModel = ref(false);
	const autoCostTier = ref<AutoCostTier>("medium");
	const schedulesEnabled = ref(true);
	const maxSchedulesPerUser = ref(10);
	const timezone = ref("");
	const models = ref<{ label: string; value: string }[]>([]);
	const saving = ref(false);
	const savingLocks = ref(new Set<SaveLock>());
	/** Until the saved values load, no control shows: a default there would read as the setting. */
	const status = ref<{ kind: "loading" } | { kind: "loaded" } | { kind: "error"; message: string }>({ kind: "loading" });
	const loading = computed(() => status.value.kind !== "loaded");
	const loadError = computed(() => (status.value.kind === "error" ? status.value.message : ""));

	const isSaving = (lock: SaveLock) => computed(() => savingLocks.value.has(lock));
	const setLock = (lock: SaveLock, active: boolean) => {
		const next = new Set(savingLocks.value);
		if (active) next.add(lock);
		else next.delete(lock);
		savingLocks.value = next;
	};

	const savingPdf = isSaving("pdf");
	const savingModel = isSaving("model");
	const savingTitleModel = isSaving("titleModel");
	const savingSuggestionsModel = isSaving("suggestionsModel");
	const savingSuggestionsChatModel = isSaving("suggestionsChatModel");
	const savingTier = isSaving("tier");
	const savingSchedules = isSaving("schedules");
	const savingTimezone = isSaving("timezone");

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
	const changed = computed(() => saved.value !== null && (creditsChanged.value || orgChanged.value || maxFileMbChanged.value || maxDocumentMbChanged.value));
	const canSave = computed(
		() =>
			saved.value !== null &&
			changed.value &&
			defaultError.value === "" &&
			perUsdError.value === "" &&
			orgError.value === "" &&
			maxFileMbError.value === "" &&
			maxDocumentMbError.value === "",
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

	/** Optimistically updates one instant-save setting, commits the server answer, or rolls back on error. */
	async function saveField<K extends keyof Settings>(options: {
		lock: SaveLock;
		field: K;
		target: Ref<Settings[K]>;
		value: Settings[K];
		request: () => Promise<Settings>;
		message: string;
	}) {
		if (!saved.value) return;
		const before = saved.value[options.field];
		options.target.value = options.value;
		setLock(options.lock, true);
		try {
			const next = await options.request();
			const updated = next[options.field];
			if (saved.value) saved.value[options.field] = updated;
			(settings as Partial<Settings>)[options.field] = updated;
			options.target.value = updated;
			toast.success(options.message);
		} catch (e) {
			options.target.value = before;
			toast.error((e as Error).message);
		} finally {
			setLock(options.lock, false);
		}
	}

	const setPdfReading = (onServer: boolean) =>
		saveField({
			lock: "pdf",
			field: "pdfTextOnServer",
			target: pdfTextOnServer,
			value: onServer,
			request: () => unwrap(admin.settings["pdf-reading"].$put({ json: { onServer } })),
			message: onServer ? "PDFs are read on this server" : "PDFs go to the model",
		});

	const setCompactionModel = (model: string) => {
		if (!saved.value || model === "" || model === saved.value.compactionModel) return;
		return saveField({
			lock: "model",
			field: "compactionModel",
			target: compactionModel,
			value: model,
			request: () => unwrap(admin.settings["compaction-model"].$put({ json: { model } })),
			message: "Summary model saved",
		});
	};

	const setTitleModel = (model: string) => {
		if (!saved.value || model === "" || model === saved.value.titleModel) return;
		return saveField({
			lock: "titleModel",
			field: "titleModel",
			target: titleModel,
			value: model,
			request: () => unwrap(admin.settings["title-model"].$put({ json: { model } })),
			message: "Title model saved",
		});
	};

	const setSuggestionsModel = (model: string) => {
		if (!saved.value || model === "" || model === saved.value.suggestionsModel) return;
		return saveField({
			lock: "suggestionsModel",
			field: "suggestionsModel",
			target: suggestionsModel,
			value: model,
			request: () => unwrap(admin.settings["suggestions-model"].$put({ json: { model } })),
			message: "Suggestions model saved",
		});
	};

	const setSuggestionsUseChatModel = (on: boolean) =>
		saveField({
			lock: "suggestionsChatModel",
			field: "suggestionsUseChatModel",
			target: suggestionsUseChatModel,
			value: on,
			request: () => unwrap(admin.settings["suggestions-chat-model"].$put({ json: { on } })),
			message: on ? "Suggestions use the chat's model" : "Suggestions use DeepSeek V4.1 Flash",
		});

	const setAutoCostTier = (tier: AutoCostTier) => {
		if (!saved.value || tier === saved.value.autoCostTier) return;
		return saveField({
			lock: "tier",
			field: "autoCostTier",
			target: autoCostTier,
			value: tier,
			request: () => unwrap(admin.settings["auto-cost-tier"].$put({ json: { tier } })),
			message: "Auto cost level saved",
		});
	};

	/** Both schedule fields save at once; a failure puts both back. */
	async function saveSchedules(change: { enabled: boolean } | { max: number }) {
		if (!saved.value) return;
		const before = { enabled: saved.value.schedulesEnabled, max: saved.value.maxSchedulesPerUser };
		if ("enabled" in change) schedulesEnabled.value = change.enabled;
		else maxSchedulesPerUser.value = change.max;
		setLock("schedules", true);
		try {
			const next = await unwrap("enabled" in change ? admin.settings.schedules.$put({ json: change }) : admin.settings["max-schedules"].$put({ json: change }));
			const patch = { schedulesEnabled: next.schedulesEnabled, maxSchedulesPerUser: next.maxSchedulesPerUser };
			if (saved.value) Object.assign(saved.value, patch);
			Object.assign(settings, patch);
			schedulesEnabled.value = next.schedulesEnabled;
			maxSchedulesPerUser.value = next.maxSchedulesPerUser;
			toast.success("enabled" in change ? (change.enabled ? "Schedules are on" : "Schedules are off") : "Schedule limit saved");
		} catch (e) {
			schedulesEnabled.value = before.enabled;
			maxSchedulesPerUser.value = before.max;
			toast.error((e as Error).message);
		} finally {
			setLock("schedules", false);
		}
	}

	const setSchedulesEnabled = (enabled: boolean) => saveSchedules({ enabled });
	function setMaxSchedulesPerUser(max: number) {
		if (!saved.value || max === saved.value.maxSchedulesPerUser) return;
		return saveSchedules({ max });
	}

	const setTimezone = (zone: string) => {
		if (!saved.value || zone === saved.value.timezone) return;
		return saveField({
			lock: "timezone",
			field: "timezone",
			target: timezone,
			value: zone,
			request: () => unwrap(admin.settings.timezone.$put({ json: { timezone: zone } })),
			message: "Time zone saved",
		});
	};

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
		isDirty: changed,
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
