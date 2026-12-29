import { reactive } from "vue";
import type { WorkspaceConnectorView } from "../../shared/connectors";
import { client, unwrap } from "../api";
import { brandName } from "../brand";
import type { Header } from "../connectors/api";
import {
	runSharedOAuthSignIn,
	type NewSharedConnectorInput,
	type SharedConnectorAdapter,
	type SharedConnectorCopy,
	type SharedConnectorUpdate,
	type SharedMemberSettingsChange,
} from "../connectors/shared";
import { dialog } from "../dialogs";
import { toast } from "../toasts";

/**
 * Workspace-level MCP connectors API & adapter over `web/connectors/shared.ts`.
 * Keeps each loaded workspace's connectors in a reactive map so workspace chats (ToolContext.vue)
 * label workspace connector tools and save "Always allow" rules without an extra round-trip.
 */
export type WorkspaceConnector = WorkspaceConnectorView;
export type NewWorkspaceConnector = NewSharedConnectorInput;
export type WorkspaceConnectorPatch = SharedConnectorUpdate;
export type MemberConnectionPatch = SharedMemberSettingsChange;

export const WORKSPACE_CONNECTOR_COPY: SharedConnectorCopy = {
	scopeNoun: "workspace",
	inScope: "in this workspace",
	addTitle: "Add workspace connector",
	removeAction: "Remove from workspace",
	emptyDescription: "Members authenticate their own account to use its tools here.",
	readyDescription: "Everyone in this workspace can use it right away.",
	addedDescription: (name) => `Everyone in this workspace now sees ${name} and can authenticate their own account.`,
};

/** Loaded workspace connectors keyed by workspace id, for workspace chats and tool labels. */
export const workspaceConnectors = reactive(new Map<string, WorkspaceConnector[]>());

export function rememberWorkspaceConnectors(workspaceId: string, list: WorkspaceConnector[]) {
	workspaceConnectors.set(workspaceId, list);
}

const api = () => client.api.workspaces[":id"];
const wsParam = (workspaceId: string) => ({ param: { id: encodeURIComponent(workspaceId) } });
const oneParam = (workspaceId: string, connectorId: string) => ({
	param: { id: encodeURIComponent(workspaceId), connectorId: encodeURIComponent(connectorId) },
});

function upsertCached(workspaceId: string, connector: WorkspaceConnector) {
	const list = workspaceConnectors.get(workspaceId) ?? [];
	const at = list.findIndex((each) => each.id === connector.id);
	const next = at === -1 ? [...list, connector] : list.map((each, i) => (i === at ? connector : each));
	workspaceConnectors.set(workspaceId, next);
	return next;
}

export async function loadWorkspaceConnectors(workspaceId: string): Promise<WorkspaceConnector[]> {
	const { connectors } = await unwrap(api().connectors.$get(wsParam(workspaceId)), "The connectors could not load.");
	workspaceConnectors.set(workspaceId, connectors);
	return connectors;
}

export async function addWorkspaceConnector(workspaceId: string, input: NewWorkspaceConnector): Promise<WorkspaceConnector> {
	const { connector } = await unwrap(api().connectors.$post({ ...wsParam(workspaceId), json: input }), "The connector could not be added.");
	upsertCached(workspaceId, connector);
	return connector;
}

export async function updateWorkspaceConnector(workspaceId: string, connectorId: string, change: WorkspaceConnectorPatch): Promise<WorkspaceConnector> {
	const { connector } = await unwrap(api().connectors[":connectorId"].$patch({ ...oneParam(workspaceId, connectorId), json: change }), "The connector could not be saved.");
	upsertCached(workspaceId, connector);
	return connector;
}

export async function removeWorkspaceConnector(workspaceId: string, connectorId: string): Promise<void> {
	await unwrap(api().connectors[":connectorId"].$delete(oneParam(workspaceId, connectorId)), "The connector could not be removed.");
	const current = workspaceConnectors.get(workspaceId);
	if (current)
		workspaceConnectors.set(
			workspaceId,
			current.filter((each) => each.id !== connectorId),
		);
}

export async function startWorkspaceOAuth(workspaceId: string, connectorId: string, options?: { forDashboard?: boolean }): Promise<{ authorizeUrl: string }> {
	const result = await unwrap(
		api().connectors[":connectorId"].authenticate.$post({ ...oneParam(workspaceId, connectorId), json: options?.forDashboard ? { forDashboard: true } : {} }),
		"Authentication could not start.",
	);
	if (!("authorizeUrl" in result)) throw new Error("This connector does not use OAuth.");
	return result;
}

export async function authenticateWorkspaceHeaders(workspaceId: string, connectorId: string, headers: Header[]): Promise<WorkspaceConnector> {
	const result = await unwrap(api().connectors[":connectorId"].authenticate.$post({ ...oneParam(workspaceId, connectorId), json: { headers } }), "Authentication failed.");
	if (!("connector" in result)) throw new Error("Unexpected authentication response.");
	upsertCached(workspaceId, result.connector);
	return result.connector;
}

export async function refreshWorkspaceConnector(workspaceId: string, connectorId: string): Promise<WorkspaceConnector> {
	const { connector } = await unwrap(api().connectors[":connectorId"].refresh.$post(oneParam(workspaceId, connectorId)), "Could not list the tools.");
	upsertCached(workspaceId, connector);
	return connector;
}

export async function changeWorkspaceConnectorSettings(workspaceId: string, connectorId: string, change: MemberConnectionPatch): Promise<WorkspaceConnector> {
	const { connector } = await unwrap(api().connectors[":connectorId"].connection.$patch({ ...oneParam(workspaceId, connectorId), json: change }), "Not saved.");
	upsertCached(workspaceId, connector);
	return connector;
}

export async function disconnectWorkspaceConnector(workspaceId: string, connectorId: string): Promise<WorkspaceConnector> {
	const { connector } = await unwrap(api().connectors[":connectorId"].connection.$delete(oneParam(workspaceId, connectorId)), "Could not disconnect.");
	upsertCached(workspaceId, connector);
	return connector;
}

/** Looks up a connector tool by its model name across the active workspace's authenticated connectors. */
export function findWorkspaceTool(modelName: string, workspaceId: string | null | undefined) {
	if (!workspaceId) return undefined;
	for (const connector of workspaceConnectors.get(workspaceId) ?? []) {
		const tool = connector.tools.find((each) => each.modelName === modelName);
		if (tool) return { connector, tool };
	}
	return undefined;
}

export function authenticateWorkspaceOAuth(
	workspaceId: string,
	connector: Pick<WorkspaceConnector, "id" | "name" | "connectionId">,
	callbacks: { onUpdated: (connectors: WorkspaceConnector[]) => void; forDashboard?: boolean; signal?: AbortSignal },
): Promise<boolean> {
	return runSharedOAuthSignIn({
		key: `workspace:${workspaceId}:${connector.id}`,
		connector,
		start: async () => (await startWorkspaceOAuth(workspaceId, connector.id, { forDashboard: callbacks.forDashboard })).authorizeUrl,
		reload: () => loadWorkspaceConnectors(workspaceId),
		onUpdated: callbacks.onUpdated,
		signal: callbacks.signal,
	});
}

export function confirmRemoveWorkspaceConnector(workspaceId: string, connector: WorkspaceConnector): Promise<boolean> {
	return new Promise((resolve) => {
		dialog.danger({
			title: `Remove ${connector.name} from this workspace?`,
			message: `Everyone in this workspace will be disconnected from ${connector.name}. Chats keep what it already returned.`,
			confirmLabel: "Remove",
			onConfirm: async () => {
				try {
					await removeWorkspaceConnector(workspaceId, connector.id);
					toast.success(`Removed ${connector.name}`);
					resolve(true);
				} catch (error) {
					resolve(false);
					throw error;
				}
			},
			onCancel: () => resolve(false),
		});
	});
}

export function confirmDisconnectWorkspaceConnector(workspaceId: string, connector: WorkspaceConnector): Promise<WorkspaceConnector | null> {
	return new Promise((resolve) => {
		dialog.confirm({
			title: `Disconnect your ${connector.name} account?`,
			message: `${brandName.value} forgets your sign-in for ${connector.name} in this workspace. The connector stays here and you can authenticate again any time.`,
			confirmLabel: "Disconnect",
			onConfirm: async () => {
				try {
					const updated = await disconnectWorkspaceConnector(workspaceId, connector.id);
					toast.success(`Disconnected ${connector.name}`);
					resolve(updated);
				} catch (error) {
					resolve(null);
					throw error;
				}
			},
			onCancel: () => resolve(null),
		});
	});
}

/** Binds the workspace connector API to the shared connector UI adapter contract. */
export function workspaceConnectorAdapter(workspaceId: string): SharedConnectorAdapter {
	return {
		copy: WORKSPACE_CONNECTOR_COPY,
		add: (input) => addWorkspaceConnector(workspaceId, input),
		update: (connectorId, change) => updateWorkspaceConnector(workspaceId, connectorId, change),
		authenticateOAuth: (connector, callbacks) => authenticateWorkspaceOAuth(workspaceId, connector, callbacks),
		authenticateHeaders: (connectorId, headers) => authenticateWorkspaceHeaders(workspaceId, connectorId, headers),
		refresh: (connectorId) => refreshWorkspaceConnector(workspaceId, connectorId),
		changeSettings: (connectorId, change) => changeWorkspaceConnectorSettings(workspaceId, connectorId, change),
		confirmDisconnect: (connector) => confirmDisconnectWorkspaceConnector(workspaceId, connector),
		confirmRemove: (connector) => confirmRemoveWorkspaceConnector(workspaceId, connector),
	};
}
