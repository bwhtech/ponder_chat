import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { z } from "zod";
import * as AdminReports from "../admin/AdminReports.ts";
import * as Settings from "../settings/Settings.ts";
import * as AdminWorkspaces from "../workspaces/admin.ts";
import { defineMcpTool, McpToolError, type McpToolSpec } from "./tool.ts";

type PrivateErrorCategory = "timeout" | "unsupported_file" | "provider" | "other";

const PRIVATE_ERROR_RULES: readonly { readonly category: PrivateErrorCategory; readonly pattern: RegExp }[] = [
	{ category: "timeout", pattern: /timeout|timed out/i },
	{ category: "unsupported_file", pattern: /unsupported|format|corrupt|too large|empty/i },
	{ category: "provider", pattern: /openrouter|rag|rate limit|upstream|network/i },
];

/** Maps private workspace indexing error text into fixed coarse buckets so no free-form text leaves MCP. */
function classifyPrivateError(message: string): PrivateErrorCategory {
	return PRIVATE_ERROR_RULES.find((rule) => rule.pattern.test(message))?.category ?? "other";
}

function summarizePrivateErrors(errors: ReadonlyArray<{ error: string; documents: number }>): { category: PrivateErrorCategory; documents: number }[] {
	const counts = new Map<PrivateErrorCategory, number>();
	for (const entry of errors) {
		const category = classifyPrivateError(entry.error);
		counts.set(category, (counts.get(category) ?? 0) + entry.documents);
	}
	return [...counts]
		.map(([category, documents]) => ({ category, documents }))
		.sort((a, b) => (b.documents !== a.documents ? b.documents - a.documents : a.category.localeCompare(b.category)));
}

/**
 * Org-admin read-only reporting tools.
 * Backed directly by AdminReports and AdminWorkspaces, preserving all privacy guarantees:
 * no chat contents, no thread titles, no private workspace invites, and private workspace
 * totals only (with coarse error categories instead of raw error strings).
 */
export const REPORT_TOOLS: readonly McpToolSpec[] = [
	defineMcpTool({
		name: "get_admin_summary",
		title: "Get admin summary",
		description: "Returns counts of pending extra-credit requests and pending invitations.",
		access: "org:admin",
		mode: "read",
		inputSchema: z.object({}),
		run: () => AdminReports.AdminReports.use((reports) => reports.summary),
	}),

	defineMcpTool({
		name: "get_usage_overview",
		title: "Get usage overview",
		description:
			"Returns organisation-wide usage metrics over 7, 14, or 30 days: active people, replies, credits, spend by model, chats vs schedules, system spend, reply feedback, and per-person totals.",
		access: "org:admin",
		mode: "read",
		inputSchema: z.object({
			days: z
				.union([z.literal(7), z.literal(14), z.literal(30)])
				.default(14)
				.describe("Number of UTC days to report: 7, 14, or 30."),
		}),
		run: ({ days }) => AdminReports.AdminReports.use((reports) => reports.overview(days)),
	}),

	defineMcpTool({
		name: "list_people",
		title: "List people",
		description: "Lists all accounts and pending invites with roles, ban status, daily credit limits, recent usage, and current organisation credit settings.",
		access: "org:admin",
		mode: "read",
		inputSchema: z.object({}),
		run: () =>
			Effect.all(
				{
					people: AdminReports.AdminReports.use((reports) => reports.people),
					settings: Settings.Settings.use((settings) => settings.get),
				},
				{ concurrency: "unbounded" },
			),
	}),

	defineMcpTool({
		name: "get_person",
		title: "Get person details",
		description: "Returns detailed 30-day usage, model breakdown, active sessions, chat count (no chat text), and pending org-level invites for one user ID or invited email.",
		access: "org:admin",
		mode: "read",
		inputSchema: z.object({
			id: z.string().trim().min(1).max(320).describe("User ID or invited email address."),
		}),
		run: ({ id }) =>
			Effect.gen(function* () {
				// Omit viewerId so private workspace invitations never leak through MCP, even if the admin has access.
				const detail = yield* AdminReports.AdminReports.use((reports) => reports.person(id));
				if (Option.isNone(detail)) return yield* new McpToolError({ message: "No one here." });
				const settings = yield* Settings.Settings.use((service) => service.get);
				return { ...detail.value, settings };
			}),
	}),

	defineMcpTool({
		name: "list_credit_requests",
		title: "List credit requests",
		description: "Lists pending requests for extra credits and requests decided in the last 30 days.",
		access: "org:admin",
		mode: "read",
		inputSchema: z.object({}),
		run: () => AdminReports.AdminReports.use((reports) => reports.requests),
	}),

	defineMcpTool({
		name: "list_admin_activity",
		title: "List admin activity log",
		description: "Returns a page of the immutable admin audit log, newest first. Optionally filter by user ID or email, or paginate with `before`.",
		access: "org:admin",
		mode: "read",
		inputSchema: z.object({
			before: z.number().int().positive().optional().describe("Event ID cursor returned in `next` from a previous page."),
			person: z.string().trim().min(1).max(320).optional().describe("Filter to events performed by or affecting this user ID or email."),
		}),
		run: ({ before, person }) => AdminReports.AdminReports.use((reports) => reports.activity({ olderThan: before, person })),
	}),

	defineMcpTool({
		name: "list_org_workspaces",
		title: "List organisation workspaces",
		description:
			"Lists workspaces open to the organisation in full (owner, documents, statuses, indexing cost, dashboard titles) plus anonymized aggregate totals for private workspaces.",
		access: "org:admin",
		mode: "read",
		inputSchema: z.object({}),
		run: () =>
			Effect.map(
				AdminWorkspaces.AdminWorkspaces.use((workspaces) => workspaces.report),
				(report) => ({
					org: report.org,
					private: {
						workspaces: report.private.workspaces,
						documents: report.private.documents,
						costUsd: report.private.costUsd,
						dashboardCount: report.private.dashboardCount,
						errorCategories: summarizePrivateErrors(report.private.errors),
					},
				}),
			),
	}),

	defineMcpTool({
		name: "get_org_workspace_document_log",
		title: "Get org workspace document indexing log",
		description: "Returns the indexing log for a document inside an organisation-wide workspace. Private or deleted workspaces return an error.",
		access: "org:admin",
		mode: "read",
		inputSchema: z.object({
			workspaceId: z.string().trim().min(1).max(120).describe("Organisation workspace ID."),
			documentId: z.string().trim().min(1).max(120).describe("Document ID."),
		}),
		run: ({ workspaceId, documentId }) =>
			Effect.gen(function* () {
				const log = yield* AdminWorkspaces.AdminWorkspaces.use((workspaces) => workspaces.documentLog(workspaceId, documentId));
				if (Option.isNone(log)) return yield* new McpToolError({ message: "Document log not found." });
				return log.value;
			}),
	}),
];
