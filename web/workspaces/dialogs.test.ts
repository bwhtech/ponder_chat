// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, nextTick } from "vue";
import { DEFAULT_APP_NAME, setAppName } from "../brand";
import {
	ADD_PEOPLE,
	closeWorkspaceDialog,
	dialogTitle,
	GENERAL_ACCESS,
	generalAccessNote,
	INSTRUCTIONS_DIALOG_SIZE,
	INSTRUCTIONS_DIALOG_WIDTH,
	INSTRUCTIONS_PLACEHOLDER,
	NAME_PLACEHOLDER,
	openWorkspaceDialog,
	ROLE_LABELS,
	useFrameFocus,
	workspaceDialog,
	workspaceDialogUsed,
} from "./dialogs";
import type { WorkspaceDetail } from "./store";

function makeWorkspace(name = "HR Policies"): WorkspaceDetail {
	return { id: "w1", slug: "hr-policies", name } as unknown as WorkspaceDetail;
}

beforeEach(() => {
	workspaceDialog.open = false;
	workspaceDialog.serial = 0;
	workspaceDialog.request = null;
	workspaceDialogUsed.value = false;
});

afterEach(() => {
	vi.unstubAllGlobals();
	document.body.innerHTML = "";
	setAppName(DEFAULT_APP_NAME);
});

describe("web/workspaces/dialogs", () => {
	it("opens and closes workspace dialogs while incrementing serial and keeping request", () => {
		const req = { kind: "new" as const, onMade: vi.fn() };
		openWorkspaceDialog(req);
		expect(workspaceDialog.open).toBe(true);
		expect(workspaceDialog.serial).toBe(1);
		expect(workspaceDialog.request).toStrictEqual(req);
		expect(workspaceDialogUsed.value).toBe(true);

		closeWorkspaceDialog();
		expect(workspaceDialog.open).toBe(false);
		expect(workspaceDialog.request).toStrictEqual(req);
	});

	it("returns dialog titles, general access notes, and exported label constants", () => {
		expect(ROLE_LABELS).toEqual({ ask: "Can ask", edit: "Can edit" });
		expect(GENERAL_ACCESS.none.label).toBe("Only people added");
		expect(GENERAL_ACCESS.ask.label).toBe("Everyone in the organisation");
		expect(ADD_PEOPLE).toBe("Add people or teams");
		expect(NAME_PLACEHOLDER).toBe("e.g. HR policies");
		expect(INSTRUCTIONS_PLACEHOLDER.value).toContain("Ponder");
		setAppName("BWH AI");
		expect(INSTRUCTIONS_PLACEHOLDER.value).toBe("Tell BWH AI how to answer here.");
		expect(INSTRUCTIONS_DIALOG_SIZE).toBe("2xl");
		expect(INSTRUCTIONS_DIALOG_WIDTH).toBe("max-w-2xl");

		expect(dialogTitle({ kind: "new", onMade: () => undefined })).toBe("New workspace");
		expect(dialogTitle({ kind: "instructions", workspace: makeWorkspace(), onSaved: () => undefined })).toBe("Instructions");
		expect(dialogTitle({ kind: "connector", workspaceId: "w1", onSaved: () => undefined, onAuthenticateNow: () => undefined })).toBe("Add workspace connector");
		expect(dialogTitle({ kind: "share", workspace: makeWorkspace("Finance"), onSaved: () => undefined, onGone: () => undefined })).toBe("Share “Finance”");

		expect(generalAccessNote("none", false)).toBe("Only an admin can open a workspace to everyone.");
		expect(generalAccessNote("ask", false)).toBe("Only an admin can change this.");
		expect(generalAccessNote("none", true)).toBe("Only the people above can open it.");
		expect(generalAccessNote("ask", true)).toBe("Everyone can find it and ask. People above with Can edit can also change it.");
	});

	it("useFrameFocus moves focus from an active close button to the dialog frame", async () => {
		vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
			cb(0);
			return 1;
		});

		const dialogEl = document.createElement("div");
		dialogEl.setAttribute("role", "dialog");
		dialogEl.tabIndex = -1;
		const closeBtn = document.createElement("button");
		dialogEl.appendChild(closeBtn);
		document.body.appendChild(dialogEl);

		const focusSpy = vi.spyOn(dialogEl, "focus");
		closeBtn.focus();

		const Comp = defineComponent({
			setup() {
				useFrameFocus();
				return () => h("div");
			},
		});
		const wrapper = mount(Comp);
		await nextTick();
		expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
		wrapper.unmount();
	});
});
