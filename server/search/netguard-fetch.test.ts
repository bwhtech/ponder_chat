/**
 * web_fetch's guard: no address on this machine, the tailnet or a private network can be
 * read, by IP address or by name, and other schemes, ports and user names are refused.
 * Every address here is refused before a connection opens, so no network. The offline
 * checks of search.check.ts; its --live checks stay there.
 */
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PonderConfig from "../config.ts";
import * as NetGuard from "../net/NetGuard.ts";
import { executeWebFetch } from "./tool.ts";

const guard = NetGuard.layer.pipe(Layer.provide(PonderConfig.layerFromEnv({})));

/** The error web_fetch gives for an address it must not read. */
const refused = (address: string) =>
	Effect.gen(function* () {
		const reply = yield* executeWebFetch({ url: address });
		assert.isTrue("error" in reply && Boolean(reply.error), `${address} was read`);
		return "error" in reply ? reply.error : "";
	});

describe("web_fetch's guard", () => {
	it("private and special addresses are private; public ones are not", () => {
		for (const address of ["127.0.0.1", "10.1.2.3", "100.100.1.1", "169.254.169.254", "192.168.1.1", "::1", "fd7a:115c:a1e0::1", "fe80::1", "::ffff:127.0.0.1"]) {
			assert.isTrue(NetGuard.isPrivate(address), address);
		}
		for (const address of ["1.1.1.1", "93.184.215.14", "2606:4700::1111"]) assert.isFalse(NetGuard.isPrivate(address), address);
	});

	it.effect("IP addresses and localhost are refused", () =>
		Effect.gen(function* () {
			for (const address of ["http://127.0.0.1/", "http://[::1]/", "http://localhost/", "http://169.254.169.254/latest/meta-data/"]) {
				assert.match(yield* refused(address), /private network/, address);
			}
		}).pipe(Effect.provide(guard)),
	);

	it.effect("other schemes, ports and user names are refused", () =>
		Effect.gen(function* () {
			assert.match(yield* refused("file:///etc/passwd"), /http and https/);
			assert.match(yield* refused("https://example.com:8443/"), /ports/);
			assert.match(yield* refused("https://user:pass@example.com/"), /user name/);
		}).pipe(Effect.provide(guard)),
	);
});
