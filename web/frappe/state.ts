import { ref } from "vue";
import { openWorkspaceKey } from "../workspaces/store";

/**
 * Which Frappe dashboard page is open: `?dashboards=<site>` (and `&dashboard=<name>`), in
 * place of the open chat. Small and in the first chunk: the URL decides the first page.
 */
export const openDashboardSite = ref(siteInUrl());
export const openDashboardName = ref(nameInUrl());

export function siteInUrl() {
	return new URL(location.href).searchParams.get("dashboards") ?? "";
}

export function nameInUrl() {
	return new URL(location.href).searchParams.get("dashboard") ?? "";
}

/** Opens a site's dashboards, on one of them when `name` is given. A new history entry when the site or the dashboard changes. */
export function showDashboards(site: string, name = "") {
	openDashboardSite.value = site;
	openDashboardName.value = name;
	openWorkspaceKey.value = "";
	const url = new URL(location.href);
	for (const key of ["t", "w", "dashboard"]) url.searchParams.delete(key);
	url.searchParams.set("dashboards", site);
	if (name) url.searchParams.set("dashboard", name);
	if (url.href !== location.href) history.pushState(null, "", url);
}

/** The first dashboard shown when none was picked: the same history entry. */
export function replaceDashboardName(name: string) {
	openDashboardName.value = name;
	const url = new URL(location.href);
	url.searchParams.set("dashboard", name);
	history.replaceState(history.state, "", url);
}

/** Leaves the dashboards page: a chat or a workspace opens in its place (threads.ts, workspaces/store.ts). */
export function leaveDashboards(url: URL) {
	url.searchParams.delete("dashboards");
	url.searchParams.delete("dashboard");
	openDashboardSite.value = "";
	openDashboardName.value = "";
}
