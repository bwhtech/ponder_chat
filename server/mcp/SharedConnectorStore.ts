import { randomUUID } from "node:crypto";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";
import * as SqlSchema from "effect/sql/SqlSchema";
import type { SharedConnectorScope, SharedConnectorView } from "../../shared/connectors.ts";
import * as Secrets from "../secrets/Secrets.ts";
import {
	AuthKindSchema,
	CredentialsJson,
	fromRow as connectionFromRow,
	Row as ConnectionRow,
	ServerInfoSchema,
	ToolInfoSchema,
	TransportSchema,
	type AuthKind,
	type Connection,
	type Credentials,
	type ServerInfo,
	type ToolInfo,
	type Transport,
} from "./ConnectorStore.ts";
import { defaultRule, modelToolName, ruleOf, slugFor } from "./tools.ts";

/**
 * Shared MCP server templates in Postgres (`shared_connectors`), paired with each
 * member's personal `mcp_connections` row. Supports both workspace-scoped templates
 * (`workspace_id` set) and org-wide templates (`workspace_id` null).
 *
 * Credentials configured by admins/editors (optional pre-registered OAuth client secret
 * or shared headers) are sealed and bound to the template row; member tokens and personal
 * keys always stay on each member's own `mcp_connections` row.
 */
export type SharedScope = { scope: "workspace"; workspaceId: string } | { scope: "org" };
export const workspaceScope = (workspaceId: string): SharedScope => ({ scope: "workspace", workspaceId });
export const orgScope: SharedScope = { scope: "org" };

export type SharedConnector = {
	id: string;
	scope: SharedConnectorScope;
	workspaceId: string | null;
	name: string;
	url: string;
	transport: Transport;
	auth: AuthKind;
	headerNames: string[];
	oauthClientId: string | null;
	serverInfo: ServerInfo | null;
	tools: ToolInfo[];
	toolsCheckedAt: Date | null;
	icon: string | null;
	createdBy: string;
	createdAt: Date;
	updatedAt: Date;
	/** Sealed JSON Credentials (admin OAuth client and/or shared headers). */
	sealed: string | null;
};

export type NewSharedConnector = {
	scope: SharedScope;
	name: string;
	url: string;
	transport: Transport;
	auth: AuthKind;
	headerNames: string[];
	oauthClientId: string | null;
	credentials: Credentials;
	serverInfo: ServerInfo | null;
	tools: ToolInfo[];
	icon: string | null;
	createdBy: string;
};

export type SharedConnectorPatch = {
	name?: string;
	headerNames?: string[];
	oauthClientId?: string | null;
	credentials?: Credentials;
};

export type SharedConnectorEntry = {
	connector: SharedConnector;
	connection: Connection | null;
};

/** Event emitted when a shared connector template changes or is removed. */
export type SharedConnectorChange =
	{ readonly kind: "connector"; readonly sharedConnectorId: string; readonly workspaceId?: string } | { readonly kind: "workspace"; readonly workspaceId: string };

const SharedConnectorRow = Schema.Struct({
	id: Schema.String,
	workspace_id: Schema.NullOr(Schema.String),
	name: Schema.String,
	url: Schema.String,
	transport: TransportSchema,
	auth: AuthKindSchema,
	credentials: Schema.NullOr(Schema.String),
	header_names: Schema.mutable(Schema.Array(Schema.String)),
	oauth_client_id: Schema.NullOr(Schema.String),
	server_info: Schema.NullOr(ServerInfoSchema),
	tools: Schema.mutable(Schema.Array(ToolInfoSchema)),
	tools_checked_at: Schema.NullOr(Schema.Date),
	icon: Schema.NullOr(Schema.String),
	created_by: Schema.String,
	created_at: Schema.Date,
	updated_at: Schema.Date,
});

const fromRow = (row: typeof SharedConnectorRow.Type): SharedConnector => ({
	id: row.id,
	scope: row.workspace_id === null ? "org" : "workspace",
	workspaceId: row.workspace_id,
	name: row.name,
	url: row.url,
	transport: row.transport,
	auth: row.auth,
	headerNames: row.header_names,
	oauthClientId: row.oauth_client_id,
	serverInfo: row.server_info,
	tools: row.tools,
	toolsCheckedAt: row.tools_checked_at,
	icon: row.icon,
	createdBy: row.created_by,
	createdAt: row.created_at,
	updatedAt: row.updated_at,
	sealed: row.credentials,
});

const IdRow = Schema.Struct({ id: Schema.String });
const credentialsContext = (id: string) => `shared_connectors:${id}:credentials`;

/** Joined template + optional personal connection row returned by listForUser in a single query. */
const JoinedEntryRow = Schema.Struct({
	...SharedConnectorRow.fields,
	conn_id: Schema.NullOr(Schema.String),
	conn_user_id: Schema.NullOr(Schema.String),
	conn_shared_connector_id: Schema.NullOr(Schema.String),
	conn_name: Schema.NullOr(Schema.String),
	conn_slug: Schema.NullOr(Schema.String),
	conn_url: Schema.NullOr(Schema.String),
	conn_transport: Schema.NullOr(TransportSchema),
	conn_auth: Schema.NullOr(AuthKindSchema),
	conn_status: Schema.NullOr(ConnectionRow.fields.status),
	conn_enabled: Schema.NullOr(Schema.Boolean),
	conn_credentials: Schema.NullOr(Schema.String),
	conn_header_names: Schema.NullOr(Schema.mutable(Schema.Array(Schema.String))),
	conn_oauth_client_id: Schema.NullOr(Schema.String),
	conn_expires_at: Schema.NullOr(Schema.Date),
	conn_server_info: Schema.NullOr(ServerInfoSchema),
	conn_tools: Schema.NullOr(Schema.mutable(Schema.Array(ToolInfoSchema))),
	conn_skills: Schema.NullOr(ConnectionRow.fields.skills),
	conn_tools_checked_at: Schema.NullOr(Schema.Date),
	conn_tool_rules: Schema.NullOr(ConnectionRow.fields.tool_rules),
	conn_last_error: Schema.NullOr(Schema.String),
	conn_last_used_at: Schema.NullOr(Schema.Date),
	conn_icon: Schema.NullOr(Schema.String),
	conn_created_at: Schema.NullOr(Schema.Date),
	conn_updated_at: Schema.NullOr(Schema.Date),
});

function connectionFromJoined(row: typeof JoinedEntryRow.Type): Connection | null {
	if (row.conn_id === null) return null;
	return connectionFromRow({
		id: row.conn_id,
		user_id: row.conn_user_id!,
		shared_connector_id: row.conn_shared_connector_id,
		name: row.conn_name!,
		slug: row.conn_slug!,
		url: row.conn_url!,
		transport: row.conn_transport!,
		auth: row.conn_auth!,
		status: row.conn_status!,
		enabled: row.conn_enabled!,
		credentials: row.conn_credentials,
		header_names: row.conn_header_names!,
		oauth_client_id: row.conn_oauth_client_id,
		expires_at: row.conn_expires_at,
		server_info: row.conn_server_info,
		tools: row.conn_tools!,
		skills: row.conn_skills!,
		tools_checked_at: row.conn_tools_checked_at,
		tool_rules: row.conn_tool_rules!,
		last_error: row.conn_last_error,
		last_used_at: row.conn_last_used_at,
		icon: row.conn_icon,
		created_at: row.conn_created_at!,
		updated_at: row.conn_updated_at!,
	});
}

/** One shared connector template combined with this member's personal connection state. */
export function sharedConnectorView(connector: SharedConnector, connection: Connection | null): SharedConnectorView {
	const host = new URL(connector.url).host;
	const serverName = connection?.serverInfo?.title ?? connection?.serverInfo?.name ?? connector.serverInfo?.title ?? connector.serverInfo?.name ?? null;
	const icon = connection?.icon ?? connector.icon;
	const base = {
		id: connector.id,
		scope: connector.scope,
		workspaceId: connector.workspaceId,
		name: connector.name,
		url: connector.url,
		host,
		transport: connector.transport,
		auth: connector.auth,
		headerNames: connector.headerNames,
		oauthClientId: connector.oauthClientId,
		serverName,
		icon,
		createdAt: connector.createdAt.toISOString(),
	};
	if (connection) {
		return {
			...base,
			status: connection.status,
			connectionId: connection.id,
			enabled: connection.enabled,
			lastError: connection.lastError,
			toolsCheckedAt: connection.toolsCheckedAt?.toISOString() ?? null,
			lastUsedAt: connection.lastUsedAt?.toISOString() ?? null,
			tools: connection.tools.map((tool) => ({
				name: tool.name,
				title: tool.title ?? null,
				description: tool.description ?? null,
				readOnly: tool.readOnly,
				rule: ruleOf(connection, tool),
				modelName: modelToolName(connection.slug, tool.name),
			})),
		};
	}
	const previewSlug = slugFor(connector.name, new Set());
	return {
		...base,
		status: connector.auth === "none" ? "connected" : "not_connected",
		connectionId: null,
		enabled: true,
		lastError: null,
		toolsCheckedAt: connector.auth === "none" ? (connector.toolsCheckedAt?.toISOString() ?? null) : null,
		lastUsedAt: null,
		tools:
			connector.auth === "none"
				? connector.tools.map((tool) => ({
						name: tool.name,
						title: tool.title ?? null,
						description: tool.description ?? null,
						readOnly: tool.readOnly,
						rule: defaultRule(tool),
						modelName: modelToolName(previewSlug, tool.name),
					}))
				: [],
	};
}

export class SharedConnectorStore extends Context.Service<
	SharedConnectorStore,
	{
		readonly readCredentials: (connector: Pick<SharedConnector, "id" | "sealed">) => Effect.Effect<Credentials, Secrets.UnreadableSecret>;
		/** Every connector template in `scope`, paired with this member's personal connection if authenticated. */
		readonly listForUser: (scope: SharedScope, userId: string) => Effect.Effect<SharedConnectorEntry[], SqlError>;
		/** One connector template in `scope`, or none if not in this scope. Pass `{ forUpdate: true }` inside a transaction to serialize concurrent edits. */
		readonly get: (scope: SharedScope, id: string, options?: { forUpdate?: boolean }) => Effect.Effect<Option.Option<SharedConnector>, SqlError>;
		/** One connector template by id alone (for verifying connection scope or OAuth callbacks). */
		readonly getById: (id: string) => Effect.Effect<Option.Option<SharedConnector>, SqlError>;
		readonly hasUrl: (scope: SharedScope, url: string) => Effect.Effect<boolean, SqlError>;
		/** Inserts a shared connector template; none when `scope` already has this URL. */
		readonly insert: (input: NewSharedConnector) => Effect.Effect<Option.Option<SharedConnector>, SqlError | Secrets.UnreadableSecret>;
		/** Updates template fields, syncs renamed name / OAuth client id onto member rows, and returns affected connection ids for pool eviction. */
		readonly update: (
			scope: SharedScope,
			id: string,
			patch: SharedConnectorPatch,
		) => Effect.Effect<Option.Option<{ connector: SharedConnector; connectionIds: string[] }>, SqlError | Secrets.UnreadableSecret>;
		/** Refreshes cached tools/serverInfo/icon on a template (and optionally syncs tools/serverInfo onto materialized member rows). */
		readonly saveMetadata: (
			id: string,
			data: { tools?: ToolInfo[]; serverInfo?: ServerInfo | null; icon?: string | null; syncMemberTools?: boolean },
		) => Effect.Effect<void, SqlError>;
		/** Deletes one template (cascading member connections) and returns deleted connection ids for client cleanup. */
		readonly remove: (scope: SharedScope, id: string) => Effect.Effect<Option.Option<{ connector: SharedConnector; connectionIds: string[] }>, SqlError>;
		/** Deletes all templates of a deleted workspace and returns their member connection ids for client cleanup. */
		readonly removeAllForWorkspace: (workspaceId: string) => Effect.Effect<string[], SqlError>;
		/** Member connections in `scope` that are on and in error longer than waitMs, for background retry. */
		readonly connectionsToRetry: (userId: string, scope: SharedScope, waitMs: number) => Effect.Effect<Connection[], SqlError>;
		/** Subscribes to template updates/removals (used to invalidate embed authz cache). */
		readonly onChange?: (listener: (event: SharedConnectorChange) => void) => () => void;
	}
>()("ponder/mcp/SharedConnectorStore") {}

const make = Effect.gen(function* () {
	const sql = yield* PgClient.PgClient;
	const secrets = yield* Secrets.Secrets;
	const changeListeners = new Set<(event: SharedConnectorChange) => void>();
	const notifyChange = (event: SharedConnectorChange) => {
		for (const listener of changeListeners) listener(event);
	};

	const decodeCredentials = Schema.decodeUnknownEffect(CredentialsJson);
	const decodeConnector = Schema.decodeUnknownEffect(SharedConnectorRow);

	const readCredentials = Effect.fnUntraced(function* (connector: Pick<SharedConnector, "id" | "sealed">) {
		if (!connector.sealed) return {} as Credentials;
		const json = yield* secrets.unseal(credentialsContext(connector.id), connector.sealed);
		return (yield* decodeCredentials(json).pipe(Effect.catchTags({ SchemaError: Effect.die }))) as Credentials;
	});

	const seal = (id: string, credentials: Credentials) => {
		const hasData = Boolean(credentials.client || (credentials.headers && Object.keys(credentials.headers).length));
		return hasData ? secrets.seal(credentialsContext(id), JSON.stringify(credentials)) : Effect.succeed<string | null>(null);
	};

	const decodeAll = <T>(found: Effect.Effect<ReadonlyArray<unknown>, SqlError>, schema: Schema.Codec<T, unknown, never, never>) =>
		found.pipe(
			Effect.flatMap((rows) => Effect.forEach(rows, (row) => Schema.decodeUnknownEffect(schema)(row))),
			Effect.catchTags({ SchemaError: Effect.die }),
		);

	const firstRow = (statement: Effect.Effect<ReadonlyArray<unknown>, SqlError>) =>
		statement.pipe(
			Effect.flatMap((found) => (found.length ? Effect.map(decodeConnector(found[0]), (row) => Option.some(fromRow(row))) : Effect.succeed(Option.none<SharedConnector>()))),
			Effect.catchTags({ SchemaError: Effect.die }),
		);

	const findById = SqlSchema.findOneOption({
		Request: Schema.String,
		Result: SharedConnectorRow,
		execute: (id) => sql`select * from shared_connectors where id = ${id}`,
	});
	const findConnectionIds = SqlSchema.findAll({
		Request: Schema.String,
		Result: IdRow,
		execute: (sharedConnectorId) => sql`select id from mcp_connections where shared_connector_id = ${sharedConnectorId}`,
	});
	const findWorkspaceConnectionIds = SqlSchema.findAll({
		Request: Schema.String,
		Result: IdRow,
		execute: (workspaceId) => sql`
			select c.id from mcp_connections c
			join shared_connectors sc on sc.id = c.shared_connector_id
			where sc.workspace_id = ${workspaceId}`,
	});

	const listForUser = Effect.fn("SharedConnectorStore.listForUser")(function* (scope: SharedScope, userId: string) {
		const joined = yield* decodeAll(
			scope.scope === "workspace"
				? sql`
					select
						sc.id, sc.workspace_id, sc.name, sc.url, sc.transport, sc.auth, sc.credentials,
						sc.header_names, sc.oauth_client_id, sc.server_info, sc.tools, sc.tools_checked_at,
						sc.icon, sc.created_by, sc.created_at, sc.updated_at,
						c.id as conn_id, c.user_id as conn_user_id, c.shared_connector_id as conn_shared_connector_id,
						c.name as conn_name, c.slug as conn_slug, c.url as conn_url, c.transport as conn_transport,
						c.auth as conn_auth, c.status as conn_status, c.enabled as conn_enabled,
						c.credentials as conn_credentials, c.header_names as conn_header_names,
						c.oauth_client_id as conn_oauth_client_id, c.expires_at as conn_expires_at,
						c.server_info as conn_server_info, c.tools as conn_tools, c.skills as conn_skills,
						c.tools_checked_at as conn_tools_checked_at, c.tool_rules as conn_tool_rules,
						c.last_error as conn_last_error, c.last_used_at as conn_last_used_at,
						c.icon as conn_icon, c.created_at as conn_created_at, c.updated_at as conn_updated_at
					from shared_connectors sc
						left join mcp_connections c on c.shared_connector_id = sc.id and c.user_id = ${userId}
					where sc.workspace_id = ${scope.workspaceId}
					order by sc.created_at, sc.id`
				: sql`
					select
						sc.id, sc.workspace_id, sc.name, sc.url, sc.transport, sc.auth, sc.credentials,
						sc.header_names, sc.oauth_client_id, sc.server_info, sc.tools, sc.tools_checked_at,
						sc.icon, sc.created_by, sc.created_at, sc.updated_at,
						c.id as conn_id, c.user_id as conn_user_id, c.shared_connector_id as conn_shared_connector_id,
						c.name as conn_name, c.slug as conn_slug, c.url as conn_url, c.transport as conn_transport,
						c.auth as conn_auth, c.status as conn_status, c.enabled as conn_enabled,
						c.credentials as conn_credentials, c.header_names as conn_header_names,
						c.oauth_client_id as conn_oauth_client_id, c.expires_at as conn_expires_at,
						c.server_info as conn_server_info, c.tools as conn_tools, c.skills as conn_skills,
						c.tools_checked_at as conn_tools_checked_at, c.tool_rules as conn_tool_rules,
						c.last_error as conn_last_error, c.last_used_at as conn_last_used_at,
						c.icon as conn_icon, c.created_at as conn_created_at, c.updated_at as conn_updated_at
					from shared_connectors sc
						left join mcp_connections c on c.shared_connector_id = sc.id and c.user_id = ${userId}
					where sc.workspace_id is null
					order by sc.created_at, sc.id`,
			JoinedEntryRow,
		);
		return joined.map((row): SharedConnectorEntry => ({ connector: fromRow(row), connection: connectionFromJoined(row) }));
	});

	const get = Effect.fn("SharedConnectorStore.get")(function* (scope: SharedScope, id: string, options?: { forUpdate?: boolean }) {
		if (scope.scope === "workspace") {
			return yield* firstRow(
				options?.forUpdate
					? sql`select * from shared_connectors where workspace_id = ${scope.workspaceId} and id = ${id} for update`
					: sql`select * from shared_connectors where workspace_id = ${scope.workspaceId} and id = ${id}`,
			);
		}
		return yield* firstRow(
			options?.forUpdate
				? sql`select * from shared_connectors where workspace_id is null and id = ${id} for update`
				: sql`select * from shared_connectors where workspace_id is null and id = ${id}`,
		);
	});

	const getById = Effect.fn("SharedConnectorStore.getById")(function* (id: string) {
		return Option.map(yield* findById(id).pipe(Effect.catchTags({ SchemaError: Effect.die })), fromRow);
	});

	const hasUrl = Effect.fn("SharedConnectorStore.hasUrl")(function* (scope: SharedScope, url: string) {
		const found =
			scope.scope === "workspace"
				? yield* sql`select 1 from shared_connectors where workspace_id = ${scope.workspaceId} and url = ${url}`
				: yield* sql`select 1 from shared_connectors where workspace_id is null and url = ${url}`;
		return found.length > 0;
	});

	const insert = Effect.fn("SharedConnectorStore.insert")(function* (input: NewSharedConnector) {
		const id = randomUUID();
		const sealed = yield* seal(id, input.credentials);
		const workspaceId = input.scope.scope === "workspace" ? input.scope.workspaceId : null;
		return yield* firstRow(sql`
			insert into shared_connectors (id, workspace_id, name, url, transport, auth, credentials, header_names, oauth_client_id,
				server_info, tools, tools_checked_at, icon, created_by)
			values (${id}, ${workspaceId}, ${input.name}, ${input.url}, ${input.transport}, ${input.auth},
				${sealed}, ${input.headerNames}, ${input.oauthClientId},
				${input.serverInfo ? sql.json(input.serverInfo) : null}, ${sql.json(input.tools)}, ${input.tools.length ? sql`now()` : null},
				${input.icon}, ${input.createdBy})
			on conflict do nothing
			returning *`);
	});

	const update = Effect.fn("SharedConnectorStore.update")(function* (scope: SharedScope, id: string, patch: SharedConnectorPatch) {
		const sealed = patch.credentials !== undefined ? yield* seal(id, patch.credentials) : undefined;
		const updated = yield* firstRow(
			scope.scope === "workspace"
				? sql`
					update shared_connectors set
						name = ${patch.name ?? sql`name`},
						header_names = ${patch.headerNames ?? sql`header_names`},
						oauth_client_id = ${patch.oauthClientId !== undefined ? patch.oauthClientId : sql`oauth_client_id`},
						credentials = ${sealed !== undefined ? sealed : sql`credentials`},
						updated_at = now()
					where workspace_id = ${scope.workspaceId} and id = ${id}
					returning *`
				: sql`
					update shared_connectors set
						name = ${patch.name ?? sql`name`},
						header_names = ${patch.headerNames ?? sql`header_names`},
						oauth_client_id = ${patch.oauthClientId !== undefined ? patch.oauthClientId : sql`oauth_client_id`},
						credentials = ${sealed !== undefined ? sealed : sql`credentials`},
						updated_at = now()
					where workspace_id is null and id = ${id}
					returning *`,
		);
		if (Option.isNone(updated)) return Option.none<{ connector: SharedConnector; connectionIds: string[] }>();
		if (patch.name !== undefined || patch.oauthClientId !== undefined) {
			yield* sql`
				update mcp_connections set
					name = ${patch.name ?? sql`name`},
					oauth_client_id = ${patch.oauthClientId !== undefined ? patch.oauthClientId : sql`oauth_client_id`},
					updated_at = now()
				where shared_connector_id = ${id}`;
		}
		const connectionIds = (yield* findConnectionIds(id).pipe(Effect.catchTags({ SchemaError: Effect.die }))).map((row) => row.id);
		notifyChange({ kind: "connector", sharedConnectorId: id, ...(updated.value.workspaceId !== null && { workspaceId: updated.value.workspaceId }) });
		return Option.some({ connector: updated.value, connectionIds });
	});

	const saveMetadata = Effect.fn("SharedConnectorStore.saveMetadata")(function* (
		id: string,
		data: { tools?: ToolInfo[]; serverInfo?: ServerInfo | null; icon?: string | null; syncMemberTools?: boolean },
	) {
		yield* sql`
			update shared_connectors set
				tools = ${data.tools ? sql.json(data.tools) : sql`tools`},
				tools_checked_at = ${data.tools ? sql`now()` : sql`tools_checked_at`},
				server_info = ${data.serverInfo !== undefined ? (data.serverInfo ? sql.json(data.serverInfo) : null) : sql`server_info`},
				icon = ${data.icon !== undefined ? data.icon : sql`icon`},
				updated_at = now()
			where id = ${id}`;
		if (data.syncMemberTools && data.tools) {
			yield* sql`
				update mcp_connections set
					tools = ${sql.json(data.tools)},
					tools_checked_at = now(),
					server_info = ${data.serverInfo !== undefined ? (data.serverInfo ? sql.json(data.serverInfo) : null) : sql`server_info`},
					status = 'connected',
					last_error = null,
					updated_at = now()
				where shared_connector_id = ${id}`;
		}
	});

	const remove = Effect.fn("SharedConnectorStore.remove")(function* (scope: SharedScope, id: string) {
		const found = yield* get(scope, id);
		if (Option.isNone(found)) return Option.none<{ connector: SharedConnector; connectionIds: string[] }>();
		const connectionIds = (yield* findConnectionIds(id).pipe(Effect.catchTags({ SchemaError: Effect.die }))).map((row) => row.id);
		if (scope.scope === "workspace") {
			yield* sql`delete from shared_connectors where workspace_id = ${scope.workspaceId} and id = ${id}`;
		} else {
			yield* sql`delete from shared_connectors where workspace_id is null and id = ${id}`;
		}
		notifyChange({ kind: "connector", sharedConnectorId: id, ...(found.value.workspaceId !== null && { workspaceId: found.value.workspaceId }) });
		return Option.some({ connector: found.value, connectionIds });
	});

	const removeAllForWorkspace = Effect.fn("SharedConnectorStore.removeAllForWorkspace")(function* (workspaceId: string) {
		const connectionIds = (yield* findWorkspaceConnectionIds(workspaceId).pipe(Effect.catchTags({ SchemaError: Effect.die }))).map((row) => row.id);
		yield* sql`delete from shared_connectors where workspace_id = ${workspaceId}`;
		notifyChange({ kind: "workspace", workspaceId });
		return connectionIds;
	});

	const connectionsToRetry = Effect.fn("SharedConnectorStore.connectionsToRetry")(function* (userId: string, scope: SharedScope, waitMs: number) {
		const found = yield* decodeAll(
			scope.scope === "workspace"
				? sql`
					select c.* from mcp_connections c
					join shared_connectors sc on sc.id = c.shared_connector_id
					where c.user_id = ${userId} and sc.workspace_id = ${scope.workspaceId}
						and c.enabled and c.status = 'error' and c.updated_at < now() - make_interval(secs => ${waitMs / 1000})`
				: sql`
					select c.* from mcp_connections c
					join shared_connectors sc on sc.id = c.shared_connector_id
					where c.user_id = ${userId} and sc.workspace_id is null
						and c.enabled and c.status = 'error' and c.updated_at < now() - make_interval(secs => ${waitMs / 1000})`,
			ConnectionRow,
		);
		return found.map(connectionFromRow);
	});

	const onChange = (listener: (event: SharedConnectorChange) => void) => {
		changeListeners.add(listener);
		return () => {
			changeListeners.delete(listener);
		};
	};

	return SharedConnectorStore.of({
		readCredentials,
		listForUser,
		get,
		getById,
		hasUrl,
		insert,
		update,
		saveMetadata,
		remove,
		removeAllForWorkspace,
		connectionsToRetry,
		onChange,
	});
});

export const layer = Layer.effect(SharedConnectorStore, make);
