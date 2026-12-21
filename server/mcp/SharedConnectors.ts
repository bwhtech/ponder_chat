import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type { SqlError } from "effect/sql/SqlError";
import type { SharedConnectorScope, SharedConnectorView } from "../../shared/connectors.ts";
import * as NetGuard from "../net/NetGuard.ts";
import type { UnreadableSecret } from "../secrets/Secrets.ts";
import type { CatalogConnector } from "./catalog.ts";
import * as ConnectorOAuth from "./ConnectorOAuth.ts";
import { CALLBACK_PATH, memberOnlyCredentials } from "./ConnectorOAuth.ts";
import * as ConnectorStore from "./ConnectorStore.ts";
import type { AuthKind, Connection, Credentials, Rule, SharedSignInTarget, Transport } from "./ConnectorStore.ts";
import { headerRecord, validateHeaderNames } from "./Connectors.ts";
import { ConnectorFailed, ConnectorProblem, describeError, isTransient, NeedsSignIn } from "./errors.ts";
import { fetchIcon } from "./icon.ts";
import { offersFrappeSiteSignIn } from "./probe.ts";
import * as McpClients from "./McpClients.ts";
import * as SharedConnectorStore from "./SharedConnectorStore.ts";
import { sharedConnectorView, type NewSharedConnector, type SharedConnector, type SharedConnectorPatch, type SharedScope } from "./SharedConnectorStore.ts";
import { slugFor } from "./tools.ts";

/**
 * Scope-independent shared connector template engine (workspace-scoped today, org-wide
 * tomorrow). Owns template validation/inspection, member OAuth/API-key/no-auth flows,
 * personal tool rule updates, refresh, disconnect, and catalog materialization.
 *
 * Scope-specific services (such as WorkspaceConnectors.ts) wrap this with authorization,
 * admission locks, and audit logging.
 */
export type NewSharedConnectorInput = {
	name: string;
	url: string;
	transport: Transport;
	auth: AuthKind;
	/** For auth === "headers": header names each member fills in with their own key. */
	headerNames?: string[];
	/** For auth === "none" | "oauth": optional shared headers sent with every member's calls. */
	headers?: { name: string; value: string }[];
	/** For auth === "oauth": optional pre-registered OAuth client configured by admins/editors. */
	clientId?: string;
	clientSecret?: string;
};

export type SharedConnectorUpdate = {
	name?: string;
	headerNames?: string[];
	headers?: { name: string; value: string }[];
	clientId?: string;
	clientSecret?: string;
};

/** Validated delta produced outside a DB transaction and merged onto the latest template row inside it. */
export type PreparedSharedConnectorUpdate = {
	name?: string;
	headerNames?: string[];
	replaceHeaders?: Record<string, string>;
	oauthClient?: { clientId?: string; clientSecret?: string };
	metadata?: { tools: SharedConnector["tools"]; serverInfo: SharedConnector["serverInfo"] };
};

export type MemberConnectionChange = {
	enabled?: boolean;
	rules?: Record<string, Rule | null>;
	/** For auth === "headers": replaces this member's personal key headers. */
	headers?: { name: string; value: string }[];
};

export type SharedConnectorError = ConnectorProblem | ConnectorFailed | NeedsSignIn | SqlError | UnreadableSecret;

export type CompletedSignIn = {
	id: string;
	scope?: SharedConnectorScope;
	sharedConnectorId?: string;
	workspaceId?: string;
	workspaceSlug?: string;
};

const STALE_TOOLS_MS = 24 * 60 * 60_000;
const RETRY_ERROR_MS = 5 * 60_000;
const MAX_SERVER_TEXT = 200;

export class SharedConnectors extends Context.Service<
	SharedConnectors,
	{
		/** Validates URL/headers/credentials and inspects `auth === "none"` servers before insert. */
		readonly prepareNew: (scope: SharedScope, createdBy: string, input: NewSharedConnectorInput) => Effect.Effect<NewSharedConnector, SharedConnectorError>;
		/** Validates an update and inspects `auth === "none"` if shared headers changed, returning a delta to merge inside the transaction. */
		readonly prepareUpdate: (existing: SharedConnector, change: SharedConnectorUpdate) => Effect.Effect<PreparedSharedConnectorUpdate, SharedConnectorError>;
		/** Merges a prepared update delta onto the locked latest template row inside the caller's transaction. */
		readonly applyUpdate: (latest: SharedConnector, prepared: PreparedSharedConnectorUpdate) => Effect.Effect<SharedConnectorPatch, SharedConnectorError>;
		/** Authenticates the signed-in member's own account on a shared connector template. */
		readonly authenticate: <E>(
			userId: string,
			origin: string,
			target: SharedSignInTarget,
			template: SharedConnector,
			input: { headers?: { name: string; value: string }[]; forDashboard?: boolean },
			recheckAccess: Effect.Effect<void, E>,
		) => Effect.Effect<{ authorizeUrl: string } | { connector: SharedConnectorView }, SharedConnectorError | E>;
		/** Completes either a personal or a shared connector OAuth callback. */
		readonly completeSignIn: (
			userId: string,
			params: { state: string; code: string; issuer?: string },
			verifyTargetAccess: (target: SharedSignInTarget) => Effect.Effect<boolean, SqlError>,
		) => Effect.Effect<CompletedSignIn, SharedConnectorError>;
		readonly refresh: (userId: string, scope: SharedScope, template: SharedConnector) => Effect.Effect<SharedConnectorView, SharedConnectorError>;
		readonly changeMemberSettings: <E>(
			userId: string,
			template: SharedConnector,
			change: MemberConnectionChange,
			recheckAccess: Effect.Effect<void, E>,
		) => Effect.Effect<SharedConnectorView, SharedConnectorError | E>;
		readonly disconnect: (userId: string, template: SharedConnector) => Effect.Effect<SharedConnectorView, SqlError>;
		/** Loads/materializes active member connections and unauthenticated entries for a scope's chat catalog. */
		readonly catalogEntries: (
			userId: string,
			scope: SharedScope,
			usedSlugs: Set<string>,
		) => Effect.Effect<{ connections: Connection[]; unauthenticated: CatalogConnector[] }, SqlError>;
		/** Schedules stale tool refreshes and error retries in the background for a reply's connections. */
		readonly scheduleRefreshes: (userId: string, all: Connection[], scopes: SharedScope[]) => Effect.Effect<void, SqlError>;
	}
>()("ponder/mcp/SharedConnectors") {}

const make = Effect.gen(function* () {
	const store = yield* ConnectorStore.ConnectorStore;
	const sharedStore = yield* SharedConnectorStore.SharedConnectorStore;
	const oauth = yield* ConnectorOAuth.ConnectorOAuth;
	const clients = yield* McpClients.McpClients;
	const guard = yield* NetGuard.NetGuard;
	const background = yield* FiberSet.make();

	const readSharedCredentials = (template: SharedConnector) =>
		sharedStore.readCredentials(template).pipe(
			Effect.catchTags({
				UnreadableSecret: () => Effect.fail(new ConnectorProblem({ reason: "app-secret-unreadable" })),
			}),
		);

	/**
	 * Inserts a member's shared connection, retrying on `(user_id, slug)` races without failing
	 * if another concurrent insert claimed the same slug for a different connector. Returns
	 * `{ connection, created: false }` when a concurrent insert created this same shared connection.
	 */
	const insertSharedConnection = Effect.fnUntraced(function* (
		userId: string,
		template: SharedConnector,
		input: Omit<ConnectorStore.NewConnection, "userId" | "sharedConnectorId" | "name" | "slug" | "url" | "transport">,
	) {
		for (let attempt = 0; attempt < 3; attempt++) {
			const taken = yield* store.takenSlugs(userId);
			const baseSlug = slugFor(template.name, taken);
			const slug = attempt < 2 ? baseSlug : `${baseSlug.slice(0, 24)}_${template.id.replace(/-/g, "").slice(0, 6)}`;
			const inserted = yield* store.insertConnection({
				...input,
				userId,
				sharedConnectorId: template.id,
				name: template.name,
				slug,
				url: template.url,
				transport: template.transport,
			});
			if (Option.isSome(inserted)) return { connection: inserted.value, created: true };
			const existing = yield* store.getSharedConnection(userId, template.id);
			if (Option.isSome(existing)) return { connection: existing.value, created: false };
		}
		return yield* new ConnectorProblem({ reason: "duplicate" });
	});

	const backfillMetadata = Effect.fnUntraced(function* (
		template: SharedConnector,
		found: { serverInfo?: SharedConnector["serverInfo"]; icon?: string | null; tools?: SharedConnector["tools"] },
	) {
		const needsIcon = !template.icon && Boolean(found.icon);
		const needsInfo = !template.serverInfo && Boolean(found.serverInfo);
		const needsTools = template.auth === "none" && found.tools !== undefined;
		if (!needsIcon && !needsInfo && !needsTools) return;
		yield* sharedStore.saveMetadata(template.id, {
			...(needsIcon && { icon: found.icon }),
			...(needsInfo && { serverInfo: found.serverInfo }),
			...(needsTools && { tools: found.tools }),
		});
	});

	/**
	 * Materializes a member's `mcp_connections` row for an `auth === "none"` template without any network call.
	 * Template shared headers are never copied onto the member row; McpClients.targetFor resolves them live.
	 */
	const ensureNoAuthConnection = Effect.fnUntraced(function* (userId: string, template: SharedConnector) {
		const existing = yield* store.getSharedConnection(userId, template.id);
		if (Option.isSome(existing)) return existing.value;
		const { connection } = yield* insertSharedConnection(userId, template, {
			auth: "none",
			oauthClientId: null,
			credentials: {},
			serverInfo: template.serverInfo,
			tools: template.tools,
			icon: template.icon,
		});
		return connection;
	});

	const refreshConnectionTools = Effect.fn("SharedConnectors.refreshTools")(function* (connection: Connection, options: { background?: boolean } = {}) {
		yield* clients.forget(connection.id);
		return yield* clients.targetFor(connection).pipe(
			Effect.flatMap(clients.inspect),
			Effect.tap(({ tools, skills, serverInfo }) => store.saveTools(connection.id, tools, serverInfo, skills)),
			Effect.tapError((error) => {
				if (error instanceof NeedsSignIn) return Effect.void;
				if (options.background && connection.status === "connected" && isTransient(error)) return store.setLastError(connection.id, describeError(error));
				return store.setStatus(connection.id, "error", describeError(error));
			}),
		);
	});

	const refreshLater = (connection: Connection) => FiberSet.run(background, refreshConnectionTools(connection, { background: true }).pipe(Effect.ignore));

	const checkUserHeaders = Effect.fnUntraced(function* (template: SharedConnector, headers: { name: string; value: string }[]) {
		const record = yield* headerRecord(headers);
		if (!Object.keys(record).length) return yield* new ConnectorProblem({ reason: "no-key" });
		const supplied = new Set(Object.keys(record).map((key) => key.toLowerCase()));
		for (const required of template.headerNames) {
			if (!supplied.has(required.toLowerCase())) return yield* new ConnectorProblem({ reason: "header-value", detail: required });
		}
		return record;
	});

	const prepareNew = Effect.fn("SharedConnectors.prepareNew")(function* (scope: SharedScope, createdBy: string, input: NewSharedConnectorInput) {
		const url = input.url.trim();
		const name = input.name.trim();
		const problem = guard.mcpUrlProblem(url);
		if (Option.isSome(problem)) return yield* new ConnectorProblem({ reason: "address", detail: problem.value });
		if (yield* sharedStore.hasUrl(scope, url)) return yield* new ConnectorProblem({ reason: "workspace-duplicate" });
		if (input.clientSecret && !input.clientId) return yield* new ConnectorProblem({ reason: "client-id" });

		let headerNames: string[] = [];
		let credentials: Credentials = {};
		let oauthClientId: string | null = null;
		if (input.auth === "headers") {
			headerNames = yield* validateHeaderNames(input.headerNames ?? ["Authorization"]);
			if (!headerNames.length) return yield* new ConnectorProblem({ reason: "no-header-names" });
		} else {
			const sharedHeaders = yield* headerRecord(input.headers ?? []);
			headerNames = Object.keys(sharedHeaders);
			credentials = {
				...(headerNames.length && { headers: sharedHeaders }),
				...(input.auth === "oauth" && input.clientId && { client: { client_id: input.clientId, ...(input.clientSecret && { client_secret: input.clientSecret }) } }),
			};
			oauthClientId = input.auth === "oauth" && input.clientId ? input.clientId : null;
		}

		// Verify no-auth servers immediately so bad addresses fail on Add; OAuth/header servers are fetched for favicon only.
		let serverInfo: SharedConnector["serverInfo"] = null;
		let tools: SharedConnector["tools"] = [];
		let icon: string | null = null;
		if (input.auth === "none") {
			const inspected = yield* clients.inspect({ url, transport: input.transport, headers: credentials.headers });
			serverInfo = inspected.serverInfo;
			tools = inspected.tools;
			icon = yield* fetchIcon(guard.fetch, url, inspected.icons);
		} else {
			icon = yield* fetchIcon(guard.fetch, url, []);
		}

		return {
			scope,
			name,
			url,
			transport: input.transport,
			auth: input.auth,
			headerNames,
			oauthClientId,
			credentials,
			serverInfo,
			tools,
			icon,
			createdBy,
		} satisfies NewSharedConnector;
	});

	const prepareUpdate = Effect.fn("SharedConnectors.prepareUpdate")(function* (existing: SharedConnector, change: SharedConnectorUpdate) {
		const prepared: PreparedSharedConnectorUpdate = {};
		if (change.name !== undefined) prepared.name = change.name.trim() || existing.name;

		if (existing.auth === "headers" && change.headerNames !== undefined) {
			const valid = yield* validateHeaderNames(change.headerNames);
			if (!valid.length) return yield* new ConnectorProblem({ reason: "no-header-names" });
			prepared.headerNames = valid;
		}

		if (existing.auth !== "headers" && change.headers !== undefined) {
			const parsed = yield* headerRecord(change.headers);
			prepared.replaceHeaders = parsed;
			prepared.headerNames = Object.keys(parsed);
			if (existing.auth === "none") {
				const inspected = yield* clients.inspect({
					url: existing.url,
					transport: existing.transport,
					headers: Object.keys(parsed).length ? parsed : undefined,
				});
				prepared.metadata = { tools: inspected.tools, serverInfo: inspected.serverInfo };
			}
		}

		if (existing.auth === "oauth" && (change.clientId !== undefined || change.clientSecret !== undefined)) {
			const nextId = change.clientId !== undefined ? change.clientId.trim() : (existing.oauthClientId ?? "");
			if (change.clientSecret?.trim() && !nextId) return yield* new ConnectorProblem({ reason: "client-id" });
			prepared.oauthClient = {
				...(change.clientId !== undefined && { clientId: change.clientId.trim() }),
				...(change.clientSecret !== undefined && { clientSecret: change.clientSecret.trim() }),
			};
		}

		return prepared;
	});

	const applyUpdate = Effect.fn("SharedConnectors.applyUpdate")(function* (latest: SharedConnector, prepared: PreparedSharedConnectorUpdate) {
		const patch: SharedConnectorPatch = {};
		if (prepared.name !== undefined) patch.name = prepared.name;
		if (prepared.headerNames !== undefined) patch.headerNames = prepared.headerNames;

		if (prepared.replaceHeaders !== undefined || prepared.oauthClient !== undefined) {
			const saved = yield* sharedStore.readCredentials(latest).pipe(Effect.catchTags({ UnreadableSecret: () => Effect.succeed<Credentials>({}) }));
			const nextCredentials: Credentials = { ...saved };
			if (prepared.replaceHeaders !== undefined) {
				nextCredentials.headers = Object.keys(prepared.replaceHeaders).length ? prepared.replaceHeaders : undefined;
			}
			if (latest.auth === "oauth" && prepared.oauthClient !== undefined) {
				const nextId = prepared.oauthClient.clientId !== undefined ? prepared.oauthClient.clientId : (latest.oauthClientId ?? "");
				if (prepared.oauthClient.clientSecret && !nextId) return yield* new ConnectorProblem({ reason: "client-id" });
				if (!nextId) {
					delete nextCredentials.client;
					patch.oauthClientId = null;
				} else {
					const keepSecret = prepared.oauthClient.clientSecret === undefined && nextId === saved.client?.client_id ? saved.client?.client_secret : undefined;
					const nextSecret = prepared.oauthClient.clientSecret || keepSecret;
					nextCredentials.client = { client_id: nextId, ...(nextSecret && { client_secret: nextSecret }) };
					patch.oauthClientId = nextId;
				}
			}
			patch.credentials = nextCredentials;
		}
		return patch;
	});

	const authenticate = <E>(
		userId: string,
		origin: string,
		target: SharedSignInTarget,
		template: SharedConnector,
		input: { headers?: { name: string; value: string }[]; forDashboard?: boolean },
		recheckAccess: Effect.Effect<void, E>,
	): Effect.Effect<{ authorizeUrl: string } | { connector: SharedConnectorView }, SharedConnectorError | E> =>
		Effect.gen(function* () {
			const existing = yield* store.getSharedConnection(userId, template.id);

			if (template.auth === "oauth") {
				const shared = yield* readSharedCredentials(template);
				const saved = Option.isSome(existing)
					? yield* store.readCredentials(existing.value).pipe(Effect.catchTags({ UnreadableSecret: () => Effect.succeed<Credentials>({}) }))
					: ({} as Credentials);
				const wantsSiteResource = input.forDashboard === true || Boolean(saved.frappeSiteResource);
				const siteResource = target.scope === "workspace" && wantsSiteResource && (yield* offersFrappeSiteSignIn(template.url, guard.fetch));
				// Frappe fixes scopes at registration. A change of resource needs a fresh dynamic
				// client on this sign-in. Always keep an editor's pre-registered client.
				const reuse = Boolean(saved.frappeSiteResource) === siteResource;
				const credentials: Credentials = {
					...(siteResource && { frappeSiteResource: true }),
					...(shared.headers && { headers: shared.headers }),
					...(shared.client
						? { client: shared.client, clientIsDynamic: false }
						: reuse && saved.clientIsDynamic && saved.client
							? { client: saved.client, clientIsDynamic: true, discoveryState: saved.discoveryState }
							: {}),
				};
				const authorizeUrl = yield* oauth.startSignIn({
					userId,
					origin,
					url: template.url,
					connectionId: Option.isSome(existing) ? existing.value.id : null,
					credentials,
					draft: Option.isNone(existing) ? { name: template.name, url: template.url, transport: template.transport, oauthClientId: template.oauthClientId } : undefined,
					shared: target,
				});
				return { authorizeUrl };
			}

			if (template.auth === "headers") {
				const userHeaders = yield* checkUserHeaders(template, input.headers ?? []);
				const { tools, skills, serverInfo, icons } = yield* clients.inspect({ url: template.url, transport: template.transport, headers: userHeaders });
				const icon = template.icon ?? (yield* fetchIcon(guard.fetch, template.url, icons));
				// Re-verify scope membership and template existence after network calls.
				yield* recheckAccess;
				const liveFound = yield* sharedStore.getById(template.id);
				if (Option.isNone(liveFound)) return yield* new ConnectorProblem({ reason: "not-found" });
				const live = liveFound.value;

				let connection: Connection;
				const current = yield* store.getSharedConnection(userId, live.id);
				if (Option.isSome(current)) {
					yield* store.saveCredentials(current.value.id, { headers: userHeaders }, { status: "connected" });
					yield* store.saveTools(current.value.id, tools, serverInfo, skills);
					if (icon && !current.value.icon) yield* store.saveIcon(current.value.id, icon);
					yield* clients.forget(current.value.id);
					connection = Option.getOrThrow(yield* store.getConnection(current.value.id, userId));
				} else {
					const { connection: inserted, created } = yield* insertSharedConnection(userId, live, {
						auth: "headers",
						oauthClientId: null,
						credentials: { headers: userHeaders },
						serverInfo,
						tools,
						skills,
						icon,
					});
					if (created) connection = inserted;
					else {
						yield* store.saveCredentials(inserted.id, { headers: userHeaders }, { status: "connected" });
						yield* store.saveTools(inserted.id, tools, serverInfo, skills);
						yield* clients.forget(inserted.id);
						connection = Option.getOrElse(yield* store.getConnection(inserted.id, userId), () => inserted);
					}
				}
				yield* backfillMetadata(live, { serverInfo, icon });
				const freshConnector = Option.getOrElse(yield* sharedStore.getById(live.id), () => live);
				return { connector: sharedConnectorView(freshConnector, connection) };
			}

			// auth === "none"
			const connection = yield* ensureNoAuthConnection(userId, template);
			return { connector: sharedConnectorView(template, connection) };
		});

	const completeSignIn = Effect.fn("SharedConnectors.completeSignIn")(function* (
		userId: string,
		params: { state: string; code: string; issuer?: string },
		verifyTargetAccess: (target: SharedSignInTarget) => Effect.Effect<boolean, SqlError>,
	) {
		const result = yield* oauth.finishSignIn({
			userId,
			...params,
			url: (signIn) => {
				if (signIn.sharedConnectorId) {
					return Effect.map(sharedStore.getById(signIn.sharedConnectorId), (found) => Option.getOrUndefined(Option.map(found, (connector) => connector.url)));
				}
				if (signIn.secret.draft) return Effect.succeed(signIn.secret.draft.url);
				if (!signIn.connectionId) return Effect.succeed(undefined);
				return Effect.map(store.getPersonalConnection(signIn.connectionId, userId), (found) => Option.getOrUndefined(Option.map(found, (connection) => connection.url)));
			},
		});

		// Personal connector OAuth completion.
		if (!result.shared) {
			if (result.connectionId) {
				const id = result.connectionId;
				yield* store.saveCredentials(id, result.credentials, { status: "connected" });
				yield* clients.forget(id);
				const found = yield* store.getPersonalConnection(id, userId);
				if (Option.isNone(found)) return yield* new ConnectorProblem({ reason: "not-found" });
				yield* refreshConnectionTools(found.value).pipe(Effect.ignore);
				return { id } satisfies CompletedSignIn;
			}
			const draft = result.draft!;
			const provider = oauth.unsaved(result.credentials, CALLBACK_PATH);
			const { tools, skills, serverInfo, icons } = yield* clients.inspect({ url: draft.url, transport: draft.transport, headers: result.credentials.headers, oauth: provider });
			const connection = yield* store.insertConnection({
				userId,
				name: draft.name,
				slug: slugFor(draft.name, yield* store.takenSlugs(userId)),
				url: draft.url,
				transport: draft.transport,
				auth: "oauth",
				oauthClientId: draft.oauthClientId,
				credentials: provider.credentials,
				serverInfo,
				tools,
				skills,
				icon: yield* fetchIcon(guard.fetch, draft.url, icons),
			});
			if (Option.isNone(connection)) return yield* new ConnectorProblem({ reason: "duplicate" });
			return { id: connection.value.id } satisfies CompletedSignIn;
		}

		// Shared connector template OAuth completion: verify membership and template existence before writing.
		const target = result.shared;
		if (!(yield* verifyTargetAccess(target))) return yield* new ConnectorProblem({ reason: "no-workspace-access" });
		const foundTemplate = yield* sharedStore.getById(target.connectorId);
		if (Option.isNone(foundTemplate)) return yield* new ConnectorProblem({ reason: "removed-during-sign-in" });
		const template = foundTemplate.value;

		const doneMeta = {
			scope: target.scope,
			sharedConnectorId: template.id,
			...(target.workspaceId && { workspaceId: target.workspaceId }),
			...(target.workspaceSlug && { workspaceSlug: target.workspaceSlug }),
		};

		// Re-read the template's current shared headers/client for inspection, while persisting only personal tokens on the member row.
		const liveShared = yield* readSharedCredentials(template);
		const memberCreds = memberOnlyCredentials(result.credentials);

		const existing = yield* store.getSharedConnection(userId, template.id);
		if (Option.isSome(existing)) {
			const id = existing.value.id;
			yield* store.saveCredentials(id, memberCreds, { status: "connected" });
			yield* clients.forget(id);
			const refreshed = yield* store.getConnection(id, userId);
			if (Option.isSome(refreshed)) {
				const listed = yield* refreshConnectionTools(refreshed.value).pipe(Effect.option);
				if (Option.isSome(listed)) {
					const icon = template.icon ?? (yield* fetchIcon(guard.fetch, template.url, listed.value.icons));
					if (icon && !refreshed.value.icon) yield* store.saveIcon(id, icon);
					yield* backfillMetadata(template, { serverInfo: listed.value.serverInfo, icon });
				}
			}
			return { id, ...doneMeta } satisfies CompletedSignIn;
		}

		const mergedForInspect: Credentials = {
			...memberCreds,
			...(liveShared.headers && { headers: liveShared.headers }),
			...(liveShared.client ? { client: liveShared.client, clientIsDynamic: false } : {}),
		};
		const provider = oauth.unsaved(mergedForInspect, CALLBACK_PATH);
		const { tools, skills, serverInfo, icons } = yield* clients.inspect({
			url: template.url,
			transport: template.transport,
			headers: liveShared.headers,
			oauth: provider,
		});
		const icon = template.icon ?? (yield* fetchIcon(guard.fetch, template.url, icons));
		if (!(yield* verifyTargetAccess(target))) return yield* new ConnectorProblem({ reason: "no-workspace-access" });
		const finalMemberCreds = memberOnlyCredentials(provider.credentials);

		const { connection: inserted, created } = yield* insertSharedConnection(userId, template, {
			auth: "oauth",
			oauthClientId: template.oauthClientId,
			credentials: finalMemberCreds,
			serverInfo,
			tools,
			skills,
			icon,
		});
		const connectionId = inserted.id;
		if (!created) {
			yield* store.saveCredentials(connectionId, finalMemberCreds, { status: "connected" });
			yield* store.saveTools(connectionId, tools, serverInfo, skills);
			yield* clients.forget(connectionId);
		}
		yield* backfillMetadata(template, { serverInfo, icon });
		return { id: connectionId, ...doneMeta } satisfies CompletedSignIn;
	});

	const refresh = Effect.fn("SharedConnectors.refresh")(function* (userId: string, scope: SharedScope, template: SharedConnector) {
		const connection = template.auth === "none" ? yield* ensureNoAuthConnection(userId, template) : Option.getOrUndefined(yield* store.getSharedConnection(userId, template.id));
		if (!connection) return yield* new ConnectorProblem({ reason: "not-connected" });
		const { tools, serverInfo, icons } = yield* refreshConnectionTools(connection);
		const icon = yield* fetchIcon(guard.fetch, template.url, icons);
		if (icon) yield* store.saveIcon(connection.id, icon);
		yield* backfillMetadata(template, { serverInfo, icon, tools });
		const freshConnector = Option.getOrElse(yield* sharedStore.get(scope, template.id), () => template);
		const freshConnection = Option.getOrNull(yield* store.getConnection(connection.id, userId));
		return sharedConnectorView(freshConnector, freshConnection);
	});

	const changeMemberSettings = <E>(
		userId: string,
		template: SharedConnector,
		change: MemberConnectionChange,
		recheckAccess: Effect.Effect<void, E>,
	): Effect.Effect<SharedConnectorView, SharedConnectorError | E> =>
		Effect.gen(function* () {
			const connection = template.auth === "none" ? yield* ensureNoAuthConnection(userId, template) : Option.getOrUndefined(yield* store.getSharedConnection(userId, template.id));
			if (!connection) return yield* new ConnectorProblem({ reason: "not-connected" });

			if (change.headers) {
				if (template.auth !== "headers") return yield* new ConnectorProblem({ reason: "no-sign-in" });
				const headers = yield* checkUserHeaders(template, change.headers);
				const { tools, skills, serverInfo } = yield* clients.inspect({ url: template.url, transport: template.transport, headers });
				yield* recheckAccess;
				const live = yield* sharedStore.getById(template.id);
				if (Option.isNone(live)) return yield* new ConnectorProblem({ reason: "not-found" });
				yield* store.saveCredentials(connection.id, { headers }, { status: "connected" });
				yield* store.saveTools(connection.id, tools, serverInfo, skills);
				yield* clients.forget(connection.id);
			}

			let toolRules: Record<string, Rule> | undefined;
			if (change.rules) {
				const latest = Option.getOrElse(yield* store.getConnection(connection.id, userId), () => connection);
				const known = new Set(latest.tools.map((tool) => tool.name));
				toolRules = { ...latest.toolRules };
				for (const [tool, rule] of Object.entries(change.rules)) {
					if (!known.has(tool)) continue;
					if (rule === null) delete toolRules[tool];
					else toolRules[tool] = rule;
				}
			}

			const updated = yield* store.updateConnection(connection.id, userId, { enabled: change.enabled, toolRules });
			if (Option.isNone(updated)) return yield* new ConnectorProblem({ reason: "not-found" });
			return sharedConnectorView(template, updated.value);
		});

	const disconnect = Effect.fn("SharedConnectors.disconnect")(function* (userId: string, template: SharedConnector) {
		const existing = yield* store.getSharedConnection(userId, template.id);
		if (Option.isSome(existing)) {
			yield* store.deleteConnection(existing.value.id, userId);
			yield* clients.forget(existing.value.id);
		}
		return sharedConnectorView(template, null);
	});

	const catalogEntries = Effect.fn("SharedConnectors.catalogEntries")(function* (userId: string, scope: SharedScope, usedSlugs: Set<string>) {
		const entries = yield* sharedStore.listForUser(scope, userId);
		const connections: Connection[] = [];
		for (const entry of entries) if (entry.connection) usedSlugs.add(entry.connection.slug);

		const unauthenticated: CatalogConnector[] = [];
		for (const entry of entries) {
			if (entry.connection) {
				if (entry.connection.enabled) connections.push(entry.connection);
			} else if (entry.connector.auth === "none") {
				const materialized = yield* ensureNoAuthConnection(userId, entry.connector).pipe(
					Effect.catchTags({ UnreadableSecret: Effect.die, ConnectorProblem: () => Effect.succeed<Connection | null>(null) }),
				);
				if (materialized) {
					usedSlugs.add(materialized.slug);
					if (materialized.enabled) connections.push(materialized);
				}
			} else {
				const slug = slugFor(entry.connector.name, usedSlugs);
				usedSlugs.add(slug);
				const server = (entry.connector.serverInfo?.title ?? entry.connector.serverInfo?.name)?.slice(0, MAX_SERVER_TEXT);
				unauthenticated.push({
					slug,
					name: entry.connector.name,
					...(server && { server }),
					tools: 0,
					unavailable: "workspace-auth",
					workspace: entry.connector.scope === "workspace",
				});
			}
		}
		return { connections, unauthenticated };
	});

	const scheduleRefreshes = Effect.fnUntraced(function* (userId: string, all: Connection[], scopes: SharedScope[]) {
		const now = yield* Clock.currentTimeMillis;
		for (const connection of all) {
			if (connection.status !== "connected") continue;
			if (!connection.toolsCheckedAt || now - connection.toolsCheckedAt.getTime() > STALE_TOOLS_MS) yield* refreshLater(connection);
		}
		const retries: Connection[] = [...(yield* store.connectionsToRetry(userId, RETRY_ERROR_MS))];
		for (const scope of scopes) {
			retries.push(...(yield* sharedStore.connectionsToRetry(userId, scope, RETRY_ERROR_MS)));
		}
		for (const connection of retries) yield* refreshLater(connection);
	});

	return SharedConnectors.of({
		prepareNew,
		prepareUpdate,
		applyUpdate,
		authenticate,
		completeSignIn,
		refresh,
		changeMemberSettings,
		disconnect,
		catalogEntries,
		scheduleRefreshes,
	});
});

export const layer = Layer.effect(SharedConnectors, make);
