// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { expect, it, vi } from "vitest";
import IconPickerPanel from "./IconPickerPanel.vue";

it("keeps focus in the search field while navigating dashboard icons across rows", async () => {
	const picker = mount(IconPickerPanel, { attachTo: document.body, props: { inline: true, defaultIcon: "layout-dashboard" } });
	try {
		await vi.dynamicImportSettled();
		const input = picker.get('[role="combobox"]');
		expect(document.activeElement).toBe(input.element);
		const options = picker.get('[role="group"][aria-label="Dashboards"]').findAll('[role="option"]');
		const work = picker.get('[role="group"][aria-label="Work"]').findAll('[role="option"]');
		const active = () => document.getElementById(input.attributes("aria-activedescendant") ?? "");
		await input.trigger("keydown", { key: "ArrowRight" });
		expect(active()).toBe(options[0]?.element);
		await input.trigger("keydown", { key: "ArrowRight" });
		await input.trigger("keydown", { key: "ArrowDown" });
		expect(active()).toBe(work[1]?.element);
		await input.trigger("keydown", { key: "ArrowUp" });
		expect(active()).toBe(options[1]?.element);
		await input.trigger("keydown", { key: "Enter" });
		expect(picker.emitted("pick")).toEqual([[options[1]?.get("svg").attributes("data-icon")]]);
		expect(document.activeElement).toBe(input.element);
	} finally {
		picker.unmount();
	}
});

it("selects a search result by keyboard and clears the active option when there are no matches", async () => {
	const picker = mount(IconPickerPanel);
	try {
		await vi.dynamicImportSettled();
		const input = picker.get('[role="combobox"]');
		await input.setValue("chart");
		const result = picker.findAll('[role="option"]')[1]!;
		const name = result.get("svg").attributes("data-icon");
		await input.trigger("keydown", { key: "ArrowDown" });
		expect(input.attributes("aria-activedescendant")).toBe(result.attributes("id"));
		await input.trigger("keydown", { key: "Enter" });
		expect(picker.emitted("pick")).toEqual([[name]]);
		await input.setValue("zzzz-no-such-icon");
		expect(picker.get('[role="status"]').text()).toContain("No matching icons");
		expect(input.attributes("aria-activedescendant")).toBeUndefined();
		await input.trigger("keydown", { key: "Enter" });
		expect(picker.emitted("pick")).toEqual([[name]]);
	} finally {
		picker.unmount();
	}
});
