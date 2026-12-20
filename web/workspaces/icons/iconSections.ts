// Adapted from frappe/frappe ui/src/components/IconPicker (MIT, see LICENSE).
// T3-style groups for browsing. The entire Lucide catalog is searchable, including tags.
const groups = [
	{
		label: "Work",
		icons: [
			"folder",
			"briefcase",
			"kanban",
			"calendar",
			"target",
			"flag",
			"presentation",
			"chart-line",
			"users",
			"mail",
			"messages-square",
			"megaphone",
			"handshake",
			"store",
			"package",
			"wallet",
			"truck",
			"clock",
			"calendar-days",
			"badge-check",
			"notebook",
			"clipboard-list",
			"chart-pie",
			"shopping-cart",
		],
	},
	{
		label: "Projects",
		icons: [
			"rocket",
			"lightbulb",
			"palette",
			"pen-tool",
			"camera",
			"headphones",
			"coffee",
			"trophy",
			"code-xml",
			"terminal",
			"git-branch",
			"database",
			"bot",
			"workflow",
			"blocks",
			"flask-conical",
			"clapperboard",
			"puzzle",
			"gamepad-2",
			"pencil",
			"ruler",
			"paintbrush",
			"sparkles",
			"atom",
		],
	},
	{
		label: "Resources",
		icons: [
			"school",
			"folder-open",
			"files",
			"file-text",
			"book-open",
			"notebook-pen",
			"library",
			"bookmark",
			"globe",
			"map-pin",
			"compass",
			"plane",
			"leaf",
			"sun",
			"heart",
			"star",
			"cloud",
			"mountain",
			"tree-pine",
			"train-front",
			"house",
			"graduation-cap",
			"map",
			"key",
		],
	},
];

const dashboardGroups = [
	{
		label: "Dashboards",
		icons: [
			"layout-dashboard",
			"chart-column",
			"chart-area",
			"chart-scatter",
			"gauge",
			"trending-up",
			"table-properties",
			"list-checks",
			"activity",
			"funnel",
			"receipt-text",
			"panels-top-left",
		],
	},
	...groups,
];

export const iconLabel = (name: string) => name.replaceAll("-", " ");

export function iconSections(query: string, tags: Record<string, string[]>, value?: string | null, defaultIcon?: string) {
	const needle = query.trim().toLowerCase().replace(/\s+/g, "-");
	if (!needle) {
		const suggestions = defaultIcon === "layout-dashboard" ? dashboardGroups : groups;
		const extra = value && Object.hasOwn(tags, value) && !suggestions.some((group) => group.icons.includes(value));
		return extra ? [{ label: "Selected", icons: [value] }, ...suggestions] : suggestions;
	}
	const matches = Object.keys(tags).filter((name) => name.includes(needle) || tags[name]?.some((tag) => tag.toLowerCase().replaceAll(" ", "-").includes(needle)));
	const score = (name: string) => (name === needle ? 0 : name.startsWith(needle) ? 1 : name.includes(needle) ? 2 : 3);
	matches.sort((a, b) => score(a) - score(b));
	return matches.length ? [{ label: "Results", icons: matches.slice(0, 96) }] : [];
}
