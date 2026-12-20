import type * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";
import type { DashboardStatus, WorkspaceDashboardSidebarItem, WorkspaceDashboardView } from "../../../shared/dashboards.ts";
import { decodeRows } from "../../runtime/Database.ts";
import { frappeOriginOf } from "./paths.ts";

/**
 * The SQL that reads Dashboards as people see them: for the sidebar (Workspaces.list) and
 * with each person's own status (Workspaces.get, Dashboards.ts). A row that does not decode
 * is a bug: a defect. Every list is oldest first.
 */
const SidebarRow = Schema.Struct({
	id: Schema.String,
	workspace_id: Schema.String,
	slug: Schema.String,
	title: Schema.String,
	icon: Schema.NullOr(Schema.String),
	shared_connector_id: Schema.String,
	path: Schema.String,
});

export const DashboardRow = Schema.Struct({
	id: Schema.String,
	workspace_id: Schema.String,
	slug: Schema.String,
	title: Schema.String,
	icon: Schema.NullOr(Schema.String),
	description: Schema.String,
	shared_connector_id: Schema.String,
	path: Schema.String,
	created_at: Schema.Date,
	updated_at: Schema.Date,
});
export type DashboardRow = typeof DashboardRow.Type;

const ViewRow = Schema.Struct({
	...DashboardRow.fields,
	connector_name: Schema.String,
	connector_url: Schema.String,
	connector_auth: Schema.String,
	connection_slug: Schema.NullOr(Schema.String),
	connection_status: Schema.NullOr(Schema.String),
	connection_enabled: Schema.NullOr(Schema.Boolean),
	connection_last_error: Schema.NullOr(Schema.String),
});
type ViewRow = typeof ViewRow.Type;

export type DashboardStore = {
	/** The Dashboards of these Workspaces, by Workspace. */
	sidebar: (workspaceIds: ReadonlyArray<string>) => Effect.Effect<Map<string, WorkspaceDashboardSidebarItem[]>, SqlError>;
	/** A Workspace's Dashboards, with this person's own status. */
	views: (workspaceId: string, userId: string) => Effect.Effect<WorkspaceDashboardView[], SqlError>;
	/** The Dashboard with this id or slug in the Workspace: an id wins over a slug that spells it. */
	find: (workspaceId: string, idOrSlug: string) => Effect.Effect<DashboardRow | undefined, SqlError>;
};

export function dashboardStore(sql: PgClient.PgClient): DashboardStore {
	const sidebar = Effect.fnUntraced(function* (workspaceIds: ReadonlyArray<string>) {
		const byWorkspace = new Map<string, WorkspaceDashboardSidebarItem[]>();
		if (workspaceIds.length === 0) return byWorkspace;
		const rows = yield* sql`
			select id, workspace_id, slug, title, icon, shared_connector_id, path from workspace_dashboards
			where workspace_id = any(${workspaceIds}) order by created_at, id`.pipe(decodeRows(SidebarRow));
		for (const row of rows) {
			const list = byWorkspace.get(row.workspace_id) ?? [];
			list.push({ id: row.id, slug: row.slug, title: row.title, icon: row.icon, sharedConnectorId: row.shared_connector_id, path: row.path });
			byWorkspace.set(row.workspace_id, list);
		}
		return byWorkspace;
	});

	const views = Effect.fnUntraced(function* (workspaceId: string, userId: string) {
		const rows = yield* sql`
			select d.id, d.workspace_id, d.slug, d.title, d.icon, d.description, d.shared_connector_id, d.path, d.created_at, d.updated_at,
				sc.name as connector_name, sc.url as connector_url, sc.auth as connector_auth,
				c.slug as connection_slug, c.status as connection_status, c.enabled as connection_enabled, c.last_error as connection_last_error
			from workspace_dashboards d
				join shared_connectors sc on sc.id = d.shared_connector_id
				left join mcp_connections c on c.shared_connector_id = d.shared_connector_id and c.user_id = ${userId}
			where d.workspace_id = ${workspaceId}
			order by d.created_at, d.id`.pipe(decodeRows(ViewRow));
		return rows.map(viewOf);
	});

	const find = Effect.fnUntraced(function* (workspaceId: string, idOrSlug: string) {
		const [row] = yield* sql`
			select id, workspace_id, slug, title, icon, description, shared_connector_id, path, created_at, updated_at from workspace_dashboards
			where workspace_id = ${workspaceId} and (id = ${idOrSlug} or slug = ${idOrSlug})
			order by (id = ${idOrSlug}) desc limit 1`.pipe(decodeRows(DashboardRow));
		return row;
	});

	return { sidebar, views, find };
}

/** The person's status, from their own connection to the Connector. */
export function statusOf(row: Pick<ViewRow, "connector_auth" | "connection_status" | "connection_enabled">): DashboardStatus {
	if (row.connector_auth !== "oauth") return "error";
	if (row.connection_status === null) return "not_connected";
	if (row.connection_enabled === false) return "disabled";
	if (row.connection_status === "needs_sign_in") return "needs_sign_in";
	return row.connection_status === "connected" ? "connected" : "error";
}

function viewOf(row: ViewRow): WorkspaceDashboardView {
	return {
		id: row.id,
		slug: row.slug,
		title: row.title,
		icon: row.icon,
		description: row.description,
		sharedConnectorId: row.shared_connector_id,
		connectorName: row.connector_name,
		connectorSlug: row.connection_slug,
		mcpUrl: row.connector_url,
		frappeOrigin: frappeOriginOf(row.connector_url),
		path: row.path,
		status: statusOf(row),
		lastError: row.connection_status === null ? null : row.connection_last_error,
		createdAt: row.created_at.toISOString(),
		updatedAt: row.updated_at.toISOString(),
	};
}
