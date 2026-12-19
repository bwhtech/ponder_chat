/**
 * Frappe dashboards as the server sends them to the page (server/frappe/, web/frappe/).
 * Every string here came from a Frappe site: the page shows it as text, never as HTML.
 */

/** "connected": Ponder holds the person's token. "needs_sign_in": it ended or was refused. */
export type FrappeSiteStatus = "connected" | "needs_sign_in" | "not_connected";

export type FrappeSiteView = {
	/** The site's host, such as erp.example.org: its id in Ponder's URLs. */
	id: string;
	name: string;
	url: string;
	status: FrappeSiteStatus;
};

/** One workspace the person can open on the site, as the site's own sidebar lists it. */
export type DashboardSummary = {
	name: string;
	title: string;
	/** The workspace it sits under in the site's sidebar, or null at the top. */
	parent: string | null;
};

/** A link to the site's desk, always on the site's own origin. */
export type DeskLink = { label: string; href: string };

/**
 * One block of a workspace, in the order the site lays them out. `width` is the site's
 * column count out of 12; the page lays each run of blocks out on that grid.
 */
export type DashboardBlock =
	| { kind: "heading"; text: string }
	| { kind: "spacer" }
	/** A number card. A null value is one Ponder does not compute (a custom method, a report, dynamic filters): it links to desk. */
	| { kind: "number"; label: string; value: number | null; href: string; width: number }
	| { kind: "shortcut"; label: string; href: string; width: number }
	| { kind: "links"; title: string; links: DeskLink[]; width: number }
	/** A block Ponder does not draw (a chart, a quick list, a custom block): a link to it on the site. */
	| { kind: "elsewhere"; label: string; href: string; width: number };

export type Dashboard = {
	name: string;
	title: string;
	/** The workspace on the site's desk. */
	href: string;
	blocks: DashboardBlock[];
};

/** What /oauth/frappe/callback tells the page that started a sign-in (web/frappe/sign-in.ts). */
export type FrappeSignInMessage = { type: "ponder:frappe-sign-in"; ok: boolean; site?: string; error?: string };
