import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import { z } from "zod";
import * as AdminActions from "../admin/AdminActions.ts";
import * as AdminReports from "../admin/AdminReports.ts";
import type { Person } from "../admin/people.ts";
import { defineMcpTool, formatToolFailure, McpToolError, type McpCallContext, type McpToolSpec, type ToolsetDef } from "./tool.ts";
import { MODERATION_TOOLS } from "./tools-moderation.ts";

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const emailSchema = z.string().trim().toLowerCase().regex(EMAIL);
const creditsSchema = z.number().int().min(0).max(1_000_000);

function compactPerson(person: Person) {
	const { note, ...rest } = person;
	return note !== "" ? person : rest;
}

const runBatch = <Item, Ok, Fail>(
	items: Iterable<Item>,
	op: (item: Item) => Effect.Effect<unknown, unknown>,
	onOk: (item: Item) => Ok,
	onFail: (item: Item, error: string) => Fail,
) =>
	Effect.gen(function* () {
		const succeeded: Ok[] = [];
		const failed: Fail[] = [];
		for (const item of items) {
			const outcome = yield* Effect.exit(op(item));
			if (Exit.isSuccess(outcome)) succeeded.push(onOk(item));
			else failed.push(onFail(item, formatToolFailure(Cause.squash(outcome.cause))));
		}
		return { succeeded, failed };
	});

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
 * Crosses only the `AdminActions` and `AdminReports` seams.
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
		inputSchema: z.strictObject({ emails: z.array(emailSchema).min(1).max(100) }),
		run: ({ emails }, ctx) =>
			AdminActions.AdminActions.use((actions) =>
				runBatch(
					new Set(emails),
					(email) => actions.removeInvite(ctx.actor, email),
					(email) => email,
					(email, error) => ({ email, error }),
				).pipe(Effect.map(({ succeeded, failed }) => ({ removed: succeeded, failed }))),
			),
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
			AdminActions.AdminActions.use((actions) =>
				runBatch(
					entries,
					(item) => (mode === "daily_limit" ? actions.setDailyCredits(ctx.actor, item.id, item.credits) : actions.grant(ctx.actor, item.id, item.credits ?? 0)),
					(item) => item,
					(item, error) => ({ id: item.id, error }),
				).pipe(Effect.map(({ succeeded, failed }) => ({ mode, updated: succeeded, failed }))),
			),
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
			AdminActions.AdminActions.use((actions) =>
				runBatch(
					decisions,
					(item) =>
						actions.answer(
							ctx.actor,
							ctx.origin,
							item.requestId,
							item.status === "approved" && item.credits !== undefined ? { status: "approved" as const, credits: item.credits } : { status: "declined" as const },
						),
					(item) => item.requestId,
					(item, error) => ({ requestId: item.requestId, error }),
				).pipe(Effect.map(({ succeeded, failed }) => ({ decided: succeeded, failed }))),
			),
	}),

	...MODERATION_TOOLS,
];

export const PEOPLE_TOOLSET: ToolsetDef = {
	id: "people",
	tools: PEOPLE_TOOLS,
	summarize: ({ hasWrites, features }) => {
		if (!hasWrites) return "people (directory, person detail, credit requests)";
		return features.microsoftEnabled
			? "people (directory, invites, credits, roles, bans, session/Microsoft access revocation)"
			: "people (directory, invites, credits, roles, bans, session revocation)";
	},
	quickMapLines: ({ hasWrites }) =>
		hasWrites
			? [
					"- People & credit requests: `list_people`, `get_person`, `list_credit_requests`",
					"- Invites & credits: `invite_people`, `remove_invite`, `adjust_credits`, `decide_credit_requests`",
					"- Roles & moderation: `update_user`, `ban_user`, `revoke_user_access`",
				]
			: ["- People & credit requests (read-only): `list_people`, `get_person`, `list_credit_requests`"],
	workflowSection: ({ hasWrites, features }) => {
		const lines = [
			"## 2. People, Credits & Moderation",
			"- Start with `list_people` (filter by `status`, `role`, or `query`) and `get_person` for 30-day usage, active sessions, and pending org invites.",
		];
		if (hasWrites) {
			lines.push(
				"- Onboarding: call `invite_people` (`sendEmail: false` by default; pass `resendExisting: true` to resend pending invite emails). Cancel unused invites with `remove_invite`.",
				'- Credits: review `list_credit_requests` (`status: "pending"`) and answer via `decide_credit_requests`. Use `adjust_credits` (`daily_limit` or `extra_today`) for proactive changes.',
				features.microsoftEnabled
					? "- Moderation: use `update_user` for role changes or unbans; use `revoke_user_access` (`sessions` or `microsoft`) without banning; use `ban_user` to block sign-in and revoke all tokens."
					: "- Moderation: use `update_user` for role changes or unbans; use `revoke_user_access` (`sessions`) without banning; use `ban_user` to block sign-in and revoke all tokens.",
			);
		}
		lines.push("");
		return lines;
	},
};
