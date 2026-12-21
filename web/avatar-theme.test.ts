import { describe, expect, it } from "vitest";
import { avatarTheme } from "./avatar-theme";

describe("avatarTheme", () => {
	it("maps letters deterministically into the five colored avatar themes", () => {
		expect(avatarTheme("Ada")).toBe("blue");
		expect(avatarTheme("evan@example.com")).toBe("blue");
		expect(avatarTheme("Faris")).toBe("green");
		expect(avatarTheme("juno")).toBe("green");
		expect(avatarTheme("Kiran")).toBe("amber");
		expect(avatarTheme("Omar")).toBe("amber");
		expect(avatarTheme("Priya")).toBe("violet");
		expect(avatarTheme("Uma")).toBe("violet");
		expect(avatarTheme("Vikram")).toBe("red");
		expect(avatarTheme("Zoe")).toBe("red");
	});

	it("falls back to blue for empty or non-letter labels", () => {
		expect(avatarTheme("")).toBe("blue");
		expect(avatarTheme("   ")).toBe("blue");
		expect(avatarTheme("123 Team")).toBe("blue");
	});
});
