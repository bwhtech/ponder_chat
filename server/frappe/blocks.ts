import * as Schema from "effect/Schema";
import type { DashboardBlock, DashboardSummary, DeskLink } from "../../shared/frappe-dashboards.ts";

/**
 * A Frappe workspace, as the site's desk API gives it, turned into Ponder's blocks
 * (shared/frappe-dashboards.ts). Pure: FrappeDashboards.ts does the calls.
 *
 * The layout is the workspace's `content` (Editor.js blocks that name a card, a shortcut
 * or a number card); the things they name come from get_desktop_page, which leaves out
 * what the person may not see. A block whose thing is not there is left out too.
 *
 * Every string is the site's: text only, and every link is built here, on the site's origin.
 */

const optionalString = Schema.optional(Schema.NullOr(Schema.String));
const optionalNumber = Schema.optional(Schema.NullOr(Schema.Number));

/** One page of get_workspace_sidebar_items. */
export const SidebarPage = Schema.Struct({
	name: Schema.String,
	title: Schema.String,
	public: optionalNumber,
	parent_page: optionalString,
	content: optionalString,
	is_hidden: optionalNumber,
});
export type SidebarPage = typeof SidebarPage.Type;

const Link = Schema.Struct({
	label: optionalString,
	link_type: optionalString,
	link_to: optionalString,
	is_query_report: optionalNumber,
	report_ref_doctype: optionalString,
	hidden: optionalNumber,
});

const Card = Schema.Struct({ label: Schema.String, links: Schema.Array(Link) });

const Shortcut = Schema.Struct({
	label: Schema.String,
	type: optionalString,
	link_to: optionalString,
	url: optionalString,
	doc_view: optionalString,
	is_query_report: optionalNumber,
	ref_doctype: optionalString,
});

const NamedItem = Schema.Struct({ label: optionalString });
const itemsOf = <S extends Schema.Top>(item: S) => Schema.optional(Schema.Struct({ items: Schema.Array(item) }));

/** get_desktop_page's answer: the things the layout names, each list already cut to what the person may see. */
export const DesktopPage = Schema.Struct({
	cards: itemsOf(Card),
	shortcuts: itemsOf(Shortcut),
	number_cards: itemsOf(Schema.Struct({ number_card_name: Schema.String, label: optionalString })),
	charts: itemsOf(Schema.Struct({ chart_name: Schema.String, label: optionalString })),
	quick_lists: itemsOf(NamedItem),
	custom_blocks: itemsOf(Schema.Struct({ custom_block_name: Schema.String, label: optionalString })),
});
export type DesktopPage = typeof DesktopPage.Type;

/** The fields of a Number Card that say whether Ponder can compute it. */
export const NumberCard = Schema.Struct({
	name: Schema.String,
	type: optionalString,
	document_type: optionalString,
	filters_json: optionalString,
	dynamic_filters_json: optionalString,
});
export type NumberCard = typeof NumberCard.Type;

/** A number card Ponder computes, with the filters it passes: a Document Type card with no dynamic filters. */
export function computable(card: NumberCard): { filters: string } | undefined {
	if (card.type !== "Document Type" || !card.document_type) return undefined;
	if (!isEmptyJson(card.dynamic_filters_json)) return undefined;
	return { filters: card.filters_json || "[]" };
}

const isEmptyJson = (json: string | null | undefined) => !json || ["[]", "{}", "null"].includes(json.replace(/\s/g, ""));

/** The workspaces the person can open, in the site's sidebar order. */
export function summaries(pages: ReadonlyArray<SidebarPage>): DashboardSummary[] {
	return pages.filter((page) => !page.is_hidden).map((page) => ({ name: page.name, title: page.title, parent: page.parent_page || null }));
}

const EditorBlock = Schema.Struct({ type: Schema.String, data: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)) });
const decodeContent = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(EditorBlock)));

export type NumberCards = ReadonlyMap<string, { value: number | null; card: NumberCard | undefined }>;

/** The workspace's blocks. `numbers` holds each number card's value, by its name. */
export function dashboardBlocks(origin: string, workspace: SidebarPage, page: DesktopPage, numbers: NumberCards): DashboardBlock[] {
	const layout = decodeContent(workspace.content ?? "[]");
	if (layout._tag === "None") return [];
	const workspaceHref = deskHref(origin, workspaceRoute(workspace));
	const blocks: DashboardBlock[] = [];
	for (const { type, data = {} } of layout.value) {
		const width = Math.min(12, Math.max(1, Number(data.col) || 12));
		const named = (key: string) => (typeof data[key] === "string" ? (data[key] as string) : "");
		switch (type) {
			case "header": {
				const text = plainText(named("text"));
				if (text) blocks.push({ kind: "heading", text });
				break;
			}
			case "spacer":
				blocks.push({ kind: "spacer" });
				break;
			case "number_card": {
				const item = page.number_cards?.items.find((card) => card.number_card_name === named("number_card_name"));
				if (!item) break;
				const { value = null, card } = numbers.get(item.number_card_name) ?? {};
				const href = card?.document_type && value !== null ? deskHref(origin, `/app/${slug(card.document_type)}`) : workspaceHref;
				blocks.push({ kind: "number", label: item.label || item.number_card_name, value, href, width });
				break;
			}
			case "shortcut": {
				const shortcut = page.shortcuts?.items.find((item) => item.label === named("shortcut_name"));
				const href = shortcut && shortcutHref(origin, shortcut);
				if (shortcut && href) blocks.push({ kind: "shortcut", label: shortcut.label, href, width });
				break;
			}
			case "card": {
				const card = page.cards?.items.find((item) => item.label === named("card_name"));
				if (!card) break;
				const links = card.links.flatMap((link): DeskLink[] => {
					const href = !link.hidden && link.label && linkHref(origin, link);
					return href ? [{ label: link.label!, href }] : [];
				});
				if (links.length) blocks.push({ kind: "links", title: card.label, links, width });
				break;
			}
			case "chart": {
				const chart = page.charts?.items.find((item) => item.chart_name === named("chart_name"));
				if (chart) blocks.push({ kind: "elsewhere", label: chart.label || chart.chart_name, href: workspaceHref, width });
				break;
			}
			case "quick_list": {
				const label = named("quick_list_name");
				if (page.quick_lists?.items.some((item) => item.label === label)) blocks.push({ kind: "elsewhere", label, href: workspaceHref, width });
				break;
			}
			case "custom_block": {
				const block = page.custom_blocks?.items.find((item) => item.custom_block_name === named("custom_block_name"));
				if (block) blocks.push({ kind: "elsewhere", label: block.label || block.custom_block_name, href: workspaceHref, width });
				break;
			}
		}
	}
	return withoutStraySpacers(blocks);
}

/** No spacer at the start or the end, and never two in a row. */
function withoutStraySpacers(blocks: DashboardBlock[]) {
	return blocks.filter((block, index) => block.kind !== "spacer" || (index > 0 && index < blocks.length - 1 && blocks[index - 1]!.kind !== "spacer"));
}

/** The workspace on the site's desk. A private one's route carries the owner's name, as desk's sidebar does. */
export function workspaceRoute(workspace: Pick<SidebarPage, "title" | "public">) {
	return workspace.public ? `/app/${slug(workspace.title)}` : `/app/private/${slug(workspace.title)}`;
}

/** As desk's frappe.router.slug. */
const slug = (name: string) => encodeURIComponent(name.toLowerCase().replace(/ /g, "-"));

const deskHref = (origin: string, path: string) => new URL(path, origin).toString();

/** Desk's routes for a DocType's views (frappe.utils.generate_route). The list is the default. */
const VIEWS: Record<string, string> = {
	"Report Builder": "/view/report",
	Kanban: "/view/kanban",
	Dashboard: "/view/dashboard",
	Calendar: "/view/calendar",
	Tree: "/view/tree",
	New: "/new",
};

function routeOf(type: string | null | undefined, name: string | null | undefined, report: { isQueryReport: boolean; refDoctype: string | null | undefined }) {
	if (!name) return undefined;
	switch (type) {
		case "DocType":
			return `/app/${slug(name)}`;
		case "Report":
			return report.isQueryReport || !report.refDoctype
				? `/app/query-report/${encodeURIComponent(name)}`
				: `/app/${slug(report.refDoctype)}/view/report/${encodeURIComponent(name)}`;
		case "Page":
			return `/app/${encodeURIComponent(name)}`;
		case "Dashboard":
			return `/app/dashboard-view/${encodeURIComponent(name)}`;
		default:
			return undefined;
	}
}

function shortcutHref(origin: string, shortcut: typeof Shortcut.Type) {
	if (shortcut.type === "URL") return httpUrl(shortcut.url);
	const route = routeOf(shortcut.type, shortcut.link_to, { isQueryReport: Boolean(shortcut.is_query_report), refDoctype: shortcut.ref_doctype });
	if (!route) return undefined;
	return deskHref(origin, shortcut.type === "DocType" ? `${route}${VIEWS[shortcut.doc_view ?? ""] ?? ""}` : route);
}

function linkHref(origin: string, link: typeof Link.Type) {
	const route = routeOf(link.link_type, link.link_to, { isQueryReport: Boolean(link.is_query_report), refDoctype: link.report_ref_doctype });
	return route && deskHref(origin, route);
}

/** An http(s) address, or none: a shortcut's URL is the site's text, and javascript: must not become a link. */
function httpUrl(url: string | null | undefined) {
	if (!url) return undefined;
	try {
		const parsed = new URL(url);
		return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : undefined;
	} catch {
		return undefined;
	}
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " };

/** A header's HTML as its text: tags out, the common entities read, spaces folded. */
export function plainText(html: string) {
	return html
		.replace(/<[^>]*>/g, " ")
		.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, name: string) => ENTITIES[name]!)
		.replace(/\s+/g, " ")
		.trim();
}
