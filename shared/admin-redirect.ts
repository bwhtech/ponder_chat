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

function safeDecode(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

/** Maps a legacy standalone `/admin` or `/admin/*` URL to the unified Settings dialog URL (`/?settings=<tab>`). */
export function adminRedirectUrl(rawUrl: string): string {
	const [rawPath = "/admin", rawQuery = ""] = rawUrl.split("?");
	const stripped = rawPath.replace(/^\/admin(?=\/|$)/, "").replace(/\/+$/, "");
	const subpath = stripped === "" ? "/" : stripped;
	const incoming = new URLSearchParams(rawQuery);
	const params = new URLSearchParams();

	const exact = EXACT_TABS.get(subpath);
	if (exact !== undefined) {
		params.set("settings", exact);
		if (exact === "activity") {
			const person = incoming.get("person");
			if (person !== null && person !== "") params.set("person", person);
		}
		return `/?${params.toString()}`;
	}
	if (subpath.startsWith("/people/")) {
		params.set("settings", "people");
		params.set("person", safeDecode(subpath.slice("/people/".length)));
		return `/?${params.toString()}`;
	}
	if (subpath.startsWith("/teams/")) {
		params.set("settings", "org-teams");
		params.set("team", safeDecode(subpath.slice("/teams/".length)));
		return `/?${params.toString()}`;
	}
	if (subpath.startsWith("/skills/")) {
		params.set("settings", "skills");
		params.set("skill", safeDecode(subpath.slice("/skills/".length)));
		return `/?${params.toString()}`;
	}
	params.set("settings", "overview");
	return `/?${params.toString()}`;
}
