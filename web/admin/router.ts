import type { RouteRecordRaw } from "vue-router";
import { isMobile } from "./lib/viewport";
import { settingsOpen } from "./store";

// Each page is its own chunk, so the first page opened loads only its own code: the charts
// come with Overview and a person, CodeMirror, KaTeX and highlight.js with a skill.
const Overview = () => import("./pages/Overview.vue");
const Requests = () => import("./pages/Requests.vue");
const People = () => import("./pages/People.vue");
const Person = () => import("./pages/Person.vue");
const Skills = () => import("./pages/Skills.vue");
const SkillEdit = () => import("./pages/SkillEdit.vue");
const Teams = () => import("./pages/Teams.vue");
const Team = () => import("./pages/Team.vue");
const Tools = () => import("./pages/Tools.vue");
const Workspaces = () => import("./pages/Workspaces.vue");
const Activity = () => import("./pages/Activity.vue");
const Settings = () => import("./pages/Settings.vue");

/** Every page's code. */
export const pages = [Overview, Requests, People, Person, Skills, SkillEdit, Teams, Team, Tools, Workspaces, Activity, Settings];

/**
 * The pages worth warming while the browser is idle for this viewer and viewport.
 * Excludes SkillEdit (heavy CodeMirror editor), desktop Settings (opens as a dialog instead),
 * and org-only routes for team admins.
 */
export function warmablePages(adminScope: "org" | "team" | null | undefined, mobile: boolean) {
	if (adminScope === "team") return [Teams, Team];
	if (adminScope !== "org") return [];
	return mobile
		? [Overview, Requests, People, Person, Skills, Teams, Team, Tools, Workspaces, Activity, Settings]
		: [Overview, Requests, People, Person, Skills, Teams, Team, Tools, Workspaces, Activity];
}

export const routes: RouteRecordRaw[] = [
	{ path: "/", component: Overview },
	{ path: "/requests", component: Requests },
	{ path: "/people", component: People },
	{ path: "/people/:id", component: Person, props: true },
	{ path: "/skills", component: Skills },
	{ path: "/skills/:id(\\d+)", component: SkillEdit, props: true },
	{ path: "/teams", component: Teams },
	{ path: "/teams/:id", component: Team, props: true },
	{ path: "/tools", component: Tools },
	{ path: "/workspaces", component: Workspaces },
	{ path: "/activity", component: Activity },
	// A page on phones. Wider screens open the settings dialog instead: over the page they
	// are on, or over the overview when /admin/settings is the first page opened. The guard
	// runs before the page's code loads, so wider screens never load it.
	{
		path: "/settings",
		component: Settings,
		beforeEnter: (_to, from) => {
			if (isMobile.value) return true;
			settingsOpen.value = true;
			return from.matched.length ? false : "/";
		},
	},
	{ path: "/:path(.*)*", redirect: "/" },
];
