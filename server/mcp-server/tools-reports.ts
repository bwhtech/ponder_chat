import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { z } from "zod";
import * as AdminReports from "../admin/AdminReports.ts";
import * as AdminWorkspaces from "../workspaces/admin.ts";
import { defineMcpTool, McpToolError, type McpToolSpec, type ToolsetDef } from "./tool.ts";

type PrivateErrorCategory = "timeout" | "unsupported_file" | "provider" | "other";

const PRIVATE_ERROR_RULES: readonly { readonly category: PrivateErrorCategory; readonly pattern: RegExp }[] = [
	{ category: "timeout", pattern: /timeout|timed out/i },
	{ category: "unsupported_file", pattern: /unsupported|format|corrupt|too large|empty/i },
	{ category: "provider", pattern: /openrouter|rag|rate limit|upstream|network/i },
];

/** Maps private Workspace indexing error text into fixed coarse buckets so no free-form text leaves MCP. */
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

function compactWorkspace(workspace: AdminWorkspaces.OrgWorkspace) {
	return {
		id: workspace.id,
		slug: workspace.slug,
		name: workspace.name,
		...(workspace.description !== "" && { description: workspace.description }),
		owner: workspace.owner,
		memberCount: workspace.memberCount,
		teamCount: workspace.teamCount,
		createdAt: workspace.createdAt,
		updatedAt: workspace.updatedAt,
		documents: workspace.documents,
		costUsd: workspace.costUsd,
		dashboardCount: workspace.dashboardCount,
		...(workspace.dashboards.length > 0 && { dashboards: workspace.dashboards }),
	};
}

/**
 * Org-admin read-only reporting tools (`reports` toolset).
 * Preserves all privacy boundaries: no chat contents, no thread titles, and
 * anonymized private Workspace totals with coarse error categories only.
 */
export const REPORT_TOOLS: readonly McpToolSpec[] = [
	defineMcpTool({
		name: "get_usage_overview",
		toolset: "reports",
		title: "Get usage overview",
		description:
			"Org usage metrics, model/system spend, feedback, top spenders, and pending request/invite counts. Defaults to 14 days and top 25 people. Use list_admin_activity for audit events.",
		access: "org:admin",
		mode: "read",
		inputSchema: z.strictObject({
			days: z.literal([7, 14, 30]).default(14).describe("UTC window in days."),
			topPeople: z.number().int().min(1).max(100).default(25).describe("Maximum top spenders returned."),
		}),
		run: ({ days, topPeople }) =>
			Effect.all(
				{
					overview: AdminReports.AdminReports.use((reports) => reports.overview(days)),
					summary: AdminReports.AdminReports.use((reports) => reports.summary),
				},
				{ concurrency: "unbounded" },
			).pipe(
				Effect.map(({ overview, summary }) => ({
					...overview,
					pendingInvites: summary.invited,
					totalPeople: Array.isArray(overview.people) ? overview.people.length : 0,
					people: Array.isArray(overview.people) ? overview.people.slice(0, topPeople) : [],
				})),
			),
	}),

	defineMcpTool({
		name: "list_admin_activity",
		toolset: "reports",
		title: "List admin activity",
		description:
			"Paginated immutable admin audit log, newest first (default 25 events). Pass `before` from `next` to paginate, or `person` to filter. Use get_usage_overview for spend metrics.",
		access: "org:admin",
		mode: "read",
		inputSchema: z.strictObject({
			before: z.number().int().positive().optional().describe("Event ID cursor from previous `next`."),
			person: z.string().trim().min(1).max(320).optional().describe("Filter by actor or target user ID/email."),
			limit: z.number().int().min(1).max(50).default(25).describe("Events per page."),
		}),
		run: ({ before, person, limit }) =>
			AdminReports.AdminReports.use((reports) => reports.activity({ olderThan: before, person })).pipe(
				Effect.map((page) => {
					const sliced = page.events.slice(0, limit);
					const hasMoreInPage = page.events.length > limit;
					const lastIncluded = sliced.at(-1);
					const next = hasMoreInPage && lastIncluded !== undefined ? lastIncluded.id : page.next;
					return { events: sliced, next, person: page.person };
				}),
			),
	}),

	defineMcpTool({
		name: "list_org_workspaces",
		toolset: "reports",
		title: "List organisation workspaces",
		description:
			"Lists org-open workspaces (owner, documents, indexing cost, dashboards) plus anonymized private workspace totals. Never exposes private workspace names or errors.",
		access: "org:admin",
		mode: "read",
		inputSchema: z.strictObject({}),
		run: () =>
			Effect.map(
				AdminWorkspaces.AdminWorkspaces.use((workspaces) => workspaces.report),
				(report) => ({
					org: report.org.map(compactWorkspace),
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
		name: "get_document_log",
		toolset: "reports",
		title: "Get document indexing log",
		description: "Returns indexing steps and cost for one document in an org-open workspace (from list_org_workspaces). Errors for private or deleted workspaces.",
		access: "org:admin",
		mode: "read",
		enabled: (features) => features.ragEnabled,
		inputSchema: z.strictObject({
			workspaceId: z.string().trim().min(1).max(120).describe("Org-open workspace ID."),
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

export const REPORTS_TOOLSET: ToolsetDef = {
	id: "reports",
	tools: REPORT_TOOLS,
	summarize: ({ names }) =>
		names.has("get_document_log") ? "reports (usage overview, audit activity, org workspaces, document logs)" : "reports (usage overview, audit activity, org workspaces)",
	quickMapLines: ({ names }) => [
		"- Health, spend, and pending counts: `get_usage_overview`",
		"- Audit trail: `list_admin_activity`",
		names.has("get_document_log") ? "- Org-open Workspaces & Source logs: `list_org_workspaces`, `get_document_log`" : "- Org-open Workspaces: `list_org_workspaces`",
	],
	workflowSection: ({ names }) => [
		"## 1. Daily Health & Audit Triage",
		"- Call `get_usage_overview` (defaults to 14 days, top 25 people) to review spend, model breakdown, feedback, `pendingRequests`, and `pendingInvites`.",
		'- Call `list_admin_activity` with `person` or cursor `before` to inspect recent admin changes (MCP actions carry `via: "mcp"` and `clientId`).',
		names.has("get_document_log")
			? "- Call `list_org_workspaces` for org-open Workspaces and anonymized private totals, then `get_document_log` for any failed org-open Source."
			: "- Call `list_org_workspaces` for org-open Workspaces and anonymized private totals.",
		"",
	],
};
