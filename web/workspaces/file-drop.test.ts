// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import { useFileDrop } from "./file-drop";

function makeDragEvent(types: string[], files: File[] = []) {
	const dataTransfer = {
		types,
		files,
		dropEffect: "none",
	};
	const event = {
		dataTransfer,
		preventDefault: vi.fn(),
	} as unknown as DragEvent & { dataTransfer: { dropEffect: string }; preventDefault: ReturnType<typeof vi.fn> };
	return event;
}

describe("web/workspaces/file-drop", () => {
	it("tracks nested dragenter/dragleave depth, sets copy dropEffect, and delivers dropped files", () => {
		const enabled = ref(true);
		const onFiles = vi.fn();
		const { active, listeners } = useFileDrop(() => enabled.value, onFiles);

		expect(active.value).toBe(false);

		// Non-file drag is ignored
		const textDrag = makeDragEvent(["text/plain"]);
		listeners.dragenter(textDrag);
		listeners.dragover(textDrag);
		listeners.dragleave(textDrag);
		listeners.drop(textDrag);
		expect(active.value).toBe(false);
		expect(textDrag.preventDefault).not.toHaveBeenCalled();
		expect(onFiles).not.toHaveBeenCalled();

		// Nested file drags increment/decrement depth
		const e1 = makeDragEvent(["Files"]);
		listeners.dragenter(e1);
		listeners.dragenter(e1);
		expect(e1.preventDefault).toHaveBeenCalledTimes(2);
		expect(active.value).toBe(true);

		const over = makeDragEvent(["Files"]);
		listeners.dragover(over);
		expect(over.preventDefault).toHaveBeenCalledTimes(1);
		expect(over.dataTransfer.dropEffect).toBe("copy");

		listeners.dragleave(makeDragEvent(["Files"]));
		expect(active.value).toBe(true);
		listeners.dragleave(makeDragEvent(["Files"]));
		expect(active.value).toBe(false);
		// Extra dragleave clamps at 0
		listeners.dragleave(makeDragEvent(["Files"]));
		expect(active.value).toBe(false);

		// Drop resets active and invokes onFiles
		listeners.dragenter(makeDragEvent(["Files"]));
		expect(active.value).toBe(true);
		const file = new File(["abc"], "notes.txt", { type: "text/plain" });
		const dropEv = makeDragEvent(["Files"], [file]);
		listeners.drop(dropEv);
		expect(dropEv.preventDefault).toHaveBeenCalledTimes(1);
		expect(active.value).toBe(false);
		expect(onFiles).toHaveBeenCalledWith([file]);

		// Disabled drop zone ignores events
		enabled.value = false;
		const disabledEnter = makeDragEvent(["Files"]);
		listeners.dragenter(disabledEnter);
		expect(active.value).toBe(false);
		expect(disabledEnter.preventDefault).not.toHaveBeenCalled();
	});
});
