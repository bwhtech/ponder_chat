import { ref } from "vue";
import { client, unwrap } from "../api";
import type { Dashboard, DashboardSummary, FrappeSiteView } from "../../shared/frappe-dashboards";

/**
 * Frappe dashboards (server/frappe/): the sites in PONDER_FRAPPE_SITES with the person's
 * sign-in status, and their dashboards, read from the site each time. Never a token.
 */
export type { Dashboard, DashboardBlock, DashboardSummary, FrappeSignInMessage, FrappeSiteView } from "../../shared/frappe-dashboards";

/** Undefined until loaded; empty when no site is set up, and then Dashboards is not shown. */
export const frappeSites = ref<FrappeSiteView[] | undefined>();

const api = client.api.frappe.sites;
const site = (id: string) => ({ param: { site: encodeURIComponent(id) } });

export async function loadFrappeSites() {
	frappeSites.value = (await unwrap(api.$get(), "The sites could not load.")).sites;
}

export async function signInUrl(id: string) {
	return (await unwrap(api[":site"]["sign-in"].$post(site(id)), "The sign-in could not start.")).url;
}

export async function disconnect(id: string) {
	await unwrap(api[":site"].$delete(site(id)), "Could not disconnect.");
}

export async function loadDashboards(id: string): Promise<DashboardSummary[]> {
	return (await unwrap(api[":site"].dashboards.$get(site(id)), "The dashboards could not load.")).dashboards;
}

export async function loadDashboard(id: string, name: string): Promise<Dashboard> {
	return (await unwrap(api[":site"].dashboards[":name"].$get({ param: { site: encodeURIComponent(id), name: encodeURIComponent(name) } }), "The dashboard could not load."))
		.dashboard;
}
