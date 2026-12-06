import { afterEach, describe, expect, it, vi } from "vitest";
import { navigate } from "./navigate";

afterEach(() => vi.unstubAllGlobals());

describe("navigate", () => {
	it("loads the page at the path", () => {
		const assign = vi.fn<(path: string) => void>();
		vi.stubGlobal("location", { assign });
		navigate("/admin/");
		expect(assign).toHaveBeenCalledWith("/admin/");
	});
});
