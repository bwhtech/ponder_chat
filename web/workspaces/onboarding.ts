import { brandName } from "../brand";
import { canEdit, isShared } from "./access";
import type { WorkspaceDetail } from "./store";

/**
 * The setup cards a new workspace shows its editors at the top of its page, while they have
 * no chat in it (WorkspaceOnboarding.vue). A card is a step to do; a done step's card leaves,
 * and what it added shows in the page's sections below (WorkspaceAbout.vue).
 */
export type SetupStepKey = "instructions" | "documents" | "connectors" | "people" | "dashboards";
export type SetupStep = {
	key: SetupStepKey;
	title: string;
	/** What the step is for, in one line. */
	description: string;
	done: boolean;
	/** The card's button: what it does, which is also its name for screen readers. */
	action: string;
};

/** What each step says, on its setup card and on the card an empty section of the page shows (WorkspaceAbout.vue). */
function stepText(key: SetupStepKey): Omit<SetupStep, "key" | "done"> {
	const name = brandName.value;
	switch (key) {
		case "instructions":
			return { title: "Instructions", description: `Tell ${name} how to answer here.`, action: "Add instructions" };
		case "documents":
			return { title: "Sources", description: `Add files for ${name} to answer from.`, action: "Upload files" };
		case "connectors":
			return { title: "Connectors", description: `Give ${name} access to your tools.`, action: "Add connector" };
		case "people":
			return { title: "People", description: "Invite people to this workspace.", action: "Share workspace" };
		case "dashboards":
			return { title: "Dashboards", description: "Open a live Frappe page beside your chat.", action: "Add dashboard" };
	}
}

/** One step, as its card shows it. */
export function setupStep(key: SetupStepKey, done = false): SetupStep {
	return { key, ...stepText(key), done };
}

/**
 * The steps this person can take: Instructions, Sources and Connectors for whoever can edit,
 * and People for whoever can share it (everyone who can edit, server/workspaces/access.ts).
 * People is done once someone is added, or the workspace is open to everyone. Dashboards come
 * last, only where this server shows them (`dashboards`, account.ts dashboardsFeature), and are
 * done once the workspace has one.
 */
export function setupSteps(workspace: WorkspaceDetail, dashboards = false): SetupStep[] {
	if (!canEdit(workspace)) return [];
	const steps: SetupStep[] = [
		// Any text: a code fence alone is instructions too.
		setupStep("instructions", workspace.instructions.trim() !== ""),
		setupStep("documents", workspace.documents.length > 0),
		setupStep("connectors", (workspace.connectors?.length ?? 0) > 0),
	];
	if (workspace.canShare) steps.push(setupStep("people", isShared(workspace)));
	if (dashboards) steps.push(setupStep("dashboards", workspace.dashboards.length > 0));
	return steps;
}
