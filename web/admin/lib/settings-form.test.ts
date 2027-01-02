import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type ConfirmArgs = { title: string; message: string; confirmLabel: string; onConfirm: () => Promise<void> };
type Saved = {
	defaultDailyCredits: number;
	creditsPerUsd: number;
	orgDailyCredits: number | null;
	pdfTextOnServer: boolean;
	compactionModel: string;
	titleModel: string;
	suggestionsModel: string;
	suggestionsUseChatModel: boolean;
	autoCostTier: "low" | "medium" | "high";
	schedulesEnabled: boolean;
	maxSchedulesPerUser: number;
	timezone: string;
	maxFileMb: number;
	maxDocumentMb: number;
};

const SAVED: Saved = {
	defaultDailyCredits: 100,
	creditsPerUsd: 1000,
	orgDailyCredits: null,
	pdfTextOnServer: true,
	compactionModel: "m1",
	titleModel: "m1",
	suggestionsModel: "m1",
	suggestionsUseChatModel: false,
	autoCostTier: "medium",
	schedulesEnabled: true,
	maxSchedulesPerUser: 10,
	timezone: "Asia/Kolkata",
	maxFileMb: 10,
	maxDocumentMb: 10,
};

const mocks = vi.hoisted(() => {
	const put = () => vi.fn((_input: { json: Record<string, unknown> }) => Promise.resolve({}));
	return {
		dialog: { confirm: vi.fn((_args: ConfirmArgs) => undefined) },
		toast: { success: vi.fn((_message: string) => undefined), error: vi.fn((_message: string) => undefined) },
		get: vi.fn(() => Promise.resolve({})),
		put: put(),
		pdf: put(),
		model: put(),
		title: put(),
		suggestions: put(),
		chatModel: put(),
		tier: put(),
		schedules: put(),
		max: put(),
		timezone: put(),
		org: put(),
	};
});

vi.mock("frappe-ui", () => ({ dialog: mocks.dialog, toast: mocks.toast, dayjs: () => undefined }));
vi.mock("../store", async () => {
	const { reactive } = await import("vue");
	return { settings: reactive({ creditsPerUsd: 1000 }) };
});
vi.mock("../api", () => ({
	unwrap: async (call: Promise<unknown>) => call,
	admin: {
		settings: {
			$get: mocks.get,
			$put: mocks.put,
			"pdf-reading": { $put: mocks.pdf },
			"compaction-model": { $put: mocks.model },
			"title-model": { $put: mocks.title },
			"suggestions-model": { $put: mocks.suggestions },
			"suggestions-chat-model": { $put: mocks.chatModel },
			"auto-cost-tier": { $put: mocks.tier },
			schedules: { $put: mocks.schedules },
			"max-schedules": { $put: mocks.max },
			timezone: { $put: mocks.timezone },
			"org-daily-credits": { $put: mocks.org },
		},
	},
}));

const { AUTO_COST_OPTIONS, maxSchedulesOptions, useSettingsForm } = await import("./settings-form");
const { settings } = await import("../store");

const flush = () => new Promise((resolve) => setTimeout(resolve));
const loadData = (overrides: Partial<Saved> = {}) => ({
	...SAVED,
	...overrides,
	admins: [{ id: "a1", name: "Admin" }],
	openRouterKey: { source: "env" },
	models: [{ id: "m1", name: "Model one" }],
});

async function loadedForm(overrides: Partial<Saved> = {}) {
	mocks.get.mockResolvedValueOnce(loadData(overrides));
	const form = useSettingsForm();
	await flush();
	return form;
}

beforeEach(() => {
	for (const fn of [mocks.put, mocks.pdf, mocks.model, mocks.tier, mocks.schedules, mocks.max, mocks.timezone, mocks.org])
		fn.mockImplementation(({ json }) => Promise.resolve({ ...SAVED, ...echo(json) }));
});
afterEach(() => vi.clearAllMocks());

/** What each route saves, as the server answers it. */
function echo(json: Record<string, unknown>): Partial<Saved> {
	if ("onServer" in json) return { pdfTextOnServer: json.onServer === true };
	if ("model" in json) return { compactionModel: String(json.model) };
	if ("tier" in json) return { autoCostTier: json.tier === "low" ? "low" : json.tier === "high" ? "high" : "medium" };
	if ("enabled" in json) return { schedulesEnabled: json.enabled === true };
	if ("timezone" in json) return { timezone: String(json.timezone) };
	if ("max" in json) return { maxSchedulesPerUser: Number(json.max) };
	if ("credits" in json) return { orgDailyCredits: json.credits === null ? null : Number(json.credits) };
	return { defaultDailyCredits: Number(json.defaultDailyCredits), creditsPerUsd: Number(json.creditsPerUsd) };
}

describe("useSettingsForm loading", () => {
	it("loads the saved values, the admins, the key and the models", async () => {
		const form = await loadedForm();
		expect(form.loading).toBe(false);
		expect(form.loadError).toBe("");
		expect(form.defaultCredits).toBe("100");
		expect(form.perUsd).toBe("1000");
		expect(form.admins).toEqual([{ id: "a1", name: "Admin" }]);
		expect(form.openRouterKey).toEqual({ source: "env" });
		expect(form.models).toEqual([{ label: "Model one", value: "m1" }]);
		expect(form.canSave).toBe(false);
		expect(settings).toMatchObject(SAVED);
	});

	it("keeps the error when loading fails", async () => {
		mocks.get.mockRejectedValueOnce(new Error("Offline"));
		const form = useSettingsForm();
		expect(form.loading).toBe(true);
		expect(form.isDirty).toBe(false);
		await flush();
		expect(form.loading).toBe(true);
		expect(form.isDirty).toBe(false);
		expect(form.loadError).toBe("Offline");
	});
});

describe("the credit fields", () => {
	it("checks for whole numbers", async () => {
		const form = await loadedForm();
		form.defaultCredits = "";
		expect(form.defaultError).toBe("Enter a whole number, 0 or more.");
		form.defaultCredits = "1.5";
		expect(form.defaultError).not.toBe("");
		form.defaultCredits = "-1";
		expect(form.defaultError).not.toBe("");
		form.defaultCredits = "0";
		expect(form.defaultError).toBe("");
		form.perUsd = "0";
		expect(form.perUsdError).toBe("Enter a whole number, 1 or more.");
		expect(form.canSave).toBe(false);
		form.perUsd = "1000";
		expect(form.canSave).toBe(true);
	});

	it("does nothing when there is nothing to save", async () => {
		const form = await loadedForm();
		form.save();
		expect(mocks.put).not.toHaveBeenCalled();
		expect(mocks.dialog.confirm).not.toHaveBeenCalled();
	});

	it("saves the default credits at once", async () => {
		const form = await loadedForm();
		form.defaultCredits = "200";
		form.save();
		expect(form.saving).toBe(true);
		await flush();
		expect(mocks.put).toHaveBeenCalledWith({ json: { defaultDailyCredits: 200, creditsPerUsd: 1000 } });
		expect(form.saving).toBe(false);
		expect(form.defaultCredits).toBe("200");
		expect(mocks.toast.success).toHaveBeenCalledWith("Settings saved");
	});

	it("saves the daily credits for everyone on their own route, empty for no limit", async () => {
		const form = await loadedForm({ orgDailyCredits: 5000 });
		expect(form.orgCredits).toBe("5000");
		form.orgCredits = "";
		form.save();
		await flush();
		expect(mocks.org).toHaveBeenCalledWith({ json: { credits: null } });
		expect(mocks.put).not.toHaveBeenCalled();
		expect(form.orgCredits).toBe("");
	});

	it("shows the error when saving fails", async () => {
		const form = await loadedForm();
		mocks.put.mockRejectedValueOnce(new Error("Refused"));
		form.defaultCredits = "200";
		form.save();
		await flush();
		expect(mocks.toast.error).toHaveBeenCalledWith("Refused");
		expect(form.saving).toBe(false);
	});

	it("asks first when the credit value changes", async () => {
		const form = await loadedForm();
		form.perUsd = "500";
		form.save();
		expect(mocks.put).not.toHaveBeenCalled();
		const args = mocks.dialog.confirm.mock.calls[0]?.[0];
		expect(args?.title).toBe("Change what a credit is worth?");
		expect(args?.message).toBe(
			"One credit goes from $0.001 to $0.002. Limits keep their numbers, so a default of 100 credits becomes $0.20 a day. Today's use is counted again at the new value.",
		);
		await args?.onConfirm();
		expect(mocks.put).toHaveBeenCalledWith({ json: { defaultDailyCredits: 100, creditsPerUsd: 500 } });
		expect(form.perUsd).toBe("500");
	});
});

describe("the switches and selects", () => {
	it("do nothing before the values load", async () => {
		mocks.get.mockRejectedValueOnce(new Error("Offline"));
		const form = useSettingsForm();
		await flush();
		await form.setPdfReading(false);
		await form.setCompactionModel("m2");
		await form.setAutoCostTier("high");
		await form.setSchedulesEnabled(false);
		await form.setMaxSchedulesPerUser(20);
		form.defaultCredits = "5";
		form.save();
		for (const fn of [mocks.pdf, mocks.model, mocks.tier, mocks.schedules, mocks.max, mocks.put]) expect(fn).not.toHaveBeenCalled();
	});

	it("saves how PDFs are read", async () => {
		const form = await loadedForm();
		await form.setPdfReading(false);
		expect(mocks.pdf).toHaveBeenCalledWith({ json: { onServer: false } });
		expect(form.pdfTextOnServer).toBe(false);
		expect(form.saved?.pdfTextOnServer).toBe(false);
		expect(settings.pdfTextOnServer).toBe(false);
		expect(mocks.toast.success).toHaveBeenCalledWith("PDFs go to the model");
		await form.setPdfReading(true);
		expect(mocks.toast.success).toHaveBeenCalledWith("PDFs are read on this server");
		expect(form.savingPdf).toBe(false);
	});

	it("puts the PDF switch back on failure", async () => {
		const form = await loadedForm();
		mocks.pdf.mockRejectedValueOnce(new Error("No"));
		await form.setPdfReading(false);
		expect(form.pdfTextOnServer).toBe(true);
		expect(mocks.toast.error).toHaveBeenCalledWith("No");
	});

	it("saves the summary model, skipping an empty or unchanged one", async () => {
		const form = await loadedForm();
		await form.setCompactionModel("");
		await form.setCompactionModel("m1");
		expect(mocks.model).not.toHaveBeenCalled();
		await form.setCompactionModel("m2");
		expect(mocks.model).toHaveBeenCalledWith({ json: { model: "m2" } });
		expect(form.compactionModel).toBe("m2");
		expect(settings.compactionModel).toBe("m2");
		expect(mocks.toast.success).toHaveBeenCalledWith("Summary model saved");
	});

	it("puts the summary model back on failure", async () => {
		const form = await loadedForm();
		mocks.model.mockRejectedValueOnce(new Error("Bad model"));
		await form.setCompactionModel("m2");
		expect(form.compactionModel).toBe("m1");
		expect(form.savingModel).toBe(false);
		expect(mocks.toast.error).toHaveBeenCalledWith("Bad model");
	});

	it("saves the title and suggestions models", async () => {
		const form = await loadedForm();
		mocks.title.mockResolvedValueOnce({ ...SAVED, titleModel: "m2" });
		mocks.suggestions.mockResolvedValueOnce({ ...SAVED, suggestionsModel: "m3" });
		await form.setTitleModel("m2");
		await form.setSuggestionsModel("m3");
		expect(mocks.title).toHaveBeenCalledWith({ json: { model: "m2" } });
		expect(mocks.suggestions).toHaveBeenCalledWith({ json: { model: "m3" } });
		expect(settings.titleModel).toBe("m2");
		expect(settings.suggestionsModel).toBe("m3");
	});

	it("saves the chat's model switch, and puts it back on failure", async () => {
		const form = await loadedForm();
		mocks.chatModel.mockResolvedValueOnce({ ...SAVED, suggestionsUseChatModel: true });
		await form.setSuggestionsUseChatModel(true);
		expect(mocks.chatModel).toHaveBeenCalledWith({ json: { on: true } });
		expect(settings.suggestionsUseChatModel).toBe(true);
		mocks.chatModel.mockRejectedValueOnce(new Error("No"));
		await form.setSuggestionsUseChatModel(false);
		expect(form.suggestionsUseChatModel).toBe(true);
	});

	it("saves Auto's cost level, skipping the same one", async () => {
		const form = await loadedForm();
		await form.setAutoCostTier("medium");
		expect(mocks.tier).not.toHaveBeenCalled();
		await form.setAutoCostTier("high");
		expect(mocks.tier).toHaveBeenCalledWith({ json: { tier: "high" } });
		expect(form.autoCostTier).toBe("high");
		expect(settings.autoCostTier).toBe("high");
		expect(mocks.toast.success).toHaveBeenCalledWith("Auto cost level saved");
	});

	it("puts the cost level back on failure", async () => {
		const form = await loadedForm();
		mocks.tier.mockRejectedValueOnce(new Error("Nope"));
		await form.setAutoCostTier("low");
		expect(form.autoCostTier).toBe("medium");
		expect(form.savingTier).toBe(false);
	});

	it("turns Schedules on and off", async () => {
		const form = await loadedForm();
		await form.setSchedulesEnabled(false);
		expect(mocks.schedules).toHaveBeenCalledWith({ json: { enabled: false } });
		expect(form.schedulesEnabled).toBe(false);
		expect(form.saved?.schedulesEnabled).toBe(false);
		expect(mocks.toast.success).toHaveBeenCalledWith("Schedules are off");
		await form.setSchedulesEnabled(true);
		expect(mocks.toast.success).toHaveBeenCalledWith("Schedules are on");
	});

	it("saves the Schedule limit, skipping the same one", async () => {
		const form = await loadedForm();
		expect(form.setMaxSchedulesPerUser(10)).toBeUndefined();
		await form.setMaxSchedulesPerUser(20);
		expect(mocks.max).toHaveBeenCalledWith({ json: { max: 20 } });
		expect(form.maxSchedulesPerUser).toBe(20);
		expect(settings.maxSchedulesPerUser).toBe(20);
		expect(mocks.toast.success).toHaveBeenCalledWith("Schedule limit saved");
	});

	it("saves the time zone, and puts it back on failure", async () => {
		const form = await loadedForm();
		await form.setTimezone("Europe/London");
		expect(mocks.timezone).toHaveBeenCalledWith({ json: { timezone: "Europe/London" } });
		expect(form.timezone).toBe("Europe/London");
		mocks.timezone.mockRejectedValueOnce(new Error("Offline"));
		await form.setTimezone("Asia/Tokyo");
		expect(form.timezone).toBe("Europe/London");
		expect(mocks.toast.error).toHaveBeenCalledWith("Offline");
	});

	it("puts Schedules back on failure", async () => {
		const form = await loadedForm();
		mocks.max.mockRejectedValueOnce(new Error("Too many"));
		await form.setMaxSchedulesPerUser(50);
		expect(form.maxSchedulesPerUser).toBe(10);
		expect(form.schedulesEnabled).toBe(true);
		expect(form.savingSchedules).toBe(false);
		expect(mocks.toast.error).toHaveBeenCalledWith("Too many");
	});
});

describe("options", () => {
	it("lists Auto's cost levels", () => {
		expect(AUTO_COST_OPTIONS.map((option) => option.value)).toEqual(["low", "medium", "high"]);
	});

	it("lists the Schedule limits, adding the saved one when missing", () => {
		expect(maxSchedulesOptions(10).map((option) => option.value)).toEqual(["1", "3", "5", "10", "20", "50", "100"]);
		expect(maxSchedulesOptions(7).map((option) => option.label)).toEqual(["1", "3", "5", "7", "10", "20", "50", "100"]);
	});
});
