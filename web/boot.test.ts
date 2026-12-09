// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
	document.body.replaceChildren();
	vi.resetModules();
});

async function bootWith(text: string | null) {
	if (text !== null) {
		const script = Object.assign(document.createElement("script"), { id: "ponder-boot", type: "application/json", textContent: text });
		document.body.append(script);
	}
	return import("./boot");
}

describe("fromBoot", () => {
	it("gives each part of the page's data once", async () => {
		const { fromBoot } = await bootWith(JSON.stringify({ prefetch: ["/a.js"], signIn: { microsoft: true, email: false } }));
		expect(fromBoot("prefetch")).toEqual(["/a.js"]);
		expect(fromBoot("prefetch")).toBeUndefined();
		expect(fromBoot("signIn")).toEqual({ microsoft: true, email: false });
		expect(fromBoot("me")).toBeUndefined();
	});

	it("has nothing without the data", async () => {
		const { fromBoot } = await bootWith(null);
		expect(fromBoot("threads")).toBeUndefined();
	});

	it("has nothing with empty data", async () => {
		const { fromBoot } = await bootWith("");
		expect(fromBoot("threads")).toBeUndefined();
	});

	it("drops data that is not an object", async () => {
		const { fromBoot } = await bootWith("[1, 2]");
		expect(fromBoot("models")).toBeUndefined();
	});

	it("drops data that is not JSON", async () => {
		const { fromBoot } = await bootWith("{not json");
		expect(fromBoot("models")).toBeUndefined();
	});
});
