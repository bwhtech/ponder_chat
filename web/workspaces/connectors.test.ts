import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceConnectorView } from "../../shared/connectors";

type ConfirmArgs = { onConfirm?: () => void | Promise<void>; onCancel?: () => void };
const { apiMocks, toastMocks, dialogMocks, runSharedOAuthMock } = vi.hoisted(() => {
	const fn = () => vi.fn<(...args: unknown[]) => unknown>();
	return {
		apiMocks: {
			list: fn(),
			add: fn(),
			update: fn(),
			remove: fn(),
			authenticate: fn(),
			refresh: fn(),
			changeConnection: fn(),
			disconnect: fn(),
		},
		toastMocks: {
			success: vi.fn<(message: string) => void>(),
			error: vi.fn<(message: string) => void>(),
		},
		dialogMocks: {
			danger: vi.fn<(args: ConfirmArgs) => void>(),
			confirm: vi.fn<(args: ConfirmArgs) => void>(),
		},
		runSharedOAuthMock:
			vi.fn<
				(options: {
					key: string;
					start: () => Promise<string>;
					reload: () => Promise<WorkspaceConnectorView[]>;
					onUpdated?: (items: WorkspaceConnectorView[]) => void;
				}) => Promise<boolean>
			>(),
	};
});

vi.mock("../api", () => ({
	client: {
		api: {
			workspaces: {
				":id": {
					connectors: {
						$get: (...args: unknown[]) => apiMocks.list(...args),
						$post: (...args: unknown[]) => apiMocks.add(...args),
						":connectorId": {
							$patch: (...args: unknown[]) => apiMocks.update(...args),
							$delete: (...args: unknown[]) => apiMocks.remove(...args),
							authenticate: { $post: (...args: unknown[]) => apiMocks.authenticate(...args) },
							refresh: { $post: (...args: unknown[]) => apiMocks.refresh(...args) },
							connection: {
								$patch: (...args: unknown[]) => apiMocks.changeConnection(...args),
								$delete: (...args: unknown[]) => apiMocks.disconnect(...args),
							},
						},
					},
				},
			},
		},
	},
	unwrap: <T>(promise: Promise<T>) => promise,
}));
vi.mock("../toasts", () => ({ toast: toastMocks }));
vi.mock("../dialogs", () => ({ dialog: dialogMocks }));
vi.mock("../connectors/shared", async (importOriginal) => ({
	...(await importOriginal<typeof import("../connectors/shared")>()),
	runSharedOAuthSignIn: (options: Parameters<typeof runSharedOAuthMock>[0]) => runSharedOAuthMock(options),
}));

import {
	addWorkspaceConnector,
	authenticateWorkspaceHeaders,
	authenticateWorkspaceOAuth,
	changeWorkspaceConnectorSettings,
	confirmDisconnectWorkspaceConnector,
	confirmRemoveWorkspaceConnector,
	disconnectWorkspaceConnector,
	findWorkspaceTool,
	loadWorkspaceConnectors,
	refreshWorkspaceConnector,
	rememberWorkspaceConnectors,
	removeWorkspaceConnector,
	startWorkspaceOAuth,
	updateWorkspaceConnector,
	WORKSPACE_CONNECTOR_COPY,
	workspaceConnectorAdapter,
	workspaceConnectors,
} from "./connectors";

function makeConnector(id: string, overrides: Partial<WorkspaceConnectorView> = {}): WorkspaceConnectorView {
	return {
		id,
		scope: "workspace",
		workspaceId: "w-1",
		name: `Connector ${id}`,
		url: `https://mcp.example/${id}`,
		host: "mcp.example",
		transport: "http",
		auth: "oauth",
		headerNames: [],
		oauthClientId: null,
		serverName: "example",
		icon: null,
		createdAt: "2026-12-01T00:00:00Z",
		status: "not_connected",
		connectionId: null,
		enabled: true,
		lastError: null,
		toolsCheckedAt: null,
		lastUsedAt: null,
		tools: [],
		...overrides,
	};
}

beforeEach(() => {
	workspaceConnectors.clear();
	for (const mock of Object.values(apiMocks)) mock.mockReset();
	toastMocks.success.mockReset();
	toastMocks.error.mockReset();
	dialogMocks.danger.mockReset();
	dialogMocks.confirm.mockReset();
	runSharedOAuthMock.mockReset();
});

describe("web/workspaces/connectors", () => {
	it("loads, caches, updates, refreshes, changes settings, disconnects, and removes connectors", async () => {
		const initial = makeConnector("wc-1", { name: "Linear" });
		apiMocks.list.mockResolvedValueOnce({ connectors: [initial] });
		await expect(loadWorkspaceConnectors("w-1")).resolves.toEqual([initial]);
		expect(workspaceConnectors.get("w-1")).toEqual([initial]);

		const added = makeConnector("wc-2", { name: "Shopify", auth: "headers", headerNames: ["X-API-Key"] });
		apiMocks.add.mockResolvedValueOnce({ connector: added });
		await expect(
			addWorkspaceConnector("w-1", { name: "Shopify", url: "https://mcp.example/wc-2", transport: "http", auth: "headers", headerNames: ["X-API-Key"] }),
		).resolves.toEqual(added);
		expect(workspaceConnectors.get("w-1")?.map((c) => c.id)).toEqual(["wc-1", "wc-2"]);

		const renamed = makeConnector("wc-2", { name: "Shopify Orders", auth: "headers", headerNames: ["X-API-Key"] });
		apiMocks.update.mockResolvedValueOnce({ connector: renamed });
		await expect(updateWorkspaceConnector("w-1", "wc-2", { name: "Shopify Orders" })).resolves.toEqual(renamed);
		expect(workspaceConnectors.get("w-1")?.find((c) => c.id === "wc-2")?.name).toBe("Shopify Orders");

		const authed = makeConnector("wc-2", {
			name: "Shopify Orders",
			auth: "headers",
			status: "connected",
			connectionId: "conn-2",
			tools: [{ name: "get_order", title: "Get order", description: null, readOnly: true, rule: "allow", modelName: "shopify__get_order" }],
		});
		apiMocks.authenticate.mockResolvedValueOnce({ connector: authed });
		await expect(authenticateWorkspaceHeaders("w-1", "wc-2", [{ name: "X-API-Key", value: "secret" }])).resolves.toEqual(authed);

		// Unexpected auth responses throw clearly.
		apiMocks.authenticate.mockResolvedValueOnce({ authorizeUrl: "https://auth.example" });
		await expect(authenticateWorkspaceHeaders("w-1", "wc-2", [])).rejects.toThrow("Unexpected authentication response.");

		apiMocks.authenticate.mockResolvedValueOnce({ authorizeUrl: "https://auth.example/oauth" });
		await expect(startWorkspaceOAuth("w-1", "wc-1")).resolves.toEqual({ authorizeUrl: "https://auth.example/oauth" });

		apiMocks.authenticate.mockResolvedValueOnce({ connector: authed });
		await expect(startWorkspaceOAuth("w-1", "wc-2")).rejects.toThrow("This connector does not use OAuth.");

		const refreshed = { ...authed, toolsCheckedAt: "2026-12-19T12:00:00Z" };
		apiMocks.refresh.mockResolvedValueOnce({ connector: refreshed });
		await expect(refreshWorkspaceConnector("w-1", "wc-2")).resolves.toEqual(refreshed);

		const disabled = { ...refreshed, enabled: false };
		apiMocks.changeConnection.mockResolvedValueOnce({ connector: disabled });
		await expect(changeWorkspaceConnectorSettings("w-1", "wc-2", { enabled: false })).resolves.toEqual(disabled);

		// Tool lookup finds tools only in the matching workspace.
		expect(findWorkspaceTool("shopify__get_order", undefined)).toBeUndefined();
		expect(findWorkspaceTool("shopify__get_order", "w-other")).toBeUndefined();
		expect(findWorkspaceTool("shopify__get_order", "w-1")?.tool.name).toBe("get_order");
		expect(findWorkspaceTool("missing__tool", "w-1")).toBeUndefined();

		const disconnected = { ...disabled, status: "not_connected" as const, connectionId: null, tools: [] };
		apiMocks.disconnect.mockResolvedValueOnce({ connector: disconnected });
		await expect(disconnectWorkspaceConnector("w-1", "wc-2")).resolves.toEqual(disconnected);

		apiMocks.remove.mockResolvedValueOnce({ ok: true });
		await removeWorkspaceConnector("w-1", "wc-2");
		expect(workspaceConnectors.get("w-1")?.map((c) => c.id)).toEqual(["wc-1"]);

		// Removing from an uncached workspace succeeds without touching cache.
		apiMocks.remove.mockResolvedValueOnce({ ok: true });
		await removeWorkspaceConnector("w-uncached", "wc-x");
		expect(workspaceConnectors.has("w-uncached")).toBe(false);

		rememberWorkspaceConnectors("w-2", [initial]);
		expect(workspaceConnectors.get("w-2")).toEqual([initial]);
		expect(WORKSPACE_CONNECTOR_COPY.addedDescription("Linear")).toContain("Linear");
	});

	it.each([undefined, true])("sends forDashboard only when OAuth starts from dashboard setup (%s)", async (forDashboard) => {
		const item = makeConnector("wc-1");
		apiMocks.authenticate.mockResolvedValueOnce({ authorizeUrl: "https://auth.example/authorize" });
		runSharedOAuthMock.mockImplementationOnce(async ({ start }) => (await start()) === "https://auth.example/authorize");
		await expect(authenticateWorkspaceOAuth("w-1", item, { forDashboard, onUpdated: vi.fn() })).resolves.toBe(true);
		expect(apiMocks.authenticate).toHaveBeenCalledWith(expect.objectContaining({ json: forDashboard ? { forDashboard: true } : {} }));
	});

	it("delegates OAuth sign-in and settles confirm dialogs on confirm, cancel, and error", async () => {
		const item = makeConnector("wc-1", { name: "Linear" });
		runSharedOAuthMock.mockImplementationOnce(async (opts) => {
			apiMocks.authenticate.mockResolvedValueOnce({ authorizeUrl: "https://auth.example/linear" });
			expect(await opts.start()).toBe("https://auth.example/linear");
			apiMocks.list.mockResolvedValueOnce({ connectors: [item] });
			expect(await opts.reload()).toEqual([item]);
			opts.onUpdated?.([item]);
			return true;
		});
		const onUpdated = vi.fn<(items: WorkspaceConnectorView[]) => void>();
		await expect(authenticateWorkspaceOAuth("w-1", item, { onUpdated })).resolves.toBe(true);
		expect(onUpdated).toHaveBeenCalledWith([item]);

		// confirmRemove: confirm, cancel, and API failure all settle the promise.
		dialogMocks.danger.mockImplementationOnce((args) => {
			void args.onConfirm?.();
		});
		apiMocks.remove.mockResolvedValueOnce({ ok: true });
		await expect(confirmRemoveWorkspaceConnector("w-1", item)).resolves.toBe(true);
		expect(toastMocks.success).toHaveBeenCalledWith("Removed Linear");

		dialogMocks.danger.mockImplementationOnce((args) => {
			args.onCancel?.();
		});
		await expect(confirmRemoveWorkspaceConnector("w-1", item)).resolves.toBe(false);

		dialogMocks.danger.mockImplementationOnce((args) => {
			void Promise.resolve(args.onConfirm?.()).catch(() => undefined);
		});
		apiMocks.remove.mockRejectedValueOnce(new Error("Delete failed"));
		await expect(confirmRemoveWorkspaceConnector("w-1", item)).resolves.toBe(false);

		// confirmDisconnect: confirm, cancel, and API failure all settle the promise.
		const disconnected = { ...item, status: "not_connected" as const, connectionId: null };
		dialogMocks.confirm.mockImplementationOnce((args) => {
			void args.onConfirm?.();
		});
		apiMocks.disconnect.mockResolvedValueOnce({ connector: disconnected });
		await expect(confirmDisconnectWorkspaceConnector("w-1", item)).resolves.toEqual(disconnected);
		expect(toastMocks.success).toHaveBeenCalledWith("Disconnected Linear");

		dialogMocks.confirm.mockImplementationOnce((args) => {
			args.onCancel?.();
		});
		await expect(confirmDisconnectWorkspaceConnector("w-1", item)).resolves.toBeNull();

		dialogMocks.confirm.mockImplementationOnce((args) => {
			void Promise.resolve(args.onConfirm?.()).catch(() => undefined);
		});
		apiMocks.disconnect.mockRejectedValueOnce(new Error("Disconnect failed"));
		await expect(confirmDisconnectWorkspaceConnector("w-1", item)).resolves.toBeNull();

		// workspaceConnectorAdapter binds every action to the given workspace id.
		const adapter = workspaceConnectorAdapter("w-1");
		expect(adapter.copy).toBe(WORKSPACE_CONNECTOR_COPY);
		apiMocks.add.mockResolvedValueOnce({ connector: item });
		await adapter.add({ name: "Linear", url: item.url, transport: "http", auth: "oauth" });
		apiMocks.update.mockResolvedValueOnce({ connector: item });
		await adapter.update("wc-1", { name: "Linear" });
		apiMocks.authenticate.mockResolvedValueOnce({ connector: item });
		await adapter.authenticateHeaders("wc-1", [{ name: "X-API-Key", value: "k" }]);
		apiMocks.refresh.mockResolvedValueOnce({ connector: item });
		await adapter.refresh("wc-1");
		apiMocks.changeConnection.mockResolvedValueOnce({ connector: item });
		await adapter.changeSettings("wc-1", { enabled: false });
		runSharedOAuthMock.mockResolvedValueOnce(true);
		await adapter.authenticateOAuth(item, { onUpdated });
		dialogMocks.confirm.mockImplementationOnce((args) => args.onCancel?.());
		await adapter.confirmDisconnect(item);
		dialogMocks.danger.mockImplementationOnce((args) => args.onCancel?.());
		await adapter.confirmRemove(item);
	});
});
