import { assert, describe, it } from "vitest";
import { closeRunStream, gatedWrite } from "./stream-gate.ts";

describe("stream-gate", () => {
	it("waits for in-flight writes before closing and drops writes after close", async () => {
		const runId = "wrun_stream_gate_order_test";
		const events: string[] = [];
		let finishWrite!: () => void;
		const writePending = new Promise<void>((resolve) => {
			finishWrite = resolve;
		});

		const firstWrite = gatedWrite(runId, async () => {
			events.push("write-start");
			await writePending;
			events.push("write-end");
		});

		const closing = closeRunStream(runId, async () => {
			events.push("close");
			return "closed";
		});

		// A write started after closeRunStream is immediately skipped.
		await gatedWrite(runId, async () => {
			events.push("late-write");
		});

		assert.deepEqual(events, ["write-start"]);
		finishWrite();
		await firstWrite;
		const result = await closing;

		assert.strictEqual(result, "closed");
		assert.deepEqual(events, ["write-start", "write-end", "close"]);
	});
});
