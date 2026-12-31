// @vitest-environment happy-dom
/** A Tool's drawing outside the transcript, where nothing handed the components over. */
import { flushPromises, mount } from "@vue/test-utils";
import { expect, it, vi } from "vitest";
import { drawing } from "./drawings";

vi.mock("./renderers", async () => {
	const { defineComponent, h } = await import("vue");
	return { ArtifactPart: defineComponent({ props: { part: Object }, setup: (props) => () => h("p", `Artifact ${props.part?.toolCallId}`) }) };
});

it("loads its component itself, and then draws the call", async () => {
	const wrapper = mount(drawing("ArtifactPart"), { props: { part: { toolCallId: "call-1" } } });
	expect(wrapper.text()).toBe("");
	await vi.dynamicImportSettled();
	await flushPromises();
	expect(wrapper.text()).toBe("Artifact call-1");
	// The call is the component's prop, not an attribute of the page.
	expect(wrapper.html()).toBe("<p>Artifact call-1</p>");
	wrapper.unmount();
});
