const EXACT_TABS = new Map<string, string>([
	["/requests", "requests"],
	["/people", "people"],
	["/teams", "org-teams"],
	["/skills", "skills"],
	["/tools", "tools"],
	["/workspaces", "workspaces"],
	["/activity", "activity"],
	["/settings", "general"],
	["/branding", "branding"],
	["/sign-in", "sign-in"],
	["/email", "email"],
]);

const DETAIL_PREFIXES: readonly (readonly [prefix: string, tab: string, param: string])[] = [
	["/people/", "people", "person"],
	["/teams/", "org-teams", "team"],
	["/skills/", "skills", "skill"],
];

function safeDecode(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

function queryParam(rawQuery: string, target: string): string | null {
	if (rawQuery === "") return null;
	for (const part of rawQuery.split("&")) {
		const eq = part.indexOf("=");
		if (eq === -1) continue;
		const key = safeDecode(part.slice(0, eq).replace(/\+/g, " "));
		if (key !== target) continue;
		return safeDecode(part.slice(eq + 1).replace(/\+/g, " "));
	}
	return null;
}

function settingsHref(tab: string, extra?: readonly [string, string]): string {
	const base = `/?settings=${encodeURIComponent(tab)}`;
	if (extra === undefined) return base;
	return `${base}&${extra[0]}=${encodeURIComponent(extra[1])}`;
}

/** Maps a legacy standalone `/admin` or `/admin/*` URL to the unified Settings dialog URL (`/?settings=<tab>`). */
export function adminRedirectUrl(rawUrl: string): string {
	const [rawPath = "/admin", rawQuery = ""] = rawUrl.split("?");
	const stripped = rawPath.replace(/^\/admin(?=\/|$)/, "").replace(/\/+$/, "");
	const subpath = stripped === "" ? "/" : stripped;

	const exact = EXACT_TABS.get(subpath);
	if (exact !== undefined) {
		const person = exact === "activity" ? queryParam(rawQuery, "person") : null;
		return person !== null && person !== "" ? settingsHref(exact, ["person", person]) : settingsHref(exact);
	}
	for (const [prefix, tab, param] of DETAIL_PREFIXES) {
		if (subpath.startsWith(prefix)) {
			return settingsHref(tab, [param, safeDecode(subpath.slice(prefix.length))]);
		}
	}
	return settingsHref("overview");
}
