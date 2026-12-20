/**
 * A Frappe site that opens in a frame on Ponder's page (PONDER_FRAPPE_SITES, docs/adr/0003),
 * with the sign-in that the person's browser already has there.
 */
export type FrappeSite = {
	/** The site's host, such as erp.example.org: its id in Ponder's URL. */
	id: string;
	name: string;
	/** The page of the site that the frame opens. */
	address: string;
	/** The height in pixels of the site's own top bar, which the frame leaves out of view. 0 shows the whole page. */
	hideTop: number;
};
