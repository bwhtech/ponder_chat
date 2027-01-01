import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import { z } from "zod";
import * as AdminActions from "../admin/AdminActions.ts";
import * as AdminReports from "../admin/AdminReports.ts";
import type { Person } from "../admin/people.ts";
import { banByActor, setRoleByActor, signOutByActor, unbanByActor } from "../admin/actor-moderation.ts";
import { defineMcpTool, formatToolFailure, McpToolError, type McpCallContext, type McpToolSpec } from "./tool.ts";

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const emailSchema = z.string().trim().toLowerCase().regex(EMAIL);
const creditsSchema = z.number().int().min(0).max(1_000_000);

function compactPerson(person: Person) {
	const { note, ...rest } = person;
	return note !== "" ? person : rest;
}

const inviteInputSchema = z.strictObject({
	emails: z.array(emailSchema).min(1).max(100),
	note: z.string().trim().max(200).default(""),
	dailyCredits: creditsSchema.nullable().default(null),
	sendEmail: z.boolean().default(false),
	resendExisting: z.boolean().default(false),
	teams: z
		.array(z.strictObject({ id: z.string().min(1).max(100), role: z.enum(["member", "admin"]).default("member") }))
		.max(100)
		.default([]),
	workspaces: z
		.array(z.strictObject({ id: z.string().min(1).max(100), access: z.enum(["ask", "edit"]).default("ask") }))
		.max(100)
		.default([]),
});

const adjustCreditsSchema = z
	.strictObject({
		mode: z.enum(["daily_limit", "extra_today"]),
		entries: z
			.array(
				z.strictObject({
					id: z.string().trim().min(1).max(320).describe("User ID (or pending email for daily_limit)."),
					credits: z.number().int().min(0).max(1_000_000_000).nullable().describe("Credits amount, or null to reset daily_limit to default."),
				}),
			)
			.min(1)
			.max(100),
	})
	.superRefine((value, ctx) => {
		if (value.mode !== "extra_today") return;
		for (const [i, entry] of value.entries.entries()) {
			if (entry.credits === null || entry.credits < 1 || entry.credits > 1_000_000) {
				ctx.addIssue({ code: "custom", path: ["entries", i, "credits"], message: "extra_today requires an integer between 1 and 1,000,000." });
			}
		}
	});

const creditDecisionsSchema = z.strictObject({
	decisions: z
		.array(
			z
				.strictObject({
					requestId: z.number().int().positive(),
					status: z.enum(["approved", "declined"]),
					credits: creditsSchema.min(1).optional(),
				})
				.superRefine((item, ctx) => {
					if (item.status === "approved" && item.credits === undefined) {
						ctx.addIssue({ code: "custom", path: ["credits"], message: "credits is required when approving a request." });
					}
					if (item.status === "declined" && item.credits !== undefined) {
						ctx.addIssue({ code: "custom", path: ["credits"], message: "credits must be omitted when declining a request." });
					}
				}),
		)
		.min(1)
		.max(100),
});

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

const inviteWithResend = Effect.fn("McpPeople.inviteWithResend")(function* (input: z.infer<typeof inviteInputSchema>, ctx: McpCallContext) {
	const actions = yield* AdminActions.AdminActions;
	const uniqueEmails = [...new Set(input.emails)];
	const firstTry = yield* actions.invite(ctx.actor, ctx.origin, {
		emails: uniqueEmails,
		note: input.note,
		dailyCredits: input.dailyCredits,
		sendEmail: input.sendEmail,
		teams: input.teams,
		workspaces: input.workspaces,
	});
	if (!("taken" in firstTry)) return firstTry;
	if (!input.resendExisting) {
		return yield* new McpToolError({ message: `These addresses already have accounts or pending invites: ${firstTry.taken.join(", ")}.` });
	}
	const people = yield* AdminReports.AdminReports.use((reports) => reports.people);
	const statusByEmail = new Map(people.map((person) => [person.email.toLowerCase(), person.status]));
	const existingAccounts = firstTry.taken.filter((email) => statusByEmail.get(email) !== "invited");
	if (existingAccounts.length > 0) {
		return yield* new McpToolError({ message: `These addresses already have accounts: ${existingAccounts.join(", ")}.` });
	}
	const pendingSet = new Set(firstTry.taken);
	const fresh = uniqueEmails.filter((email) => !pendingSet.has(email));
	let invited = 0;
	const notSent: string[] = [];
	if (fresh.length > 0) {
		const created = yield* actions.invite(ctx.actor, ctx.origin, { ...input, emails: fresh });
		if ("taken" in created) return yield* new McpToolError({ message: `Already taken: ${created.taken.join(", ")}.` });
		invited = created.invited;
		notSent.push(...created.notSent);
	}
	const resent: string[] = [];
	for (const email of firstTry.taken) {
		const outcome = yield* Effect.exit(actions.sendInvite(ctx.actor, ctx.origin, email));
		if (Exit.isSuccess(outcome)) resent.push(email);
		else notSent.push(email);
	}
	return { invited, resent, notSent };
});

/**
 * Org-admin people, invites, credits, credit requests, and moderation tools (`people` toolset).
 */
export const PEOPLE_TOOLS: readonly McpToolSpec[] = [
	defineMcpTool({
		name: "list_people",
		toolset: "people",
		title: "List people",
		description: "Search and paginate accounts and pending invites (default 50). Use get_person for 30-day usage, sessions, models, and pending org invites for one person.",
		access: "org:admin",
		mode: "read",
		inputSchema: z.strictObject({
			status: z.enum(["active", "invited", "banned"]).optional(),
			role: z.enum(["admin", "user"]).optional(),
			query: z.string().trim().min(1).max(200).optional().describe("Case-insensitive name or email substring."),
			limit: z.number().int().min(1).max(200).default(50),
			offset: z.number().int().min(0).default(0),
		}),
		run: ({ status, role, query, limit, offset }) =>
			AdminReports.AdminReports.use((reports) => reports.people).pipe(
				Effect.map((all) => {
					const needle = query?.toLowerCase();
					const filtered = all.filter((person) => {
						if (status !== undefined && person.status !== status) return false;
						if (role !== undefined && person.role !== role) return false;
						if (needle !== undefined && !person.name.toLowerCase().includes(needle) && !person.email.toLowerCase().includes(needle)) return false;
						return true;
					});
					const page = filtered.slice(offset, offset + limit).map(compactPerson);
					return { people: page, total: filtered.length, hasMore: offset + page.length < filtered.length };
				}),
			),
	}),

	defineMcpTool({
		name: "get_person",
		toolset: "people",
		title: "Get person details",
		description:
			"Returns 30-day usage, model spend, active sessions, chat count (no chat text), and pending org invites for one user ID or invited email. Use list_people to browse.",
		access: "org:admin",
		mode: "read",
		inputSchema: z.strictObject({
			id: z.string().trim().min(1).max(320).describe("User ID or invited email."),
		}),
		run: ({ id }) =>
			Effect.gen(function* () {
				// Omit viewerId so private workspace invitations never leak through MCP.
				const detail = yield* AdminReports.AdminReports.use((reports) => reports.person(id));
				if (Option.isNone(detail)) return yield* new McpToolError({ message: "No one here." });
				return { ...detail.value, person: compactPerson(detail.value.person) };
			}),
	}),

	defineMcpTool({
		name: "list_credit_requests",
		toolset: "people",
		title: "List credit requests",
		description: "Lists extra-credit requests (pending and last-30-day decided by default). Pass `status` to narrow before calling decide_credit_requests.",
		access: "org:admin",
		mode: "read",
		inputSchema: z.strictObject({
			status: z.enum(["all", "pending", "decided"]).default("all"),
		}),
		run: ({ status }) =>
			AdminReports.AdminReports.use((reports) => reports.requests).pipe(
				Effect.map((result) => {
					if (status === "pending") return { pending: result.pending };
					if (status === "decided") return { decided: result.decided };
					return result;
				}),
			),
	}),

	defineMcpTool({
		name: "invite_people",
		toolset: "people",
		title: "Invite people",
		description:
			"Batch-invites emails (`sendEmail` defaults to false). Set `resendExisting: true` to resend invite emails to pending invites instead of failing. Use set_team_members for team-only invites.",
		access: "org:admin",
		mode: "write",
		openWorld: true,
		inputSchema: inviteInputSchema,
		run: (input, ctx) => inviteWithResend(input, ctx),
	}),

	defineMcpTool({
		name: "remove_invite",
		toolset: "people",
		title: "Remove pending invites",
		description: "Cancels pending org invites (and their pending team/workspace invites) for emails that have not signed in yet. Use ban_user for existing accounts.",
		access: "org:admin",
		mode: "write",
		destructive: true,
		inputSchema: z.strictObject({
			emails: z.array(emailSchema).min(1).max(100),
		}),
		run: ({ emails }, ctx) =>
			Effect.gen(function* () {
				const actions = yield* AdminActions.AdminActions;
				const removed: string[] = [];
				const failed: { email: string; error: string }[] = [];
				for (const email of new Set(emails)) {
					const outcome = yield* Effect.exit(actions.removeInvite(ctx.actor, email));
					if (Exit.isSuccess(outcome)) removed.push(email);
					else failed.push({ email, error: formatToolFailure(Cause.squash(outcome.cause)) });
				}
				return { removed, failed };
			}),
	}),

	defineMcpTool({
		name: "adjust_credits",
		toolset: "people",
		title: "Adjust user credits",
		description:
			"Batch-sets recurring `daily_limit` (user ID or email; null resets to default) or grants one-time `extra_today` credits (user ID only). Use decide_credit_requests to answer requests.",
		access: "org:admin",
		mode: "write",
		inputSchema: adjustCreditsSchema,
		run: ({ mode, entries }, ctx) =>
			Effect.gen(function* () {
				const actions = yield* AdminActions.AdminActions;
				const updated: { id: string; credits: number | null }[] = [];
				const failed: { id: string; error: string }[] = [];
				for (const item of entries) {
					const op = mode === "daily_limit" ? actions.setDailyCredits(ctx.actor, item.id, item.credits) : actions.grant(ctx.actor, item.id, item.credits ?? 0);
					const outcome = yield* Effect.exit(op);
					if (Exit.isSuccess(outcome)) updated.push(item);
					else failed.push({ id: item.id, error: formatToolFailure(Cause.squash(outcome.cause)) });
				}
				return { mode, updated, failed };
			}),
	}),

	defineMcpTool({
		name: "decide_credit_requests",
		toolset: "people",
		title: "Decide credit requests",
		description: "Batch-approves or declines pending extra-credit requests from list_credit_requests and emails each requester. Use adjust_credits for proactive grants.",
		access: "org:admin",
		mode: "write",
		openWorld: true,
		inputSchema: creditDecisionsSchema,
		run: ({ decisions }, ctx) =>
			Effect.gen(function* () {
				const actions = yield* AdminActions.AdminActions;
				const decided: number[] = [];
				const failed: { requestId: number; error: string }[] = [];
				for (const item of decisions) {
					const decision = item.status === "approved" && item.credits !== undefined ? { status: "approved" as const, credits: item.credits } : { status: "declined" as const };
					const outcome = yield* Effect.exit(actions.answer(ctx.actor, ctx.origin, item.requestId, decision));
					if (Exit.isSuccess(outcome)) decided.push(item.requestId);
					else failed.push({ requestId: item.requestId, error: formatToolFailure(Cause.squash(outcome.cause)) });
				}
				return { decided, failed };
			}),
	}),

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
				if (unban === true) yield* unbanByActor(ctx.actor, userId);
				if (role !== undefined) yield* setRoleByActor(ctx.actor, userId, role);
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
		run: (input, ctx) => banByActor(ctx.actor, input).pipe(Effect.as({ ok: true, userId: input.userId })),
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
				: signOutByActor(ctx.actor, userId).pipe(Effect.as({ ok: true, userId, target })),
	}),
];
