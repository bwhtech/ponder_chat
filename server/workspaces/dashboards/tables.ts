import type * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";

/**
 * The tables of Workspace Dashboards (Dashboards.ts). Safe to run again.
 *
 * - workspace_dashboards: one row for each Dashboard. Its slug is unique in its Workspace.
 *   It uses one Workspace Connector (`shared_connector_id`): a Connector with Dashboards
 *   can't be removed (`on delete restrict`, and WorkspaceConnectors.remove says so first).
 * - dashboard_embed_launches: launch tokens, good once for 60 seconds. Only the SHA-256 of
 *   the token is kept; the token itself is only in the frame's first address. Each keeps
 *   the id of the Ponder session that launched it (`ponder_session_id`): the frame ends
 *   with that session. A row from before the column has '' there, and opens nothing.
 *
 * Workspaces.migrate makes them, after `workspaces`. On a new database `shared_connectors`
 * comes later (ConnectorStore.migrate), so the keys to it are added by whichever of the two
 * runs second (attachConnectorKeys), under the lock they both take for that table.
 */
export const migrateDashboards = Effect.fnUntraced(function* (sql: PgClient.PgClient) {
	yield* sql`
		create table if not exists workspace_dashboards (
			id text primary key,
			workspace_id text not null references workspaces (id) on delete cascade,
			slug text not null,
			title text not null,
			description text not null default '',
			shared_connector_id text not null,
			path text not null,
			created_by text not null,
			created_at timestamptz not null default now(),
			updated_at timestamptz not null default now(),
			unique (workspace_id, slug)
		)`;
	yield* sql`alter table workspace_dashboards add column if not exists icon text`;
	// The Workspace's list, oldest first, and the check that a Connector has no Dashboards.
	yield* sql`create index if not exists workspace_dashboards_workspace on workspace_dashboards (workspace_id, created_at)`;
	yield* sql`create index if not exists workspace_dashboards_connector on workspace_dashboards (shared_connector_id)`;
	yield* sql`
		create table if not exists dashboard_embed_launches (
			token_hash text primary key,
			user_id text not null references users (id) on delete cascade,
			workspace_id text not null references workspaces (id) on delete cascade,
			dashboard_id text not null references workspace_dashboards (id) on delete cascade,
			shared_connector_id text not null,
			frappe_origin text not null,
			path text not null,
			parent_origin text not null,
			expires_at timestamptz not null
		)`;
	yield* sql`alter table dashboard_embed_launches add column if not exists ponder_session_id text not null default ''`;
	yield* sql`alter table dashboard_embed_launches add column if not exists frappe_user text`;
	yield* sql`alter table dashboard_embed_launches add column if not exists "system_user" boolean`;
	yield* sql`create index if not exists dashboard_embed_launches_expires on dashboard_embed_launches (expires_at)`;
	yield* attachConnectorKeys(sql);
});

/**
 * The keys of both tables to `shared_connectors`, once both it and they exist. A Dashboard
 * holds its Connector (restrict); a launch goes with it (cascade). ConnectorStore.migrate
 * runs this too, for a new database where it makes `shared_connectors` last.
 */
export const attachConnectorKeys = (sql: PgClient.PgClient) =>
	sql.withTransaction(
		Effect.gen(function* () {
			yield* sql`select pg_advisory_xact_lock(hashtext('ponder.mcp.shared_connectors'))`;
			yield* sql.unsafe(`
				do $$
				declare
					connectors regclass := to_regclass(format('%I.shared_connectors', current_schema()));
					dashboards regclass := to_regclass(format('%I.workspace_dashboards', current_schema()));
					launches regclass := to_regclass(format('%I.dashboard_embed_launches', current_schema()));
				begin
					if connectors is null or dashboards is null then return; end if;
					if not exists (select 1 from pg_constraint where conname = 'workspace_dashboards_shared_connector_id_fkey' and conrelid = dashboards) then
						alter table workspace_dashboards add constraint workspace_dashboards_shared_connector_id_fkey
							foreign key (shared_connector_id) references shared_connectors (id) on delete restrict;
					end if;
					if launches is not null
						and not exists (select 1 from pg_constraint where conname = 'dashboard_embed_launches_shared_connector_id_fkey' and conrelid = launches) then
						alter table dashboard_embed_launches add constraint dashboard_embed_launches_shared_connector_id_fkey
							foreign key (shared_connector_id) references shared_connectors (id) on delete cascade;
					end if;
				end $$`);
		}),
	);
