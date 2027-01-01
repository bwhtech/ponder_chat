import * as Effect from "effect/Effect";
import { z } from "zod";
import * as AdminActions from "../admin/AdminActions.ts";
import { defineMcpTool, type McpToolSpec } from "./tool.ts";

const updateUserSchema = z
	.strictObject({
		userId: z.string().trim().min(1).max(120),
		role: z.enum(["admin", "user"]).optional(),
		unban: z.literal(true).optional(),
	})
	.superRefine((value, ctx) => {
		if (value.role === undefined && value.unban !== true) {
			ctx.addIssue({ code: "custom", message: "Provide role, unban: true, or both." });
		}
	});

const revokeFullSchema = z.strictObject({
	userId: z.string().trim().min(1).max(120),
	target: z.enum(["sessions", "microsoft"]),
});

const revokeSessionsOnlySchema = z.strictObject({
	userId: z.string().trim().min(1).max(120),
	target: z.enum(["sessions"]),
});

/** Org-admin user moderation tools (part of the `people` toolset). Crosses only `AdminActions`. */
export const MODERATION_TOOLS: readonly McpToolSpec[] = [
	defineMcpTool({
		name: "update_user",
		toolset: "people",
		title: "Update user role or unban",
		description: "Changes a user's org role and/or removes an active ban (refuses demoting the last admin). Use ban_user or revoke_user_access to block or sign out a user.",
		access: "org:admin",
		mode: "write",
		idempotent: true,
		inputSchema: updateUserSchema,
		run: ({ userId, role, unban }, ctx) =>
			Effect.gen(function* () {
				const actions = yield* AdminActions.AdminActions;
				if (unban === true) yield* actions.unbanByActor(ctx.actor, userId);
				if (role !== undefined) yield* actions.setRoleByActor(ctx.actor, userId, role);
				return { ok: true, userId, ...(role !== undefined && { role }), ...(unban === true && { unbanned: true }) };
			}),
	}),

	defineMcpTool({
		name: "ban_user",
		toolset: "people",
		title: "Ban user",
		description:
			"Blocks a user account and immediately revokes all sessions and OAuth tokens (`days` null = indefinite). Refuses self-ban or banning the last admin. Use revoke_user_access to sign out only.",
		access: "org:admin",
		mode: "write",
		destructive: true,
		inputSchema: z.strictObject({
			userId: z.string().trim().min(1).max(120),
			reason: z.string().trim().max(500).default(""),
			days: z.number().int().min(1).max(3650).nullable().default(null),
		}),
		run: (input, ctx) => AdminActions.AdminActions.use((actions) => actions.banByActor(ctx.actor, input)).pipe(Effect.as({ ok: true, userId: input.userId })),
	}),

	defineMcpTool({
		name: "revoke_user_access",
		toolset: "people",
		title: "Revoke user access",
		description:
			"Revokes all active browser sessions and OAuth tokens (`sessions`) or unlinks Microsoft SSO (`microsoft`) without banning the user. Use ban_user to block sign-in.",
		access: "org:admin",
		mode: "write",
		destructive: true,
		inputSchema: revokeFullSchema,
		resolveSchema: (features) => (features.microsoftEnabled ? revokeFullSchema : revokeSessionsOnlySchema),
		resolveDescription: (features) =>
			features.microsoftEnabled
				? "Revokes all active browser sessions and OAuth tokens (`sessions`) or unlinks Microsoft SSO (`microsoft`) without banning the user. Use ban_user to block sign-in."
				: "Revokes all active browser sessions and OAuth tokens (`sessions`) without banning the user. Use ban_user to block sign-in.",
		run: ({ userId, target }, ctx) =>
			target === "microsoft"
				? AdminActions.AdminActions.use((actions) => actions.unlinkMicrosoft(ctx.actor, userId)).pipe(Effect.as({ ok: true, userId, target }))
				: AdminActions.AdminActions.use((actions) => actions.signOutByActor(ctx.actor, userId)).pipe(Effect.as({ ok: true, userId, target })),
	}),
];
