/**
 * A Frappe workspace turned into Ponder's blocks. Pure: nothing here reaches a site.
 */
import { assert, describe, it } from "@effect/vitest";
import { computable, dashboardBlocks, plainText, type DesktopPage, type NumberCards, type SidebarPage } from "./blocks.ts";

const ORIGIN = "https://erp.example.org";

const workspace = (content: unknown[]): SidebarPage => ({ name: "Reports", title: "Reports", public: 1, content: JSON.stringify(content) });

describe("frappe dashboard blocks", () => {
	it("reads a header's HTML as text", () => {
		assert.strictEqual(plainText('<span class="h4"><b>Modules &amp; Reports</b></span>'), "Modules & Reports");
	});

	it("leaves out a block whose card the person may not see", () => {
		const blocks = dashboardBlocks(ORIGIN, workspace([{ type: "number_card", data: { number_card_name: "Open Orders", col: 3 } }]), { number_cards: { items: [] } }, new Map());
		assert.deepStrictEqual(blocks, []);
	});

	it("gives a computed number card its value, and links it to its list", () => {
		const numbers: NumberCards = new Map([["Open Orders", { value: 24, card: { name: "Open Orders", document_type: "Sales Order" } }]]);
		const page: DesktopPage = { number_cards: { items: [{ number_card_name: "Open Orders", label: "Open Orders" }] } };
		const [block] = dashboardBlocks(ORIGIN, workspace([{ type: "number_card", data: { number_card_name: "Open Orders", col: 3 } }]), page, numbers);
		assert.deepStrictEqual(block, { kind: "number", label: "Open Orders", value: 24, href: `${ORIGIN}/app/sales-order`, width: 3 });
	});

	it("drops a shortcut whose URL is not http(s)", () => {
		const page: DesktopPage = { shortcuts: { items: [{ label: "Help", type: "URL", url: "javascript:alert(1)" }] } };
		assert.deepStrictEqual(dashboardBlocks(ORIGIN, workspace([{ type: "shortcut", data: { shortcut_name: "Help" } }]), page, new Map()), []);
	});

	it("links a card's query report on the site's desk", () => {
		const page: DesktopPage = {
			cards: {
				items: [{ label: "Attendance", links: [{ label: "Daily Attendance", link_type: "Report", link_to: "Daily Attendance", is_query_report: 1 }] }],
			},
		};
		const [block] = dashboardBlocks(ORIGIN, workspace([{ type: "card", data: { card_name: "Attendance", col: 4 } }]), page, new Map());
		assert.deepStrictEqual(block, {
			kind: "links",
			title: "Attendance",
			links: [{ label: "Daily Attendance", href: `${ORIGIN}/app/query-report/Daily%20Attendance` }],
			width: 4,
		});
	});

	it("computes only Document Type cards with no dynamic filters", () => {
		assert.deepStrictEqual(computable({ name: "Open Orders", type: "Document Type", document_type: "Sales Order", filters_json: '[["Sales Order","is_active","=",1]]' }), {
			filters: '[["Sales Order","is_active","=",1]]',
		});
		assert.isUndefined(
			computable({
				name: "Orders by State",
				type: "Document Type",
				document_type: "Sales Order",
				dynamic_filters_json: '[["Sales Order","state","=","frappe.defaults.get_user_default(\'State\')"]]',
			}),
		);
		assert.isUndefined(computable({ name: "Monthly Visits", type: "Custom" }));
	});
});
