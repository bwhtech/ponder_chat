import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { z } from "zod";
import * as AdminActions from "../admin/AdminActions.ts";
import { banByActor, setRoleByActor, signOutByActor, unbanByActor } from "../admin/actor-moderation.ts";
import { defineMcpTool, formatToolFailure, McpToolError, type McpToolSpec } from "./tool.ts";

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const creditsSchema = z.number().int().min(0).max(1_000_000);

/**
 * Org-admin tools for people, invitations, credits, credit requests, roles, and moderation.
 * Credit updates, credit grants, invites, and credit-request decisions accept batches so
 * agents can perform bulk operations reliably in one call.
 */
export const PEOPLE_TOOLS: readonly McpToolSpec[] = [
	defineMcpTool({
		name: "invite_people",
		title: "Invite people",
		description: "Invites 1 to 100 email addresses in one batch, optionally setting a note, daily credit limit, initial teams, initial workspaces, and sending invite emails.",
		access: "org:admin",
		mode: "write",
		inputSchema: z.object({
			emails: z.array(z.string().trim().toLowerCase().regex(EMAIL)).min(1).max(100),
			note: z.string().trim().max(200).default(""),
			dailyCredits: creditsSchema.nullable().default(null),
			sendEmail: z.boolean().default(false),
			teams: z
				.array(z.object({ id: z.string().min(1).max(100), role: z.enum(["member", "admin"]).default("member") }))
				.max(100)
				.default([]),
			workspaces: z
				.array(z.object({ id: z.string().min(1).max(100), access: z.enum(["ask", "edit"]).default("ask") }))
				.max(100)
				.default([]),
		}),
		run: (input, ctx) =>
			Effect.gen(function* () {
				const result = yield* AdminActions.AdminActions.use((actions) => actions.invite(ctx.actor, ctx.origin, input));
				if ("taken" in result) {
					return yield* new McpToolError({ message: `These addresses already have accounts or pending invites: ${result.taken.join(", ")}.` });
				}
				return result;
			}),
	}),

	defineMcpTool({
		name: "resend_invite",
		title: "Resend invite email",
		description: "Sends the invitation email again to a pending invited email address.",
		access: "org:admin",
		mode: "write",
		inputSchema: z.object({
			email: z.string().trim().toLowerCase().regex(EMAIL),
		}),
		run: ({ email }, ctx) => AdminActions.AdminActions.use((actions) => actions.sendInvite(ctx.actor, ctx.origin, email)).pipe(Effect.as({ ok: true, email })),
	}),

	defineMcpTool({
		name: "remove_invite",
		title: "Remove pending invite",
		description: "Cancels a pending invite (and its pending team/workspace invites) for an email that has not signed in yet.",
		access: "org:admin",
		mode: "write",
		destructive: true,
		inputSchema: z.object({
			email: z.string().trim().toLowerCase().regex(EMAIL),
		}),
		run: ({ email }, ctx) => AdminActions.AdminActions.use((actions) => actions.removeInvite(ctx.actor, email)).pipe(Effect.as({ ok: true, email })),
	}),

	defineMcpTool({
		name: "set_daily_credits",
		title: "Set daily credit limits",
		description: "Sets custom daily credit limits (or null to use the organisation default) for 1 to 100 people or pending invites in one batch.",
		access: "org:admin",
		mode: "write",
		idempotent: true,
		inputSchema: z.object({
			updates: z
				.array(
					z.object({
						id: z.string().trim().min(1).max(320).describe("User ID or pending invited email."),
						credits: z.number().int().min(0).max(1_000_000_000).nullable().describe("Daily credit limit, or null to reset to default."),
					}),
				)
				.min(1)
				.max(100),
		}),
		run: ({ updates }, ctx) =>
			Effect.gen(function* () {
				const actions = yield* AdminActions.AdminActions;
				const updated: string[] = [];
				const failed: { id: string; error: string }[] = [];
				for (const item of updates) {
					const outcome = yield* Effect.exit(actions.setDailyCredits(ctx.actor, item.id, item.credits));
					if (Exit.isSuccess(outcome)) updated.push(item.id);
					else failed.push({ id: item.id, error: formatToolFailure(Cause.squash(outcome.cause)) });
				}
				return { updated, failed };
			}),
	}),

	defineMcpTool({
		name: "grant_extra_credits",
		title: "Grant extra credits for today",
		description: "Grants one-time extra credits for today to 1 to 100 users in one batch.",
		access: "org:admin",
		mode: "write",
		inputSchema: z.object({
			grants: z
				.array(
					z.object({
						userId: z.string().trim().min(1).max(120),
						credits: creditsSchema.min(1),
					}),
				)
				.min(1)
				.max(100),
		}),
		run: ({ grants }, ctx) =>
			Effect.gen(function* () {
				const actions = yield* AdminActions.AdminActions;
				const granted: { userId: string; credits: number }[] = [];
				const failed: { userId: string; error: string }[] = [];
				for (const item of grants) {
					const outcome = yield* Effect.exit(actions.grant(ctx.actor, item.userId, item.credits));
					if (Exit.isSuccess(outcome)) granted.push(item);
					else failed.push({ userId: item.userId, error: formatToolFailure(Cause.squash(outcome.cause)) });
				}
				return { granted, failed };
			}),
	}),

	defineMcpTool({
		name: "decide_credit_requests",
		title: "Approve or decline credit requests",
		description: "Approves or declines 1 to 100 pending extra-credit requests in one batch and notifies each requester by email.",
		access: "org:admin",
		mode: "write",
		inputSchema: z.object({
			decisions: z
				.array(
					z.discriminatedUnion("status", [
						z.object({ requestId: z.number().int().positive(), status: z.literal("approved"), credits: creditsSchema.min(1) }),
						z.object({ requestId: z.number().int().positive(), status: z.literal("declined") }),
					]),
				)
				.min(1)
				.max(100),
		}),
		run: ({ decisions }, ctx) =>
			Effect.gen(function* () {
				const actions = yield* AdminActions.AdminActions;
				const decided: number[] = [];
				const failed: { requestId: number; error: string }[] = [];
				for (const item of decisions) {
					const decision = item.status === "approved" ? { status: "approved" as const, credits: item.credits } : { status: "declined" as const };
					const outcome = yield* Effect.exit(actions.answer(ctx.actor, ctx.origin, item.requestId, decision));
					if (Exit.isSuccess(outcome)) decided.push(item.requestId);
					else failed.push({ requestId: item.requestId, error: formatToolFailure(Cause.squash(outcome.cause)) });
				}
				return { decided, failed };
			}),
	}),

	defineMcpTool({
		name: "set_user_role",
		title: "Set user role",
		description: "Changes a user's organisation role between 'admin' and 'user'. Refuses to demote the last admin.",
		access: "org:admin",
		mode: "write",
		destructive: true,
		idempotent: true,
		inputSchema: z.object({
			userId: z.string().trim().min(1).max(120),
			role: z.enum(["admin", "user"]),
		}),
		run: ({ userId, role }, ctx) => setRoleByActor(ctx.actor, userId, role).pipe(Effect.as({ ok: true, userId, role })),
	}),

	defineMcpTool({
		name: "ban_user",
		title: "Ban user",
		description: "Blocks a user account, ends all active sessions, and revokes all OAuth consents and tokens immediately. Refuses self-ban and banning the last active admin.",
		access: "org:admin",
		mode: "write",
		destructive: true,
		inputSchema: z.object({
			userId: z.string().trim().min(1).max(120),
			reason: z.string().trim().max(500).default(""),
			days: z.number().int().min(1).max(3650).nullable().default(null).describe("Ban duration in days, or null for indefinite."),
		}),
		run: (input, ctx) => banByActor(ctx.actor, input).pipe(Effect.as({ ok: true, userId: input.userId })),
	}),

	defineMcpTool({
		name: "unban_user",
		title: "Unban user",
		description: "Removes a ban from a user account so they can sign in again.",
		access: "org:admin",
		mode: "write",
		idempotent: true,
		inputSchema: z.object({
			userId: z.string().trim().min(1).max(120),
		}),
		run: ({ userId }, ctx) => unbanByActor(ctx.actor, userId).pipe(Effect.as({ ok: true, userId })),
	}),

	defineMcpTool({
		name: "sign_out_user",
		title: "Sign out user",
		description: "Revokes all active browser sessions, OAuth consents, and OAuth tokens for a user immediately.",
		access: "org:admin",
		mode: "write",
		destructive: true,
		inputSchema: z.object({
			userId: z.string().trim().min(1).max(120),
		}),
		run: ({ userId }, ctx) => signOutByActor(ctx.actor, userId).pipe(Effect.as({ ok: true, userId })),
	}),

	defineMcpTool({
		name: "unlink_user_microsoft",
		title: "Unlink user Microsoft account",
		description: "Unlinks a user's saved Microsoft sign-in identity so their next Microsoft sign-in links fresh.",
		access: "org:admin",
		mode: "write",
		destructive: true,
		inputSchema: z.object({
			userId: z.string().trim().min(1).max(120),
		}),
		run: ({ userId }, ctx) => AdminActions.AdminActions.use((actions) => actions.unlinkMicrosoft(ctx.actor, userId)).pipe(Effect.as({ ok: true, userId })),
	}),
];
