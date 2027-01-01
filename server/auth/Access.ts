import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { SqlError } from "effect/sql/SqlError";
import type { PermissionRequirement } from "../../shared/mcp-auth.ts";
import * as Accounts from "../people/Accounts.ts";
import * as Teams from "../teams/Teams.ts";

/**
 * Unified permission layer shared across HTTP routes (/api/admin/*), OAuth consent,
 * and the MCP server (/mcp). Every check resolves one live Principal from Postgres
 * (Accounts.statusOf + Teams.adminScope) and evaluates `can(principal, requirement)`,
 * so browser sessions and OAuth tokens always obey the exact same role + ban rules.
 */
export type Principal = {
	readonly id: string;
	readonly email: string;
	readonly name: string;
	readonly role: Accounts.Role;
	readonly adminScope: Teams.AdminScope | null;
	readonly banned: boolean;
};

/**
 * Resolves a live Principal from Postgres for a user ID.
 * Returns Option.none() when the user account no longer exists.
 */
export const resolvePrincipal = Effect.fn("Access.resolvePrincipal")(function* (
	userId: string,
): Effect.fn.Return<Option.Option<Principal>, SqlError, Accounts.Accounts | Teams.Teams> {
	const status = yield* Accounts.Accounts.use((accounts) => accounts.statusOf(userId));
	if (Option.isNone(status)) return Option.none<Principal>();
	const account = status.value;
	if (account.banned) {
		return Option.some<Principal>({
			id: account.id,
			email: account.email,
			name: account.name,
			role: account.role,
			adminScope: null,
			banned: true,
		});
	}
	const scope = account.role === "admin" ? Option.some<Teams.AdminScope>("org") : yield* Teams.Teams.use((teams) => teams.adminScope(userId));
	return Option.some<Principal>({
		id: account.id,
		email: account.email,
		name: account.name,
		role: account.role,
		adminScope: Option.getOrNull(scope),
		banned: false,
	});
});

/** Single pure predicate evaluating whether a Principal satisfies a permission requirement. */
export function can(principal: Principal, requirement: PermissionRequirement): boolean {
	if (principal.banned) return false;
	switch (requirement) {
		case "org:admin":
			return principal.role === "admin";
		case "teams:admin":
			return principal.adminScope !== null;
		case "user":
			return true;
	}
}

/** True when the principal matches at least one requirement from a catalog of capabilities. */
export function canAny(principal: Principal, requirements: ReadonlyArray<PermissionRequirement>): boolean {
	return requirements.some((requirement) => can(principal, requirement));
}
