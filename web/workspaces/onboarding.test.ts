import type { WorkspaceConnectorView } from "../../shared/connectors";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_APP_NAME, setAppName } from "../brand";
import type { WorkspaceDocument } from "./documents";
import { accessIcon, isShared, sharedWith } from "./access";
import { setupSteps } from "./onboarding";
import type { WorkspaceDetail } from "./store";

const owner = { id: "u1", name: "Ana", email: "ana@example.test" };

function workspace(changes: Partial<WorkspaceDetail> = {}): WorkspaceDetail {
	return {
		id: "w1",
		slug: "hr-policies",
		orgAccess: "none",
		name: "HR Policies",
		description: "",
		icon: null,
		access: "owner",
		memberCount: 0,
		teamCount: 0,
		updatedAt: "2026-11-18T10:00:00.000Z",
		instructions: "",
		owner,
		canShare: true,
		canDelete: true,
		canChangeOrgAccess: false,
		createdAt: "2026-11-18T10:00:00.000Z",
		members: [],
		teams: [],
		documents: [],
		connectors: [],
		dashboards: [],
		...changes,
	};
}

function document(name: string, status: WorkspaceDocument["status"] = "ready"): WorkspaceDocument {
	return { id: name, name, mediaType: "application/pdf", size: 120, status, error: null, createdAt: "2026-11-18T10:00:00.000Z", pages: null, progress: null };
}

function connector(name = "Linear"): WorkspaceConnectorView {
	return {
		id: "c1",
		scope: "workspace",
		workspaceId: "w1",
		name,
		url: "https://mcp.linear.app/mcp",
		host: "mcp.linear.app",
		transport: "http",
		auth: "oauth",
		headerNames: [],
		oauthClientId: null,
		serverName: null,
		icon: null,
		createdAt: "2026-11-18T10:00:00.000Z",
		status: "not_connected",
		connectionId: null,
		enabled: true,
		lastError: null,
		toolsCheckedAt: null,
		lastUsedAt: null,
		tools: [],
	};
}

describe("a new workspace's setup steps", () => {
	it("the owner of a new private workspace has four steps, none done", () => {
		const steps = setupSteps(workspace());
		expect(steps.map((step) => [step.key, step.done, step.action])).toEqual([
			["instructions", false, "Add instructions"],
			["documents", false, "Upload files"],
			["connectors", false, "Add connector"],
			["people", false, "Share workspace"],
		]);
	});

	it("a step is done once it has something: instructions, a document of any status, a connector, someone to share with", () => {
		const steps = setupSteps(workspace({ instructions: "## Cite the **leave** policy", documents: [document("a.md", "reading")], connectors: [connector()], memberCount: 1 }));
		expect(steps.map((step) => step.done)).toEqual([true, true, true, true]);
	});

	it("instructions in a code fence are done too, and spaces alone are not", () => {
		expect(setupSteps(workspace({ instructions: "```\n```" }))[0]?.done).toBe(true);
		expect(setupSteps(workspace({ instructions: "  \n " }))[0]?.done).toBe(false);
	});

	it("People is done once the workspace is open to everyone, also with nobody added", () => {
		expect(setupSteps(workspace({ orgAccess: "ask", access: "edit" })).map((step) => [step.key, step.done])).toEqual([
			["instructions", false],
			["documents", false],
			["connectors", false],
			["people", true],
		]);
	});

	it("adds Dashboards as the fifth step only where Dashboards are on, done once the workspace has one", () => {
		expect(setupSteps(workspace(), true).map((step) => [step.key, step.done, step.action])).toEqual([
			["instructions", false, "Add instructions"],
			["documents", false, "Upload files"],
			["connectors", false, "Add connector"],
			["people", false, "Share workspace"],
			["dashboards", false, "Add dashboard"],
		]);
		expect(setupSteps(workspace(), false).map((step) => step.key)).toEqual(["instructions", "documents", "connectors", "people"]);
		const dashboard = { id: "d1", slug: "sales", title: "Sales", sharedConnectorId: "c1", path: "/app" } as WorkspaceDetail["dashboards"][number];
		expect(setupSteps(workspace({ dashboards: [dashboard] }), true).at(-1)).toMatchObject({ key: "dashboards", done: true });
		expect(setupSteps(workspace({ access: "ask", canShare: false }), true)).toEqual([]);
	});

	it("an editor shares, so has the People step too; a person who can only ask has no steps", () => {
		expect(setupSteps(workspace({ access: "edit", canShare: true })).map((step) => step.key)).toEqual(["instructions", "documents", "connectors", "people"]);
		expect(setupSteps(workspace({ access: "ask", canShare: false }))).toEqual([]);
	});

	it("uses the configured white-label app name in setup card descriptions", () => {
		setAppName("BWH AI");
		const descriptions = setupSteps(workspace()).map((step) => [step.key, step.description]);
		expect(descriptions).toEqual([
			["instructions", "Tell BWH AI how to answer here."],
			["documents", "Add files for BWH AI to answer from."],
			["connectors", "Give BWH AI access to your tools."],
			["people", "Invite people to this workspace."],
		]);
	});
});

afterEach(() => {
	setAppName(DEFAULT_APP_NAME);
});

describe("who can use a workspace, in a word and an icon", () => {
	const summary = (orgAccess: "none" | "ask", access: string, memberCount: number, teamCount = 0) => ({ orgAccess, access, memberCount, teamCount });

	it("is open to everyone, shared, or the owner's alone", () => {
		expect(accessIcon(summary("ask", "ask", 0))).toBe("lucide-building-2");
		expect(accessIcon(summary("ask", "owner", 3))).toBe("lucide-building-2");
		expect(accessIcon(summary("none", "owner", 2))).toBe("lucide-users");
		expect(accessIcon(summary("none", "owner", 0))).toBe("lucide-folder");
		expect(sharedWith(summary("ask", "edit", 2))).toBe("Everyone");
		expect(sharedWith(summary("none", "ask", 2))).toBe("Shared with you");
		expect(sharedWith(summary("none", "owner", 1))).toBe("You and 1 person");
		expect(sharedWith(summary("none", "owner", 0))).toBe("Only you");
		expect([isShared(summary("ask", "owner", 0)), isShared(summary("none", "owner", 1)), isShared(summary("none", "owner", 0))]).toEqual([true, true, false]);
	});

	it("counts the teams added as sharing it", () => {
		expect(accessIcon(summary("none", "owner", 0, 1))).toBe("lucide-users");
		expect(sharedWith(summary("none", "owner", 0, 1))).toBe("You and 1 team");
		expect(sharedWith(summary("none", "owner", 2, 3))).toBe("You, 2 people and 3 teams");
		expect(isShared(summary("none", "owner", 0, 2))).toBe(true);
	});
});
