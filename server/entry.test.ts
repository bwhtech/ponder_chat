import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import entry from "./entry.ts";

describe("server/entry", () => {
	it("sets Node keepAliveTimeout above the 5s default and headersTimeout above it", () => {
		expect(entry.node.keepAliveTimeout).toBeGreaterThanOrEqual(60_000);
		expect(entry.node.headersTimeout).toBeGreaterThan(entry.node.keepAliveTimeout);

		const server = createServer(entry.node);
		expect(server.keepAliveTimeout).toBe(entry.node.keepAliveTimeout);
		expect(server.headersTimeout).toBe(entry.node.headersTimeout);
		server.close();
	});
});
