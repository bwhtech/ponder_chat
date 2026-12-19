/**
 * A person's sign-in to a Frappe site: refreshing its token. The site is a fake fetch, and
 * the store a small in-memory one.
 */
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PonderConfig from "../config.ts";
import * as NetGuard from "../net/NetGuard.ts";
import { FrappeNeedsSignIn } from "./errors.ts";
import * as FrappeDashboards from "./FrappeDashboards.ts";
import * as FrappeStore from "./FrappeStore.ts";

const SITE = "erp.example.org";
const person = "test1@example.com";

/** A site that takes each refresh token once, as Frappe does, and a store whose access token expired. */
function expiredSignIn(refreshToken: string) {
	const state = {
		accepts: "refresh-1",
		refreshes: 0,
		status: "connected" as FrappeStore.Status,
		tokens: { accessToken: "access-0", refreshToken, expiresAt: 1 } as FrappeStore.Tokens,
	};
	const fetch = async (input: unknown, init?: RequestInit) => {
		if (String(input).includes("get_token")) {
			state.refreshes++;
			if (new URLSearchParams(String(init?.body)).get("refresh_token") !== state.accepts) return Response.json({ error: "invalid_grant" }, { status: 400 });
			state.accepts = "refresh-2";
			return Response.json({ access_token: "access-1", refresh_token: "refresh-2", expires_in: 3600 });
		}
		return Response.json({ message: { pages: [{ name: "Selling", title: "Selling", public: 1 }] } });
	};
	const store = {
		getConnection: () => Effect.sync(() => Option.some({ site: SITE, status: state.status, sealed: "" })),
		readTokens: () => Effect.sync(() => state.tokens),
		replaceTokens: (_user: string, _site: string, tokens: FrappeStore.Tokens) => Effect.sync(() => void (state.tokens = tokens)),
		markSignedOut: () => Effect.sync(() => void (state.status = "needs_sign_in")),
	};
	const layer = FrappeDashboards.layer.pipe(
		Layer.provide(Layer.succeed(FrappeStore.FrappeStore, store as unknown as FrappeStore.FrappeStore["Service"])),
		Layer.provide(Layer.succeed(NetGuard.NetGuard, { fetch } as unknown as NetGuard.NetGuard["Service"])),
		Layer.provide(PonderConfig.layerFromEnv({ PONDER_FRAPPE_SITES: JSON.stringify([{ name: "ERP", url: `https://${SITE}`, clientId: "client" }]) })),
	);
	return { state, layer };
}

const dashboards = FrappeDashboards.FrappeDashboards.use((service) => service.dashboards(person, SITE));

describe("frappe sign-in", () => {
	it.live("uses an expired token's refresh token once for two reads at a time", () => {
		const { state, layer } = expiredSignIn("refresh-1");
		return Effect.gen(function* () {
			yield* Effect.all([dashboards, dashboards], { concurrency: "unbounded" });
			assert.strictEqual(state.refreshes, 1);
			assert.strictEqual(state.tokens.refreshToken, "refresh-2");
		}).pipe(Effect.provide(layer));
	});

	it.live("asks to connect again when the site refuses the refresh token", () => {
		const { state, layer } = expiredSignIn("revoked");
		return Effect.gen(function* () {
			assert.instanceOf(yield* Effect.flip(dashboards), FrappeNeedsSignIn);
			assert.strictEqual(state.status, "needs_sign_in");
		}).pipe(Effect.provide(layer));
	});
});
