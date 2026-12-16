import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Answer = { ok: boolean; json: () => Promise<unknown> };
const mocks = vi.hoisted(() => ({
	fromBoot: vi.fn<(key: string) => unknown>(() => undefined),
	models: vi.fn<() => Promise<Answer>>(),
	features: vi.fn<() => Promise<Answer>>(),
	Selector: { name: "ModelMenu" },
}));
vi.mock("./boot", () => ({ fromBoot: mocks.fromBoot }));
vi.mock("./api", () => ({ client: { api: { models: { $get: mocks.models }, features: { $get: mocks.features } } } }));
vi.mock("./ModelMenuPlaceholder.vue", () => ({ default: { name: "ModelMenuPlaceholder" } }));
vi.mock("./model-selector", () => ({ ModelSelector: mocks.Selector }));

let models: typeof import("./models");

const answer = (body: unknown, ok = true): Answer => ({ ok, json: () => Promise.resolve(body) });
const LIST = { models: [{ id: "m1", name: "Model one" }], defaultModel: "auto" };
const flush = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(async () => {
	vi.resetModules();
	mocks.models.mockResolvedValue(answer(LIST));
	mocks.features.mockResolvedValue(answer({ python: true }));
	models = await import("./models");
});
afterEach(() => {
	vi.clearAllMocks();
	mocks.fromBoot.mockReturnValue(undefined);
});

describe("loadModels", () => {
	it("takes the boot data first", async () => {
		mocks.fromBoot.mockImplementation((key) => (key === "models" ? LIST : key === "features" ? { python: true } : undefined));
		await models.loadModels();
		expect(models.models.value).toEqual(LIST.models);
		expect(models.defaultModel.value).toBe("auto");
		expect(models.features.value).toEqual({ python: true });
		expect(mocks.models).not.toHaveBeenCalled();
		expect(mocks.features).not.toHaveBeenCalled();
	});

	it("asks the API without boot data", async () => {
		await models.loadModels();
		await flush();
		expect(models.models.value).toEqual(LIST.models);
		expect(models.features.value).toEqual({ python: true });
	});

	it("keeps the lists as they are on a refusal", async () => {
		mocks.models.mockResolvedValue(answer({}, false));
		mocks.features.mockResolvedValue(answer({}, false));
		await models.loadModels();
		await flush();
		expect(models.models.value).toEqual([]);
		expect(models.defaultModel.value).toBe("");
		expect(models.features.value).toEqual({ python: false, maxFileMb: null, maxDocumentMb: null });
	});
});

describe("modelName", () => {
	it("names a known model", async () => {
		await models.loadModels();
		expect(models.modelName("m1")).toBe("Model one");
		expect(models.modelName("nope")).toBeUndefined();
	});
});

describe("acceptedFiles", () => {
	it("adds spreadsheets only with Python", () => {
		expect(models.acceptedFiles.value).not.toContain(".xlsx");
		models.features.value = { python: true, maxFileMb: null, maxDocumentMb: null };
		expect(models.acceptedFiles.value).toContain(".csv");
		expect(models.acceptedFiles.value.endsWith(",.xlsx,.xls,.ods")).toBe(true);
	});
});

describe("ModelSelector", () => {
	it("loads the menu's code, with a placeholder meanwhile", async () => {
		const component = models.ModelSelector as unknown as { __asyncLoader: () => Promise<unknown> };
		await expect(component.__asyncLoader()).resolves.toBe(mocks.Selector);
		expect(models.modelMenuAsked.value).toBe(false);
	});
});
