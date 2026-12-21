import { beforeEach, describe, expect, it, vi } from "vitest";
import { CONNECTOR_CALL, CONNECTOR_SEARCH, CONNECTOR_SKILL } from "../../shared/connectors";
import type { Connector, ConnectorTool } from "./api";

const toastSuccess = vi.fn<(...args: unknown[]) => void>();
const findToolMock = vi.fn<(...args: unknown[]) => unknown>();
const findSkillMock = vi.fn<(...args: unknown[]) => unknown>();
const changeConnectorMock = vi.fn<(...args: unknown[]) => unknown>();
const findWorkspaceToolMock = vi.fn<(...args: unknown[]) => unknown>();
const changeWorkspaceConnectorSettingsMock = vi.fn<(...args: unknown[]) => unknown>();

vi.mock("frappe-ui-ai-elements", () => ({
	getToolIcon: (name: string) => `icon-${name}`,
}));

vi.mock("../toasts", () => ({
	toast: { success: (...args: unknown[]) => toastSuccess(...args) },
}));

vi.mock("./api", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./api")>();
	return {
		...actual,
		findTool: (...args: unknown[]) => findToolMock(...args),
		findSkill: (...args: unknown[]) => findSkillMock(...args),
		changeConnector: (...args: unknown[]) => changeConnectorMock(...args),
	};
});

vi.mock("../workspaces/connectors", () => ({
	findWorkspaceTool: (...args: unknown[]) => findWorkspaceToolMock(...args),
	changeWorkspaceConnectorSettings: (...args: unknown[]) => changeWorkspaceConnectorSettingsMock(...args),
}));

import { connectorLabel } from "./labels";

function makeTool(overrides: Partial<ConnectorTool> = {}): ConnectorTool {
	return {
		name: "create_issue",
		title: "Create issue",
		description: null,
		readOnly: false,
		rule: "ask",
		modelName: "linear__create_issue",
		...overrides,
	};
}

function makeConnector(overrides: Partial<Connector> = {}): Connector {
	return {
		id: "c1",
		name: "Linear",
		url: "https://mcp.linear.app",
		host: "mcp.linear.app",
		icon: null,
		transport: "http",
		auth: "oauth",
		status: "connected",
		enabled: true,
		headerNames: [],
		oauthClientId: null,
		serverName: null,
		lastError: null,
		toolsCheckedAt: null,
		lastUsedAt: null,
		createdAt: "2026-01-01T00:00:00Z",
		tools: [],
		skills: [],
		...overrides,
	};
}

beforeEach(() => {
	toastSuccess.mockReset();
	findToolMock.mockReset();
	findSkillMock.mockReset();
	changeConnectorMock.mockReset();
	findWorkspaceToolMock.mockReset();
	changeWorkspaceConnectorSettingsMock.mockReset();
});

describe("web/connectors/labels", () => {
	it("labels connector_search calls for running and completed states with and without query", () => {
		expect(
			connectorLabel(CONNECTOR_SEARCH, {
				type: `tool-${CONNECTOR_SEARCH}`,
				toolCallId: "tc1",
				state: "input-streaming",
				input: { query: "  issues " },
			}),
		).toEqual({
			title: "Searching connectors for “issues”",
			action: "read",
			icon: "lucide-search",
		});

		expect(
			connectorLabel(CONNECTOR_SEARCH, {
				type: `tool-${CONNECTOR_SEARCH}`,
				toolCallId: "tc2",
				state: "input-available",
				input: { query: "   " },
			}),
		).toEqual({
			title: "Searching connectors",
			action: "read",
			icon: "lucide-search",
		});

		expect(
			connectorLabel(CONNECTOR_SEARCH, {
				type: `tool-${CONNECTOR_SEARCH}`,
				toolCallId: "tc3",
				state: "output-available",
				input: { query: "billing" },
				output: {},
			}),
		).toEqual({
			title: "Searched connectors for “billing”",
			action: "read",
			icon: "lucide-search",
		});

		expect(
			connectorLabel(CONNECTOR_SEARCH, {
				type: `tool-${CONNECTOR_SEARCH}`,
				toolCallId: "tc4",
				state: "output-available",
				input: {},
				output: {},
			}),
		).toEqual({
			title: "Searched connectors",
			action: "read",
			icon: "lucide-search",
		});
	});

	it("labels connector_call for known tools, streaming unknown tools, and alwaysAllow callback", async () => {
		const connector = makeConnector();
		const writeTool = makeTool({ name: "create_issue", title: "Create issue", readOnly: false });
		findToolMock.mockReturnValue({ connector, tool: writeTool });

		const label = connectorLabel(CONNECTOR_CALL, {
			type: `tool-${CONNECTOR_CALL}`,
			toolCallId: "tc5",
			state: "input-available",
			input: { tool: "linear__create_issue", input: { title: "Bug" } },
		});
		expect(label).toMatchObject({
			title: "Linear · Create issue",
			question: "Allow Ponder to use Linear: Create issue?",
			action: "write",
			input: { title: "Bug" },
		});
		expect(typeof label?.icon).toBe("string");

		changeConnectorMock.mockResolvedValueOnce(connector);
		await label?.alwaysAllow?.();
		expect(changeConnectorMock).toHaveBeenCalledWith("c1", { rules: { create_issue: "allow" } });
		expect(toastSuccess).toHaveBeenCalledWith("Ponder now uses Create issue in Linear without asking. You can change this in Settings, Connectors.");

		// Missing inner input defaults to {}
		const noInner = connectorLabel(CONNECTOR_CALL, {
			type: `tool-${CONNECTOR_CALL}`,
			toolCallId: "tc6",
			state: "input-streaming",
			input: { tool: "linear__create_issue" },
		});
		expect(noInner?.input).toEqual({});

		// Unknown or partial tool name while streaming
		findToolMock.mockReturnValue(undefined);
		expect(
			connectorLabel(CONNECTOR_CALL, {
				type: `tool-${CONNECTOR_CALL}`,
				toolCallId: "tc7",
				state: "input-streaming",
				input: { tool: "lin" },
			}),
		).toEqual({
			title: "Using a connector",
		});
		expect(
			connectorLabel(CONNECTOR_CALL, {
				type: `tool-${CONNECTOR_CALL}`,
				toolCallId: "tc8",
				state: "input-streaming",
				input: {},
			}),
		).toEqual({
			title: "Using a connector",
		});
	});

	it("labels legacy direct tool calls and marks readOnly tools as read", () => {
		const connector = makeConnector({ name: "Stripe" });
		const readTool = makeTool({ name: "list_invoices", title: null, readOnly: true, modelName: "stripe__list_invoices" });
		findToolMock.mockReturnValueOnce({ connector, tool: readTool });

		const label = connectorLabel("stripe__list_invoices", undefined);
		expect(label).toMatchObject({
			title: "Stripe · List invoices",
			question: "Allow Ponder to use Stripe: List invoices?",
			action: "read",
		});

		findToolMock.mockReturnValueOnce(undefined);
		expect(connectorLabel("unknown_tool", undefined)).toBeUndefined();
	});

	it("labels workspace connector tools when workspaceId is provided and saves Always allow to the workspace endpoint", async () => {
		const wsConnector = { id: "wc-1", name: "Engineering Linear" };
		const writeTool = makeTool({ name: "create_issue", title: "Create issue", readOnly: false, modelName: "engineering_linear__create_issue" });
		findWorkspaceToolMock.mockReturnValueOnce({ connector: wsConnector, tool: writeTool });

		const label = connectorLabel(
			CONNECTOR_CALL,
			{
				type: `tool-${CONNECTOR_CALL}`,
				toolCallId: "tc-ws-1",
				state: "input-available",
				input: { tool: "engineering_linear__create_issue", input: { title: "Fix" } },
			},
			"ws-1",
		);
		expect(label).toMatchObject({
			title: "Engineering Linear · Create issue",
			question: "Allow Ponder to use Engineering Linear: Create issue?",
			action: "write",
			input: { title: "Fix" },
		});

		changeWorkspaceConnectorSettingsMock.mockResolvedValueOnce(wsConnector);
		await label?.alwaysAllow?.();
		expect(changeWorkspaceConnectorSettingsMock).toHaveBeenCalledWith("ws-1", "wc-1", { rules: { create_issue: "allow" } });
		expect(toastSuccess).toHaveBeenCalledWith("Ponder now uses Create issue in Engineering Linear without asking. You can change this on the workspace page.");
	});

	it("labels connector_skill calls for skills and supporting files", () => {
		const connector = makeConnector({ name: "Sketch" });
		findSkillMock.mockReturnValue({
			connector,
			skill: { name: "design", description: "UI rules", uri: "skill://design/SKILL.md", files: ["references/lists.md"], modelName: "sketch/design" },
		});
		expect(
			connectorLabel(CONNECTOR_SKILL, {
				type: `tool-${CONNECTOR_SKILL}`,
				toolCallId: "ts1",
				state: "input-available",
				input: { skill: "sketch/design" },
			}),
		).toEqual({
			title: "Loading skill Sketch · design",
			action: "read",
			icon: "lucide-book-open",
		});
		expect(
			connectorLabel(CONNECTOR_SKILL, {
				type: `tool-${CONNECTOR_SKILL}`,
				toolCallId: "ts2",
				state: "output-available",
				input: { skill: "sketch/design", file: "references/lists.md" },
				output: "ok",
			}),
		).toEqual({
			title: "Read Sketch · design/references/lists.md",
			action: "read",
			icon: "lucide-book-open",
		});
	});
});
