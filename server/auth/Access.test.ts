import * as PgClient from "@effect/sql-pg/PgClient";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Accounts from "../people/Accounts.ts";
import * as Teams from "../teams/Teams.ts";
import { expected } from "../test-json.ts";
import type * as Auth from "./Auth.ts";
import * as Access from "./Access.ts";

// Compile-time check keeping oauth-types.ts `SignedIn` aligned with Better Auth's inferred user shape.
const verifySignedInShape = (user: Auth.Session["user"]): Auth.SignedIn => user;
void verifySignedInShape;

function layerFor(status: Option.Option<Accounts.AccountStatus>, teamScope: Option.Option<Teams.AdminScope> = Option.none()) {
	return Layer.mergeAll(
		Layer.succeed(
			Accounts.Accounts,
			expected<Accounts.Accounts["Service"]>({
				statusOf: () => Effect.succeed(status),
				isAdmin: () => Effect.succeed(Option.isSome(status) && status.value.role === "admin"),
			}),
		),
		Layer.succeed(
			Teams.Teams,
			expected<Teams.Teams["Service"]>({
				adminScope: () => Effect.succeed(teamScope),
			}),
		),
	);
}

describe("Access unified permission layer", () => {
	it("evaluates can() and canAny() consistently across roles and bans", () => {
		const orgAdmin: Access.Principal = { id: "u1", email: "a@x.test", name: "Ada", role: "admin", adminScope: "org", banned: false };
		const teamAdmin: Access.Principal = { id: "u2", email: "t@x.test", name: "Taj", role: "user", adminScope: "team", banned: false };
		const member: Access.Principal = { id: "u3", email: "m@x.test", name: "May", role: "user", adminScope: null, banned: false };
		const bannedAdmin: Access.Principal = { ...orgAdmin, banned: true };

		assert.isTrue(Access.can(orgAdmin, "org:admin"));
		assert.isTrue(Access.can(orgAdmin, "teams:admin"));
		assert.isTrue(Access.can(orgAdmin, "user"));

		assert.isFalse(Access.can(teamAdmin, "org:admin"));
		assert.isTrue(Access.can(teamAdmin, "teams:admin"));
		assert.isTrue(Access.can(teamAdmin, "user"));

		assert.isFalse(Access.can(member, "org:admin"));
		assert.isFalse(Access.can(member, "teams:admin"));
		assert.isTrue(Access.can(member, "user"));

		assert.isFalse(Access.can(bannedAdmin, "org:admin"));
		assert.isFalse(Access.can(bannedAdmin, "teams:admin"));
		assert.isFalse(Access.can(bannedAdmin, "user"));

		assert.isTrue(Access.canAny(orgAdmin, ["org:admin"]));
		assert.isFalse(Access.canAny(teamAdmin, ["org:admin"]));
		assert.isTrue(Access.canAny(teamAdmin, ["org:admin", "teams:admin"]));
	});

	it.effect("resolves live Principal from Accounts and Teams, clearing adminScope when banned", () =>
		Effect.gen(function* () {
			const missing = yield* Access.resolvePrincipal("ghost").pipe(Effect.provide(layerFor(Option.none())));
			assert.isTrue(Option.isNone(missing));

			const orgAdmin = yield* Access.resolvePrincipal("u1").pipe(Effect.provide(layerFor(Option.some({ id: "u1", email: "a@x.test", name: "Ada", role: "admin", banned: false }))));
			assert.deepStrictEqual(Option.getOrUndefined(orgAdmin), {
				id: "u1",
				email: "a@x.test",
				name: "Ada",
				role: "admin",
				adminScope: "org",
				banned: false,
			});

			const banned = yield* Access.resolvePrincipal("u1").pipe(Effect.provide(layerFor(Option.some({ id: "u1", email: "a@x.test", name: "Ada", role: "admin", banned: true }))));
			assert.strictEqual(Option.getOrUndefined(banned)?.banned, true);
			assert.strictEqual(Option.getOrUndefined(banned)?.adminScope, null);

			const teamAdmin = yield* Access.resolvePrincipal("u2").pipe(
				Effect.provide(layerFor(Option.some({ id: "u2", email: "t@x.test", name: "Taj", role: "user", banned: false }), Option.some("team"))),
			);
			assert.strictEqual(Option.getOrUndefined(teamAdmin)?.adminScope, "team");
		}),
	);

	it.effect("treats expired bans as active accounts in Accounts.statusOf", () =>
		Effect.gen(function* () {
			let nextRow: Record<string, unknown>[] = [];
			const sqlStub = (() => Effect.sync(() => nextRow)) as unknown as PgClient.PgClient;
			const accountsLayer = Accounts.layer.pipe(Layer.provide(Layer.succeed(PgClient.PgClient, sqlStub)));

			nextRow = [{ id: "u1", email: "a@x.test", name: "Ada", role: "admin", banned: true, ban_expires: new Date(Date.now() - 60_000) }];
			const expiredBan = yield* Accounts.Accounts.use((a) => a.statusOf("u1")).pipe(Effect.provide(accountsLayer));
			assert.strictEqual(Option.getOrUndefined(expiredBan)?.banned, false);

			nextRow = [{ id: "u1", email: "a@x.test", name: "Ada", role: "admin", banned: true, ban_expires: new Date(Date.now() + 60_000) }];
			const activeBan = yield* Accounts.Accounts.use((a) => a.statusOf("u1")).pipe(Effect.provide(accountsLayer));
			assert.strictEqual(Option.getOrUndefined(activeBan)?.banned, true);

			nextRow = [{ id: "u1", email: "a@x.test", name: null, role: null, banned: true, ban_expires: null }];
			const permanentBan = yield* Accounts.Accounts.use((a) => a.statusOf("u1")).pipe(Effect.provide(accountsLayer));
			assert.strictEqual(Option.getOrUndefined(permanentBan)?.banned, true);
			assert.strictEqual(Option.getOrUndefined(permanentBan)?.name, "");
			assert.strictEqual(Option.getOrUndefined(permanentBan)?.role, "user");

			// Role trimming matches SQL btrim(r, ASCII whitespace) identically across BOM and non-breaking spaces.
			assert.strictEqual(Accounts.roleFrom("\tadmin\n"), "admin");
			assert.strictEqual(Accounts.roleFrom("\ufeffadmin"), "user");
			assert.strictEqual(Accounts.roleFrom("\u00a0admin"), "user");
			assert.strictEqual(Accounts.roleFrom("a d m i n"), "user");
		}),
	);
});
