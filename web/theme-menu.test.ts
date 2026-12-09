import { describe, expect, it, vi } from "vitest";
import { isVNode } from "vue";

const scheme = vi.hoisted(() => ({ value: "dark", set: vi.fn((_value: string) => undefined) }));
vi.mock("frappe-ui", async () => {
	const { ref } = await import("vue");
	const colorScheme = ref(scheme.value);
	return {
		useColorScheme: () => ({
			colorScheme,
			setColorScheme: (value: string) => {
				scheme.set(value);
				colorScheme.value = value;
			},
		}),
	};
});

const { useThemeMenu } = await import("./theme-menu");

describe("useThemeMenu", () => {
	it("lists the three themes with a check on the one in use", () => {
		const menu = useThemeMenu()();
		expect(menu.label).toBe("Theme");
		expect(menu.icon).toBe("lucide-sun-moon");
		expect(menu.submenu.map((item) => [item.label, item.icon, item.selected])).toEqual([
			["Light", "lucide-sun", false],
			["Dark", "lucide-moon", true],
			["Same as device", "lucide-monitor", false],
		]);
	});

	it("draws a check only beside the selected item", () => {
		const [light] = useThemeMenu()().submenu;
		const check = light?.slots.suffix({ selected: true });
		expect(isVNode(check)).toBe(true);
		expect(light?.slots.suffix({ selected: false })).toBeNull();
	});

	it("sets the theme, and the check follows", () => {
		const item = useThemeMenu();
		item().submenu[0]?.onClick();
		expect(scheme.set).toHaveBeenCalledWith("light");
		expect(item().submenu.map((each) => each.selected)).toEqual([true, false, false]);
		item().submenu[2]?.onClick();
		expect(scheme.set).toHaveBeenLastCalledWith("system");
	});
});
