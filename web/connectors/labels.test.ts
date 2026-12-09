import { beforeEach, describe, expect, it, vi } from "vitest";
import { CONNECTOR_CALL, CONNECTOR_SEARCH } from "../../shared/connectors";
import type { Connector, ConnectorTool } from "./api";

const toastSuccess = vi.fn<(...args: unknown[]) => void>();
const findToolMock = vi.fn<(...args: unknown[]) => unknown>();
const changeConnectorMock = vi.fn<(...args: unknown[]) => unknown>();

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
		changeConnector: (...args: unknown[]) => changeConnectorMock(...args),
	};
});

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
		...overrides,
	};
}

beforeEach(() => {
	toastSuccess.mockReset();
	findToolMock.mockReset();
	changeConnectorMock.mockReset();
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
		expect(toastSuccess).toHaveBeenCalledWith(
			"Ponder now uses Create issue in Linear without asking. You can change this in Settings, Connectors.",
		);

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
});
