import { client, type Answer } from "../api";

export { ApiError, unwrap } from "../api";

/**
 * The admin API (server/admin/routes.ts), and the shapes it answers with, as the typed
 * client reads them from the routes. Usage numbers only: the API never returns chats.
 * The pages read each answer with unwrap(), which throws the server's message for a toast
 * or a dialog.
 */
export const admin = client.api.admin;
export const workspaces = client.api.workspaces;
export type WorkspaceOption = Answer<typeof workspaces.$get>["workspaces"][number];

export type SettingsData = Answer<typeof admin.settings.$get>;
export type Settings = Answer<typeof admin.settings.$put>;
/** The OpenRouter key in use, without the key itself (server/openrouter/OpenRouterKey.ts). */
export type KeyStatus = SettingsData["openRouterKey"];
export type Admin = SettingsData["admins"][number];

/** Sign in with Microsoft, as an admin set it, without the client secret (server/auth/microsoft.ts). */
export type SignInData = Answer<(typeof admin)["sign-in"]["$get"]>;
export type MicrosoftSignIn = SignInData["microsoft"];

/** Outgoing email settings, without the SMTP password (server/email/EmailSettings.ts). */
export type EmailData = Answer<typeof admin.email.$get>;
export type SmtpSettings = NonNullable<EmailData["smtp"]>;
export type EmailProvider = SmtpSettings["provider"];
export type SmtpSecurity = SmtpSettings["tls"];

export type Person = Answer<typeof admin.people.$get>["people"][number];

/** Teams (server/teams/Teams.ts). */
export type TeamSummary = Answer<typeof admin.teams.$get>["teams"][number];
export type TeamDetail = Answer<(typeof admin.teams)[":id"]["$get"]>["team"];
export type TeamMember = TeamDetail["members"][number];
export type TeamRole = TeamMember["role"];
export type TeamInvite = TeamDetail["invites"][number];
/** A person in the people search (GET /api/people). */
export type PersonFound = Answer<typeof client.api.people.$get>["people"][number];
export type PersonDetail = Answer<(typeof admin.people)[":id"]["$get"]>;

// Written out, not read from the routes. Where a page keeps an answer in one of them, the
// typecheck confirms that the answer fits.
export type Status = "active" | "invited" | "banned";
export type Day = { date: string; credits: number; replies: number };
export type ModelShare = { model: string; credits: number };
export type Overview = {
	today: { active: number; replies: number; credits: number; outOfCredits: number };
	yesterday: { active: number; replies: number };
	days: (Day & { active: number })[];
	byModel: ModelShare[];
	/** Chats and Schedules' runs, apart (server/admin/usage.ts). */
	bySource: { chats: SourceUsage; schedules: SourceUsage };
	/** The app's own calls, in US dollars: no one's credits (server/admin/usage.ts). */
	system: SystemSpend;
	/** Thumbs up / down on replies, by model (server/admin/usage.ts). */
	feedback: FeedbackSummary;
	people: { id: string; name: string; today: { used: number; limit: number }; credits: number; replies: number; activeDays: number }[];
	pendingRequests: number;
	creditsPerUsd: number;
};

export type SourceUsage = { credits: number; replies: number };
export type SystemSpend = { usd: number; calls: number; byFunction: { functionId: string; usd: number; calls: number }[] };
export type ModelFeedback = { model: string; up: number; down: number; downRate: number };
export type FeedbackSummary = { up: number; down: number; byModel: ModelFeedback[] };

/** GET /api/admin/workspaces (server/workspaces/admin.ts): workspaces open to everyone in full, private ones as totals. */
export type DocumentStatus = "reading" | "ready" | "failed";
/** How far an Indexing document is: the same as a workspace's (web/workspaces/documents.ts). */
export type DocumentProgress = { fraction: number; stage: string | null };
export type OrgDocument = {
	id: string;
	name: string;
	mediaType: string;
	size: number;
	status: DocumentStatus;
	error: string | null;
	createdAt: string;
	pages: number | null;
	progress: DocumentProgress | null;
	costUsd: number | null;
};
export type OrgWorkspace = {
	id: string;
	slug: string;
	name: string;
	description: string;
	icon: string | null;
	owner: { id: string; name: string; email: string };
	/** The people added to it. */
	memberCount: number;
	/** The active teams added to it. */
	teamCount: number;
	createdAt: string;
	updatedAt: string;
	documents: OrgDocument[];
	costUsd: number | null;
	/** Its Dashboards, oldest first: titles only, never a path or a site. */
	dashboardCount: number;
	dashboards: { id: string; title: string }[];
};
export type PrivateWorkspaces = {
	workspaces: number;
	documents: Record<DocumentStatus, number>;
	costUsd: number;
	errors: { error: string; documents: number }[];
	/** How many Dashboards they have together. */
	dashboardCount: number;
};
export type WorkspacesReport = { org: OrgWorkspace[]; private: PrivateWorkspaces };

type Requests = Answer<typeof admin.requests.$get>;
export type PendingRequest = Requests["pending"][number];
export type DecidedRequest = Requests["decided"][number];

/** A page of the log (server/admin/activity.ts). */
export type ActivityPage = Answer<typeof admin.activity.$get>;
export type Activity = ActivityPage["events"][number];

/** The built-in Tools (server/tools/ToolRegistry.ts), with the organisation's switch and settings for each. */
export type AdminTool = Answer<typeof admin.tools.$get>["tools"][number];

export type SkillSummary = Answer<typeof admin.skills.$get>["skills"][number];
export type SkillDetail = Answer<(typeof admin.skills)[":id"]["$get"]>;

export type Viewer = Answer<typeof client.api.me.$get>;

/** Who opened /admin. null when signed out (401 or 403). Throws when the server can't be reached or fails. */
export async function loadViewer(): Promise<Viewer | null> {
	const response = await client.api.me.$get();
	// The route's type has only its 200: the 401 comes from the session check before it.
	if ([401, 403].includes(response.status)) return null;
	if (!response.ok) throw new Error(`The server answered ${response.status}.`);
	return response.json();
}
