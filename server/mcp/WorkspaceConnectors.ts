import * as PgClient from "@effect/sql-pg/PgClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type { SqlError } from "effect/sql/SqlError";
import type { WorkspaceConnectorView } from "../../shared/connectors.ts";
import * as AdminEvents from "../admin/AdminEvents.ts";
import * as Tracing from "../tracing/Tracing.ts";
import { atLeast } from "../workspaces/access.ts";
import * as Workspaces from "../workspaces/Workspaces.ts";
import type { CatalogData } from "./catalog.ts";
import * as ConnectorStore from "./ConnectorStore.ts";
import * as Connectors from "./Connectors.ts";
import { catalogFrom } from "./Connectors.ts";
import { ConnectorProblem } from "./errors.ts";
import * as McpClients from "./McpClients.ts";
import * as SharedConnectors from "./SharedConnectors.ts";
import type { CompletedSignIn, MemberConnectionChange, NewSharedConnectorInput, SharedConnectorError, SharedConnectorUpdate } from "./SharedConnectors.ts";
import * as SharedConnectorStore from "./SharedConnectorStore.ts";
import { sharedConnectorView, workspaceScope, type SharedConnector } from "./SharedConnectorStore.ts";

/**
 * Workspace-scoped orchestration over SharedConnectors:
 * - enforces workspace membership ("ask") and editor rights ("edit") with admission locks,
 * - logs workspace connector edits to AdminEvents only while the workspace is open,
 * - scopes workspace connector tools strictly to chats inside that workspace.
 */
export type NewWorkspaceConnectorInput = NewSharedConnectorInput;
export type WorkspaceConnectorUpdate = SharedConnectorUpdate;
export type { MemberConnectionChange, CompletedSignIn };
export type WorkspaceConnectorError = SharedConnectorError | Workspaces.WorkspaceNotFound | Workspaces.WorkspaceRefused;

export class WorkspaceConnectors extends Context.Service<
	WorkspaceConnectors,
	{
		readonly list: (userId: string, workspaceId: string) => Effect.Effect<WorkspaceConnectorView[], Workspaces.WorkspaceNotFound | Workspaces.WorkspaceRefused | SqlError>;
		readonly add: (actor: Workspaces.Actor, workspaceId: string, input: NewWorkspaceConnectorInput) => Effect.Effect<WorkspaceConnectorView, WorkspaceConnectorError>;
		readonly update: (
			actor: Workspaces.Actor,
			workspaceId: string,
			connectorId: string,
			change: WorkspaceConnectorUpdate,
		) => Effect.Effect<WorkspaceConnectorView, WorkspaceConnectorError>;
		readonly remove: (actor: Workspaces.Actor, workspaceId: string, connectorId: string) => Effect.Effect<void, WorkspaceConnectorError>;
		readonly authenticate: (
			userId: string,
			origin: string,
			workspaceId: string,
			connectorId: string,
			input?: { headers?: { name: string; value: string }[]; forDashboard?: boolean },
		) => Effect.Effect<{ authorizeUrl: string } | { connector: WorkspaceConnectorView }, WorkspaceConnectorError>;
		readonly refresh: (userId: string, workspaceId: string, connectorId: string) => Effect.Effect<WorkspaceConnectorView, WorkspaceConnectorError>;
		readonly changeMySettings: (
			userId: string,
			workspaceId: string,
			connectorId: string,
			change: MemberConnectionChange,
		) => Effect.Effect<WorkspaceConnectorView, WorkspaceConnectorError>;
		readonly disconnect: (userId: string, workspaceId: string, connectorId: string) => Effect.Effect<WorkspaceConnectorView, WorkspaceConnectorError>;
		readonly completeSignIn: (userId: string, params: { state: string; code: string; issuer?: string }) => Effect.Effect<CompletedSignIn, SharedConnectorError>;
		readonly catalogFor: (userId: string, workspaceId?: string) => Effect.Effect<CatalogData, SqlError>;
		readonly callTool: (connectionId: string, tool: string, input: unknown, userId: string, approved: boolean, workspaceId?: string) => Effect.Effect<string, SqlError>;
		readonly readSkill: (connectionId: string, uri: string, file: string | undefined, userId: string, workspaceId?: string) => Effect.Effect<string, SqlError>;
	}
>()("ponder/mcp/WorkspaceConnectors") {}

const make = Effect.gen(function* () {
	const sql = yield* PgClient.PgClient;
	const workspaces = yield* Workspaces.Workspaces;
	const store = yield* ConnectorStore.ConnectorStore;
	const sharedStore = yield* SharedConnectorStore.SharedConnectorStore;
	const shared = yield* SharedConnectors.SharedConnectors;
	const connectors = yield* Connectors.Connectors;
	const clients = yield* McpClients.McpClients;
	const events = yield* AdminEvents.AdminEvents;

	const requireInWorkspace = Effect.fnUntraced(function* (workspaceId: string, connectorId: string, options?: { forUpdate?: boolean }) {
		const found = yield* sharedStore.get(workspaceScope(workspaceId), connectorId, options);
		if (Option.isNone(found)) return yield* new ConnectorProblem({ reason: "not-found" });
		return found.value;
	});

	/** Audits workspace connector edits only while the workspace is open to everyone (never private workspace names). */
	const auditIfOpen = Effect.fnUntraced(function* (
		actor: Workspaces.Actor,
		workspaceId: string,
		action: "add-workspace-connector" | "update-workspace-connector" | "remove-workspace-connector",
		before: Record<string, unknown> | null,
		after: Record<string, unknown> | null,
	) {
		const [row] = yield* sql<{ org_access: string }>`select org_access from workspaces where id = ${workspaceId}`;
		if (row?.org_access && row.org_access !== "none") yield* events.record({ actor, action, before, after });
	});

	const list = Effect.fn("WorkspaceConnectors.list")(function* (userId: string, workspaceId: string) {
		yield* workspaces.check(userId, workspaceId, "ask");
		const entries = yield* sharedStore.listForUser(workspaceScope(workspaceId), userId);
		return entries.map(({ connector, connection }) => sharedConnectorView(connector, connection));
	});

	const add = Effect.fn("WorkspaceConnectors.add")(function* (actor: Workspaces.Actor, workspaceId: string, input: NewWorkspaceConnectorInput) {
		yield* workspaces.check(actor.id, workspaceId, "edit");
		const prepared = yield* shared.prepareNew(workspaceScope(workspaceId), actor.id, input);
		const created = yield* sql.withTransaction(
			Effect.gen(function* () {
				yield* workspaces.admit(actor.id, workspaceId, "edit");
				const inserted = yield* sharedStore.insert(prepared);
				if (Option.isNone(inserted)) return yield* new ConnectorProblem({ reason: "workspace-duplicate" });
				return inserted.value;
			}),
		);
		yield* auditIfOpen(actor, workspaceId, "add-workspace-connector", null, auditFields(created));
		return sharedConnectorView(created, null);
	});

	const update = Effect.fn("WorkspaceConnectors.update")(function* (actor: Workspaces.Actor, workspaceId: string, connectorId: string, change: WorkspaceConnectorUpdate) {
		yield* workspaces.check(actor.id, workspaceId, "edit");
		const existing = yield* requireInWorkspace(workspaceId, connectorId);
		const prepared = yield* shared.prepareUpdate(existing, change);
		const result = yield* sql.withTransaction(
			Effect.gen(function* () {
				yield* workspaces.admit(actor.id, workspaceId, "edit");
				const live = yield* requireInWorkspace(workspaceId, connectorId, { forUpdate: true });
				const patch = yield* shared.applyUpdate(live, prepared);
				if (prepared.metadata) yield* sharedStore.saveMetadata(live.id, { ...prepared.metadata, syncMemberTools: true });
				const saved = yield* sharedStore.update(workspaceScope(workspaceId), connectorId, patch);
				if (Option.isNone(saved)) return yield* new ConnectorProblem({ reason: "not-found" });
				return { before: live, updated: saved.value.connector, connectionIds: saved.value.connectionIds, credentialsChanged: patch.credentials !== undefined };
			}),
		);
		if (result.credentialsChanged) {
			for (const id of result.connectionIds) yield* clients.forget(id);
		}
		yield* auditIfOpen(actor, workspaceId, "update-workspace-connector", auditFields(result.before), auditFields(result.updated));
		const mine = yield* store.getSharedConnection(actor.id, result.updated.id);
		return sharedConnectorView(result.updated, Option.getOrNull(mine));
	});

	const remove = Effect.fn("WorkspaceConnectors.remove")(function* (actor: Workspaces.Actor, workspaceId: string, connectorId: string) {
		const removed = yield* sql.withTransaction(
			Effect.gen(function* () {
				yield* workspaces.admit(actor.id, workspaceId, "edit");
				// Locked first: a Dashboard added now waits for the removal, and then finds the Connector gone (Dashboards.ts).
				const live = yield* requireInWorkspace(workspaceId, connectorId, { forUpdate: true });
				const [using] = yield* sql<{ count: number }>`select count(*)::int as count from workspace_dashboards where shared_connector_id = ${live.id}`;
				if (using && using.count > 0) return yield* new ConnectorProblem({ reason: "in-use-by-dashboards", detail: String(using.count) });
				const done = yield* sharedStore.remove(workspaceScope(workspaceId), connectorId);
				if (Option.isNone(done)) return yield* new ConnectorProblem({ reason: "not-found" });
				return done.value;
			}),
		);
		for (const id of removed.connectionIds) yield* clients.forget(id);
		yield* auditIfOpen(actor, workspaceId, "remove-workspace-connector", auditFields(removed.connector), null);
	});

	const authenticate = Effect.fn("WorkspaceConnectors.authenticate")(function* (
		userId: string,
		origin: string,
		workspaceId: string,
		connectorId: string,
		input: { headers?: { name: string; value: string }[]; forDashboard?: boolean } = {},
	) {
		const workspace = yield* workspaces.get(userId, workspaceId);
		const template = yield* requireInWorkspace(workspace.id, connectorId);
		const hasDashboard = workspace.dashboards.some((dashboard) => dashboard.sharedConnectorId === template.id);
		const forDashboard = hasDashboard || (input.forDashboard === true && atLeast(workspace.access, "edit"));
		return yield* shared.authenticate(
			userId,
			origin,
			{ scope: "workspace", connectorId: template.id, workspaceId: workspace.id, workspaceSlug: workspace.slug },
			template,
			{ headers: input.headers, forDashboard },
			workspaces.check(userId, workspace.id, "ask"),
		);
	});

	const refresh = Effect.fn("WorkspaceConnectors.refresh")(function* (userId: string, workspaceId: string, connectorId: string) {
		yield* workspaces.check(userId, workspaceId, "ask");
		const template = yield* requireInWorkspace(workspaceId, connectorId);
		return yield* shared.refresh(userId, workspaceScope(workspaceId), template);
	});

	const changeMySettings = Effect.fn("WorkspaceConnectors.changeMySettings")(function* (userId: string, workspaceId: string, connectorId: string, change: MemberConnectionChange) {
		yield* workspaces.check(userId, workspaceId, "ask");
		const template = yield* requireInWorkspace(workspaceId, connectorId);
		return yield* shared.changeMemberSettings(userId, template, change, workspaces.check(userId, workspaceId, "ask"));
	});

	const disconnect = Effect.fn("WorkspaceConnectors.disconnect")(function* (userId: string, workspaceId: string, connectorId: string) {
		yield* workspaces.check(userId, workspaceId, "ask");
		const template = yield* requireInWorkspace(workspaceId, connectorId);
		return yield* shared.disconnect(userId, template);
	});

	const completeSignIn = Effect.fn("WorkspaceConnectors.completeSignIn")(function* (userId: string, params: { state: string; code: string; issuer?: string }) {
		return yield* shared.completeSignIn(userId, params, (target) => {
			if (target.scope !== "workspace" || !target.workspaceId) return Effect.succeed(true);
			return Effect.map(workspaces.accessOf(userId, target.workspaceId), (access) => atLeast(access, "ask"));
		});
	});

	const catalogFor = Effect.fn("workspace_connectors.catalog")(function* (userId: string, workspaceId?: string) {
		if (!workspaceId) return yield* connectors.connectorCatalogFor(userId);
		const access = yield* workspaces.accessOf(userId, workspaceId);
		if (!atLeast(access, "ask")) return yield* connectors.connectorCatalogFor(userId);

		const personal = yield* store.connectionsForReply(userId);
		const usedSlugs = new Set(personal.map((c) => c.slug));
		const scope = workspaceScope(workspaceId);
		const { connections: workspaceConnections, unauthenticated } = yield* shared.catalogEntries(userId, scope, usedSlugs);

		const all = [...personal, ...workspaceConnections].sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
		yield* shared.scheduleRefreshes(userId, all, [scope]);

		const catalog = catalogFrom(all, unauthenticated);
		if (catalog.leftOut) yield* Effect.logWarning(`connectors: ${userId} has ${catalog.tools.length + catalog.leftOut} tools on; the catalog keeps ${catalog.tools.length}.`);
		yield* Tracing.annotate({ "ponder.tools": catalog.tools.length, "ponder.connectors": catalog.connectors.length });
		return catalog;
	});

	const checkConnectionAccess = Effect.fnUntraced(function* (connectionId: string, userId: string, workspaceId?: string) {
		const found = yield* store.getConnection(connectionId, userId);
		if (Option.isNone(found)) return "This connector was removed.";
		const sharedId = found.value.sharedConnectorId;
		if (sharedId) {
			const template = yield* sharedStore.getById(sharedId);
			if (Option.isNone(template)) return "This connector was removed from the workspace.";
			if (template.value.scope === "workspace") {
				if (!workspaceId || template.value.workspaceId !== workspaceId) return "This connector belongs to another workspace.";
				const access = yield* workspaces.accessOf(userId, template.value.workspaceId);
				if (!atLeast(access, "ask")) return "You no longer have access to this connector's workspace.";
			}
		}
		return null;
	});

	const callTool = Effect.fn("WorkspaceConnectors.callTool")(function* (
		connectionId: string,
		tool: string,
		input: unknown,
		userId: string,
		approved: boolean,
		workspaceId?: string,
	) {
		const refused = yield* checkConnectionAccess(connectionId, userId, workspaceId);
		if (refused) return refused;
		return yield* connectors.callConnectorTool(connectionId, tool, input, userId, approved);
	});

	const readSkill = Effect.fn("WorkspaceConnectors.readSkill")(function* (connectionId: string, uri: string, file: string | undefined, userId: string, workspaceId?: string) {
		const refused = yield* checkConnectionAccess(connectionId, userId, workspaceId);
		if (refused) return refused;
		return yield* connectors.readConnectorSkill(connectionId, uri, file, userId);
	});

	return WorkspaceConnectors.of({
		list,
		add,
		update,
		remove,
		authenticate,
		refresh,
		changeMySettings,
		disconnect,
		completeSignIn,
		catalogFor,
		callTool,
		readSkill,
	});
});

export const layer = Layer.effect(WorkspaceConnectors, make);

function auditFields(connector: SharedConnector) {
	return {
		workspace: connector.workspaceId,
		connector: connector.id,
		connectorName: connector.name,
		host: new URL(connector.url).host,
		auth: connector.auth,
	};
}
