import { brandName } from "../brand";

/**
 * Empty-section setup steps for a workspace page (WorkspaceAbout.vue, WorkspaceDashboards.vue).
 */
export type SetupStepKey = "instructions" | "documents" | "connectors" | "dashboards";
export type SetupStep = {
	key: SetupStepKey;
	title: string;
	/** What the step is for, in one line. */
	description: string;
	/** The row's button: what it does, which is also its name for screen readers. */
	action: string;
};

/** One setup step as an empty workspace section row shows it. */
export function setupStep(key: SetupStepKey): SetupStep {
	const name = brandName.value;
	switch (key) {
		case "instructions":
			return { key, title: "Instructions", description: `Tell ${name} how to answer here.`, action: "Add instructions" };
		case "documents":
			return { key, title: "Sources", description: `Add files for ${name} to answer from.`, action: "Upload files" };
		case "connectors":
			return { key, title: "Connectors", description: `Give ${name} access to your tools.`, action: "Add connector" };
		case "dashboards":
			return { key, title: "Dashboards", description: "Open a live Frappe page beside your chat.", action: "Add dashboard" };
	}
}
