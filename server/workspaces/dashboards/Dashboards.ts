import { createHash, randomBytes, randomUUID } from "node:crypto";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { isSqlError, type SqlError } from "effect/sql/SqlError";
import {
	DASHBOARD_SIGN_IN_MESSAGE,
	dashboardSignInMessage,
	restrictedDashboardMessage,
	type DashboardContextInput,
	type DashboardLaunchBlockReason,
	type DashboardLaunchResult,
	type WorkspaceDashboardView,
} from "../../../shared/dashboards.ts";
import * as AdminEvents from "../../admin/AdminEvents.ts";
import * as Branding from "../../branding/Branding.ts";
import * as PonderConfig from "../../config.ts";
import { embedOriginOf } from "../../config.ts";
import * as ConnectorStore from "../../mcp/ConnectorStore.ts";
import { describeError } from "../../mcp/errors.ts";
import * as McpClients from "../../mcp/McpClients.ts";
import { offersFrappeSiteSignIn } from "../../mcp/probe.ts";
import * as SharedConnectorStore from "../../mcp/SharedConnectorStore.ts";
import { type SharedConnector, workspaceScope } from "../../mcp/SharedConnectorStore.ts";
import * as NetGuard from "../../net/NetGuard.ts";
import { decodeRows, pgCode } from "../../runtime/Database.ts";
import { withPeer } from "../../tracing/http.ts";
import { atLeast } from "../access.ts";
import type { DashboardNote } from "../prompt.ts";
import { claimSlug } from "../slug.ts";
import * as Workspaces from "../Workspaces.ts";
import { currentPath, dashboardPath, frappeOriginOf, type PathProblem } from "./paths.ts";
import { DashboardRow, dashboardStore } from "./store.ts";

/**
 * Workspace Dashboards (GLOSSARY.md, docs/adr/0001 and 0002): a page of a Frappe site that
 * a Workspace keeps next to its chats. Each uses one OAuth Connector of the Workspace, and
 * each person sees it as themselves: the frame's requests carry their own token for that
 * Connector, from their own `mcp_connections` row (WorkspaceConnectors.authenticate signs
 * them in). Ponder keeps no other sign-in for it.
 *
 * Who can do what is the Workspace's (Workspaces.ts): everyone who can ask sees and opens
 * its Dashboards, editors add, change and remove them. A Workspace the person can't use is
 * WorkspaceNotFound. Changes to a Dashboard of a Workspace open to everyone go to the admin
 * activity log, with its title and Connector, never its path.
 *
 * Without PONDER_EMBED_HOST there are no Dashboards: every read is empty, and every route 404s.
 *
 * A launch (POST .../launch) checks the person's token with the Frappe site, then gives a
 * token that the frame's first address carries to the embed host, good once for 60
 * seconds. The embed host (server/embed/) takes it with `openLaunch`, and checks the person
 * again on each request with `authorizeSession`.
 *
 * The launch keeps the id of the person's Ponder session (Better Auth's `sessions` row), and
 * the embed session holds it: each request checks that this row is still there and has not
 * ended. Signing out, an admin's "sign out everywhere" and a ban all delete the row, so they
 * end the frame at once, though Ponder can't clear the embed host's cookie (docs/adr/0002).
 */

/** No such Dashboard in the Workspace, or Dashboards are off. Routes answer 404. */
export class DashboardNotFound extends Schema.TaggedError<DashboardNotFound>()("DashboardNotFound", {}) {
	override get message() {
		return "This Dashboard was not found.";
	}
}

const PROBLEMS = {
	"connector-not-found": "Choose one of this workspace's connectors.",
	"connector-not-oauth": "A Dashboard needs a connector that signs in with OAuth, so that each person sees the site as themselves.",
	"path-invalid": "Enter a path that starts with /, or the full address of a page on the connector's site.",
	"path-off-origin": "That address is on another site. Enter a page of the connector's own site.",
	"path-too-long": "That path is too long. Use a shorter one.",
	"not-frappe": "The connector's site did not answer as a Frappe site. Check that the connector is on a Frappe site.",
	"site-unreachable": (detail: string) => `Could not reach the connector's site. ${detail}`,
} as const;
type ProblemReason = keyof typeof PROBLEMS;

/** Something the editor can fix, with a message they can read. Routes answer 400. */
export class DashboardProblem extends Schema.TaggedError<DashboardProblem>()("DashboardProblem", {
	reason: Schema.Literals(Object.keys(PROBLEMS) as [ProblemReason, ...ProblemReason[]]),
	/** describeError's sentence, for an address that could not be reached: never a URL or a server's text. */
	detail: Schema.optional(Schema.String),
}) {
	override get message() {
		const text = PROBLEMS[this.reason];
		return typeof text === "function" ? text(this.detail ?? "") : text;
	}
}

export type NewDashboard = { title: string; icon?: string | null; description: string; sharedConnectorId: string; path: string };
export type DashboardChanges = Partial<NewDashboard>;
export type DashboardError = Workspaces.WorkspaceNotFound | Workspaces.WorkspaceRefused | DashboardNotFound | DashboardProblem | SqlError;

/** What a chat turn's <dashboard> note says (workspaces/prompt.ts), all read from the database but `currentPath`. */
export type DashboardNoteContext = DashboardNote;

/** Who the embed host serves: sealed into its cookie (server/embed/session.ts), checked again on each request. */
export type EmbedSession = {
	userId: string;
	workspaceId: string;
	dashboardId: string;
	sharedConnectorId: string;
	frappeOrigin: string;
	/** The Ponder page's origin that launched it: the only one that may frame it, and that its messages go to. */
	parentOrigin: string;
	/** The id of the Ponder session (Better Auth's `sessions` row) that launched it: the frame lives only as long as that session. */
	sessionId: string;
};

/** A launch token, taken: the session to start and the Frappe user, or why not. */
export type OpenedLaunch =
	| { kind: "invalid" }
	| { kind: "blocked"; reason: DashboardLaunchBlockReason; parentOrigin: string }
	| { kind: "ok"; session: EmbedSession; path: string; user: string; systemUser: boolean };

/**
 * A request to the embed host: the person's fresh token, or why not. "gone": they can no
 * longer open this Dashboard. "signed_out": the Ponder session that launched it has ended.
 */
export type SessionAccess = { kind: "ok"; accessToken: string } | { kind: "blocked"; reason: DashboardLaunchBlockReason } | { kind: "gone" } | { kind: "signed_out" };

export class Dashboards extends Context.Service<
	Dashboards,
	{
		/** PONDER_EMBED_HOST is set. */
		readonly enabled: boolean;
		/** The embed host's origin, or null when Dashboards are off. */
		readonly embedOrigin: string | null;
		/** One Dashboard, by id or slug, as the person sees it: anyone who can ask. */
		readonly get: (userId: string, workspaceId: string, idOrSlug: string) => Effect.Effect<WorkspaceDashboardView, Workspaces.WorkspaceNotFound | DashboardNotFound | SqlError>;
		/** Editors. Checks the Connector, the path and that the site answers as Frappe. */
		readonly create: (actor: Workspaces.Actor, workspaceId: string, input: NewDashboard) => Effect.Effect<WorkspaceDashboardView, DashboardError>;
		/** Editors. Keeps the slug. A new Connector or path is checked again, as on create. */
		readonly update: (actor: Workspaces.Actor, workspaceId: string, idOrSlug: string, changes: DashboardChanges) => Effect.Effect<WorkspaceDashboardView, DashboardError>;
		/** Editors. The Workspace's chats stay as they are. */
		readonly remove: (actor: Workspaces.Actor, workspaceId: string, idOrSlug: string) => Effect.Effect<void, DashboardError>;
		/** Anyone who can ask: a launch URL for the frame, or why the Dashboard can't open for them now. `sessionId`: their Ponder session's. */
		readonly launch: (
			userId: string,
			workspaceId: string,
			idOrSlug: string,
			parentOrigin: string,
			sessionId: string,
		) => Effect.Effect<DashboardLaunchResult, Workspaces.WorkspaceNotFound | DashboardNotFound | SqlError>;
		/** The <dashboard> note's facts for a chat turn in this Workspace, when the person can still ask in it and the Dashboard is in it. */
		readonly contextFor: (userId: string, workspaceId: string, input: DashboardContextInput) => Effect.Effect<Option.Option<DashboardNoteContext>, SqlError>;
		/** Takes a launch token, once, and checks the person and their token with the Frappe site. */
		readonly openLaunch: (token: string) => Effect.Effect<OpenedLaunch, SqlError>;
		/** Checks an embed session again, for one request, and gives the person's fresh token. */
		readonly authorizeSession: (session: EmbedSession) => Effect.Effect<SessionAccess, SqlError>;
	}
>()("ponder/workspaces/Dashboards") {}

const LAUNCH_SECONDS = 60;
const PROBE_TIMEOUT = "5 seconds";
const IDENTITY_TIMEOUT = "30 seconds";

const LaunchRow = Schema.Struct({
	user_id: Schema.String,
	workspace_id: Schema.String,
	dashboard_id: Schema.String,
	shared_connector_id: Schema.String,
	frappe_origin: Schema.String,
	path: Schema.String,
	parent_origin: Schema.String,
	ponder_session_id: Schema.String,
});

/** What the Frappe site says of the person's token: who they are, or why it refused. */
type Identity = { kind: "user"; user: string; systemUser: boolean } | { kind: "blocked"; reason: DashboardLaunchBlockReason };
/** `scope`: the scope the OAuth server gave the token, when it said one. */
type DashboardToken = { accessToken: string; scope?: string; siteResource?: boolean };
type Token = ({ kind: "ok" } & DashboardToken) | { kind: "blocked"; reason: DashboardLaunchBlockReason };

export const hashLaunchToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** The sentence a blocked launch says, with the Connector's name. */
export function blockedMessage(reason: DashboardLaunchBlockReason, connectorName: string, brandName = Branding.DEFAULT_BRAND_NAME) {
	switch (reason) {
		case "not_connected":
			return `Connect ${connectorName} first, from this workspace's connectors, to see this Dashboard.`;
		case "disabled":
			return `You turned ${connectorName} off. Turn it on in this workspace's connectors to see this Dashboard.`;
		case "needs_sign_in":
			return brandName === Branding.DEFAULT_BRAND_NAME ? DASHBOARD_SIGN_IN_MESSAGE : dashboardSignInMessage(brandName);
		case "scope_restricted":
			return restrictedDashboardMessage(connectorName);
		case "error":
		case "connected":
			return `${connectorName} could not be reached. Try again.`;
	}
}

const make = Effect.gen(function* () {
	const sql = yield* PgClient.PgClient;
	const config = yield* PonderConfig.PonderConfig;
	const workspaces = yield* Workspaces.Workspaces;
	const store = yield* ConnectorStore.ConnectorStore;
	const sharedStore = yield* SharedConnectorStore.SharedConnectorStore;
	const clients = yield* McpClients.McpClients;
	const guard = yield* NetGuard.NetGuard;
	const events = yield* AdminEvents.AdminEvents;
	const rows = dashboardStore(sql);
	const enabled = Option.isSome(config.embedHost);
	const embedOrigin = Option.match(config.embedHost, { onNone: () => null, onSome: embedOriginOf });

	const whenOn = enabled ? Effect.void : Effect.fail(new DashboardNotFound());

	const found = Effect.fnUntraced(function* (workspaceId: string, idOrSlug: string) {
		const row = yield* rows.find(workspaceId, idOrSlug);
		return row ?? (yield* new DashboardNotFound());
	});

	const viewOf = Effect.fnUntraced(function* (userId: string, workspaceId: string, dashboardId: string) {
		const view = (yield* rows.views(workspaceId, userId)).find((each) => each.id === dashboardId);
		return view ?? (yield* new DashboardNotFound());
	});

	/** One of the Workspace's own Connectors, signing in with OAuth. */
	const oauthConnector = Effect.fnUntraced(function* (workspaceId: string, connectorId: string) {
		const connector = yield* sharedStore.get(workspaceScope(workspaceId), connectorId);
		if (Option.isNone(connector)) return yield* new DashboardProblem({ reason: "connector-not-found" });
		if (connector.value.auth !== "oauth") return yield* new DashboardProblem({ reason: "connector-not-oauth" });
		return connector.value;
	});

	const pathOn = (input: string, connector: SharedConnector) => {
		const checked = dashboardPath(input, frappeOriginOf(connector.url));
		return "path" in checked ? Effect.succeed(checked.path) : Effect.fail(new DashboardProblem({ reason: checked.problem satisfies PathProblem }));
	};

	/** GET <site>/api/method/ping, through the net guard: a Frappe site answers 200 {"message": "pong"}. */
	const probeFrappe = Effect.fn("Dashboards.probeFrappe")(function* (origin: string) {
		const answer = yield* Effect.tryPromise({
			try: (signal) =>
				withPeer("mcp", async () => {
					const response = await guard.fetch(`${origin}/api/method/ping`, { headers: { accept: "application/json" }, redirect: "manual", signal });
					if (response.status !== 200) {
						await response.body?.cancel();
						return false;
					}
					const body: unknown = await response.json().catch(() => null);
					return Predicate.hasProperty(body, "message") && body.message === "pong";
				}),
			catch: (error) => error,
		}).pipe(Effect.timeout(PROBE_TIMEOUT), Effect.result);
		if (Result.isFailure(answer)) return yield* new DashboardProblem({ reason: "site-unreachable", detail: describeError(answer.failure) });
		if (!answer.success) return yield* new DashboardProblem({ reason: "not-frappe" });
	});

	/** A GET to the Frappe site with the person's token, through the net guard. */
	const frappeGet = (origin: string, path: string, accessToken: string, signal: AbortSignal) =>
		withPeer("mcp", () => guard.fetch(`${origin}${path}`, { headers: { accept: "application/json", authorization: `Bearer ${accessToken}` }, redirect: "manual", signal }));

	/**
	 * Who the token is on the Frappe site (frappe.auth.get_logged_user), and whether they are
	 * a System User, for the `user_id` and `system_user` cookies that Frappe's own pages read.
	 * A 401 or 403 is "scope_restricted" when the token's scope is the reason (`scope="mcp"`):
	 * the OAuth server gave the token the scope "mcp", or Frappe's answer names it. Stock Frappe
	 * refuses such a token with a bare 401 (`{"exc_type":"AuthenticationError"}`), so the token's
	 * own scope is the surer sign. An older MCP-only registration can be replaced on sign-in
	 * when Frappe offers a site-wide resource for this Dashboard.
	 *
	 * Anyone but a Website User is a System User here, as Frappe's own desk.py checks: a System
	 * User without the role to read User gets a 403 from `get_value`, and still uses Desk.
	 * Nothing the site says is kept or logged.
	 */
	const identity = Effect.fn("Dashboards.identity")(function* (connector: SharedConnector, { accessToken, scope, siteResource }: DashboardToken) {
		const origin = frappeOriginOf(connector.url);
		const answer = yield* Effect.tryPromise({
			try: async (signal): Promise<Identity> => {
				const response = await frappeGet(origin, "/api/method/frappe.auth.get_logged_user", accessToken, signal);
				if (response.status === 401 || response.status === 403) {
					const text = (await response.text().catch(() => "")).slice(0, 4_000);
					const scoped = (scope?.split(/\s+/) ?? []).includes("mcp") || /\bscope\b[\s:="'“]+mcp\b/i.test(text);
					return { kind: "blocked", reason: scoped ? "scope_restricted" : "needs_sign_in" };
				}
				if (response.status !== 200) {
					await response.body?.cancel();
					return { kind: "blocked", reason: "error" };
				}
				const body: unknown = await response.json().catch(() => null);
				const user = Predicate.hasProperty(body, "message") && typeof body.message === "string" ? body.message : "";
				if (!user || user === "Guest") return { kind: "blocked", reason: "needs_sign_in" };
				const filters = encodeURIComponent(JSON.stringify({ name: user }));
				const type = await frappeGet(origin, `/api/method/frappe.client.get_value?doctype=User&fieldname=user_type&filters=${filters}`, accessToken, signal)
					.then(async (answer) => (answer.status === 200 ? ((await answer.json().catch(() => null)) as unknown) : (await answer.body?.cancel(), null)))
					.catch(() => null);
				const userType = Predicate.hasProperty(type, "message") && Predicate.hasProperty(type.message, "user_type") ? type.message.user_type : undefined;
				return { kind: "user", user, systemUser: userType !== "Website User" };
			},
			catch: (error) => error,
		}).pipe(Effect.timeout(IDENTITY_TIMEOUT), Effect.result);
		if (Result.isFailure(answer)) {
			yield* Effect.logWarning("dashboards: the Frappe site did not answer who the person is:", describeError(answer.failure));
			return { kind: "blocked", reason: "error" } satisfies Identity;
		}
		const result = answer.success;
		if (result.kind === "blocked" && result.reason === "scope_restricted" && !siteResource && (yield* offersFrappeSiteSignIn(connector.url, guard.fetch))) {
			return { kind: "blocked", reason: "needs_sign_in" } satisfies Identity;
		}
		return result;
	});

	/**
	 * The person's fresh token for the Connector, from their own connection: refreshed when
	 * it is about to expire, one refresh at a time (McpClients.targetFor, ConnectorOAuth).
	 */
	const tokenFor = Effect.fnUntraced(function* (userId: string, connector: SharedConnector) {
		if (connector.auth !== "oauth") return { kind: "blocked", reason: "error" } satisfies Token;
		const connection = yield* store.getSharedConnection(userId, connector.id);
		if (Option.isNone(connection)) return { kind: "blocked", reason: "not_connected" } satisfies Token;
		if (!connection.value.enabled) return { kind: "blocked", reason: "disabled" } satisfies Token;
		if (connection.value.status === "needs_sign_in") return { kind: "blocked", reason: "needs_sign_in" } satisfies Token;
		if (frappeOriginOf(connection.value.url) !== frappeOriginOf(connector.url)) return { kind: "blocked", reason: "error" } satisfies Token;
		const target = yield* clients.targetFor(connection.value).pipe(
			Effect.map((target) => {
				const tokens = target.oauth?.tokens();
				if (!tokens?.access_token) return Option.none<DashboardToken>();
				return Option.some<DashboardToken>({ accessToken: tokens.access_token, scope: tokens.scope, siteResource: target.oauth?.credentials.frappeSiteResource });
			}),
			Effect.catchTags({
				NeedsSignIn: () => Effect.succeed(Option.none<DashboardToken>()),
				ConnectorProblem: () => Effect.fail("error" as const),
				ConnectorFailed: () => Effect.fail("error" as const),
			}),
			Effect.result,
		);
		if (Result.isFailure(target)) return { kind: "blocked", reason: "error" } satisfies Token;
		if (Option.isNone(target.success)) return { kind: "blocked", reason: "needs_sign_in" } satisfies Token;
		return { kind: "ok", ...target.success.value } satisfies Token;
	});

	/** A Workspace open to everyone is organisation content: its Dashboards' changes go to the activity log. */
	const auditIfOpen = Effect.fnUntraced(function* (
		actor: Workspaces.Actor,
		workspaceId: string,
		action: "add-workspace-dashboard" | "update-workspace-dashboard" | "remove-workspace-dashboard",
		before: Record<string, unknown> | null,
		after: Record<string, unknown> | null,
	) {
		const [row] = yield* sql<{ org_access: string }>`select org_access from workspaces where id = ${workspaceId}`;
		if (row?.org_access && row.org_access !== "none") yield* events.record({ actor, action, before, after });
	});

	/** What the log keeps of a Dashboard: its title and Connector. Never its path, which can name a record. */
	const auditFields = Effect.fnUntraced(function* (row: Pick<DashboardRow, "id" | "workspace_id" | "title" | "shared_connector_id">) {
		const connector = yield* sharedStore.getById(row.shared_connector_id);
		return {
			workspace: row.workspace_id,
			dashboard: row.id,
			title: row.title,
			connector: row.shared_connector_id,
			connectorName: Option.match(connector, { onNone: () => null, onSome: (each) => each.name }),
		};
	});

	/** The Connector, locked for the transaction: a removal waits for it, or it finds the Connector gone. */
	const holdConnector = Effect.fnUntraced(function* (workspaceId: string, connectorId: string) {
		const held = yield* sql`select id from shared_connectors where id = ${connectorId} and workspace_id = ${workspaceId} for key share`;
		if (held.length === 0) return yield* new DashboardProblem({ reason: "connector-not-found" });
	});

	/** A Connector removed between the check and the write breaks the key: the editor reads that it is gone. */
	const connectorGone = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
		effect.pipe(Effect.mapError((error) => (isSqlError(error) && pgCode(error) === "23503" ? new DashboardProblem({ reason: "connector-not-found" }) : error)));

	const get = Effect.fn("Dashboards.get")(function* (userId: string, workspaceId: string, idOrSlug: string) {
		yield* whenOn;
		yield* workspaces.check(userId, workspaceId, "ask").pipe(Effect.catchTags({ WorkspaceRefused: () => Effect.fail(new Workspaces.WorkspaceNotFound({ workspaceId })) }));
		const row = yield* found(workspaceId, idOrSlug);
		return yield* viewOf(userId, workspaceId, row.id);
	});

	const create = Effect.fn("Dashboards.create")(function* (actor: Workspaces.Actor, workspaceId: string, input: NewDashboard) {
		yield* whenOn;
		yield* workspaces.check(actor.id, workspaceId, "edit");
		const connector = yield* oauthConnector(workspaceId, input.sharedConnectorId);
		const path = yield* pathOn(input.path, connector);
		yield* probeFrappe(frappeOriginOf(connector.url));
		const id = randomUUID();
		yield* sql
			.withTransaction(
				Effect.gen(function* () {
					yield* workspaces.admit(actor.id, workspaceId, "edit");
					yield* holdConnector(workspaceId, connector.id);
					yield* claimSlug(
						input.title,
						(slug) =>
							sql`
								insert into workspace_dashboards (id, workspace_id, slug, title, icon, description, shared_connector_id, path, created_by)
								values (${id}, ${workspaceId}, ${slug}, ${input.title}, ${input.icon ?? null}, ${input.description}, ${connector.id}, ${path}, ${actor.id})
								on conflict (workspace_id, slug) do nothing
								returning id`.pipe(Effect.map((inserted) => inserted.length > 0)),
						"dashboard",
					);
				}),
			)
			.pipe(connectorGone);
		yield* auditIfOpen(
			actor,
			workspaceId,
			"add-workspace-dashboard",
			null,
			yield* auditFields({ id, workspace_id: workspaceId, title: input.title, shared_connector_id: connector.id }),
		);
		return yield* viewOf(actor.id, workspaceId, id);
	});

	const update = Effect.fn("Dashboards.update")(function* (actor: Workspaces.Actor, workspaceId: string, idOrSlug: string, changes: DashboardChanges) {
		yield* whenOn;
		yield* workspaces.check(actor.id, workspaceId, "edit");
		const existing = yield* found(workspaceId, idOrSlug);
		const connectorId = changes.sharedConnectorId ?? existing.shared_connector_id;
		const recheck = connectorId !== existing.shared_connector_id || changes.path !== undefined;
		let path: string | undefined;
		if (recheck) {
			const connector = yield* oauthConnector(workspaceId, connectorId);
			path = yield* pathOn(changes.path ?? existing.path, connector);
			yield* probeFrappe(frappeOriginOf(connector.url));
		}
		const { before, after } = yield* sql
			.withTransaction(
				Effect.gen(function* () {
					yield* workspaces.admit(actor.id, workspaceId, "edit");
					if (recheck) yield* holdConnector(workspaceId, connectorId);
					const [before] = yield* sql`
						select id, workspace_id, slug, title, icon, description, shared_connector_id, path, created_at, updated_at from workspace_dashboards
						where id = ${existing.id} and workspace_id = ${workspaceId} for no key update`.pipe(decodeRows(DashboardRow));
					if (!before) return yield* Effect.fail(new DashboardNotFound());
					const fields = Object.fromEntries(
						Object.entries({ title: changes.title, icon: changes.icon, description: changes.description, shared_connector_id: recheck ? connectorId : undefined, path }).filter(
							([, value]) => value !== undefined,
						),
					);
					const assignments = Object.keys(fields).length > 0 ? sql`${sql.update(fields)}, updated_at = now()` : sql`updated_at = now()`;
					yield* sql`update workspace_dashboards set ${assignments} where id = ${existing.id}`;
					const [after] = yield* sql`
						select id, workspace_id, slug, title, icon, description, shared_connector_id, path, created_at, updated_at from workspace_dashboards
						where id = ${existing.id}`.pipe(decodeRows(DashboardRow));
					return { before, after: after! };
				}),
			)
			.pipe(connectorGone);
		yield* auditIfOpen(actor, workspaceId, "update-workspace-dashboard", yield* auditFields(before), {
			...(yield* auditFields(after)),
			pathChanged: before.path !== after.path,
			descriptionChanged: before.description !== after.description,
		});
		return yield* viewOf(actor.id, workspaceId, existing.id);
	});

	const remove = Effect.fn("Dashboards.remove")(function* (actor: Workspaces.Actor, workspaceId: string, idOrSlug: string) {
		yield* whenOn;
		yield* workspaces.check(actor.id, workspaceId, "edit");
		const existing = yield* found(workspaceId, idOrSlug);
		const removed = yield* sql.withTransaction(
			Effect.gen(function* () {
				yield* workspaces.admit(actor.id, workspaceId, "edit");
				const [row] = yield* sql`
					delete from workspace_dashboards where id = ${existing.id} and workspace_id = ${workspaceId}
					returning id, workspace_id, slug, title, icon, description, shared_connector_id, path, created_at, updated_at`.pipe(decodeRows(DashboardRow));
				return row ?? (yield* new DashboardNotFound());
			}),
		);
		yield* auditIfOpen(actor, workspaceId, "remove-workspace-dashboard", yield* auditFields(removed), null);
	});

	const launch = Effect.fn("Dashboards.launch")(function* (userId: string, workspaceId: string, idOrSlug: string, parentOrigin: string, sessionId: string) {
		yield* whenOn;
		yield* workspaces.check(userId, workspaceId, "ask").pipe(Effect.catchTags({ WorkspaceRefused: () => Effect.fail(new Workspaces.WorkspaceNotFound({ workspaceId })) }));
		const row = yield* found(workspaceId, idOrSlug);
		const connector = yield* sharedStore.get(workspaceScope(workspaceId), row.shared_connector_id);
		if (Option.isNone(connector)) return yield* new DashboardNotFound();
		const brand = Branding.shortAppName(yield* Branding.currentAppName);
		const blocked = (reason: DashboardLaunchBlockReason): DashboardLaunchResult => ({ ok: false, reason, message: blockedMessage(reason, connector.value.name, brand) });
		const token = yield* tokenFor(userId, connector.value);
		if (token.kind === "blocked") return blocked(token.reason);
		const frappeOrigin = frappeOriginOf(connector.value.url);
		const who = yield* identity(connector.value, token);
		if (who.kind === "blocked") return blocked(who.reason);
		const raw = randomBytes(32).toString("base64url");
		yield* sql.withTransaction(
			Effect.gen(function* () {
				// Launches that nobody took: they are good for a minute only.
				yield* sql`delete from dashboard_embed_launches where expires_at < now() - interval '1 minute'`;
				yield* sql`
					insert into dashboard_embed_launches (token_hash, user_id, workspace_id, dashboard_id, shared_connector_id, frappe_origin, path, parent_origin, ponder_session_id, expires_at)
					values (${hashLaunchToken(raw)}, ${userId}, ${workspaceId}, ${row.id}, ${row.shared_connector_id}, ${frappeOrigin}, ${row.path}, ${parentOrigin}, ${sessionId},
						now() + make_interval(secs => ${LAUNCH_SECONDS}))`;
			}),
		);
		return { ok: true, launchUrl: `${embedOrigin}/_ponder/launch?token=${raw}`, frappeOrigin, embedOrigin: embedOrigin! } satisfies DashboardLaunchResult;
	});

	const contextFor = Effect.fn("Dashboards.contextFor")(function* (userId: string, workspaceId: string, input: DashboardContextInput) {
		if (!enabled) return Option.none<DashboardNoteContext>();
		if (!atLeast(yield* workspaces.accessOf(userId, workspaceId), "ask")) return Option.none<DashboardNoteContext>();
		const row = yield* rows.find(workspaceId, input.dashboardId);
		if (!row) return Option.none<DashboardNoteContext>();
		const connector = yield* sharedStore.getById(row.shared_connector_id);
		if (Option.isNone(connector)) return Option.none<DashboardNoteContext>();
		const connection = yield* store.getSharedConnection(userId, row.shared_connector_id);
		const now = currentPath(input.currentPath);
		return Option.some<DashboardNoteContext>({
			title: row.title,
			description: row.description,
			connectorName: connector.value.name,
			connectorSlug: Option.match(connection, { onNone: () => null, onSome: (each) => each.slug }),
			path: row.path,
			...(now !== undefined && { currentPath: now }),
		});
	});

	/**
	 * The Ponder session that launched the frame is still there, is the person's, and has not
	 * ended. Read from Better Auth's `sessions` table each time, never from a cache
	 * (auth/session-cache.ts), so a sign-out ends the frame on its next request.
	 */
	const signedIn = Effect.fnUntraced(function* (session: Pick<EmbedSession, "userId" | "sessionId">) {
		if (!session.sessionId) return false;
		const live = yield* sql`select 1 from sessions where id = ${session.sessionId} and "userId" = ${session.userId} and "expiresAt" > now()`;
		return live.length > 0;
	});

	/**
	 * The person may still open the Dashboard of this session: their account is active, they
	 * can ask in its Workspace, it is still there on the same Connector, on the same site.
	 */
	const stillOpen = Effect.fnUntraced(function* (session: Omit<EmbedSession, "parentOrigin" | "sessionId">) {
		const active = yield* sql`select id from users where id = ${session.userId} and banned is not true`;
		if (active.length === 0) return Option.none<SharedConnector>();
		if (!atLeast(yield* workspaces.accessOf(session.userId, session.workspaceId), "ask")) return Option.none<SharedConnector>();
		const row = yield* rows.find(session.workspaceId, session.dashboardId);
		if (!row || row.id !== session.dashboardId || row.shared_connector_id !== session.sharedConnectorId) return Option.none<SharedConnector>();
		const connector = yield* sharedStore.get(workspaceScope(session.workspaceId), row.shared_connector_id);
		if (Option.isNone(connector) || frappeOriginOf(connector.value.url) !== session.frappeOrigin) return Option.none<SharedConnector>();
		return connector;
	});

	const openLaunch = Effect.fn("Dashboards.openLaunch")(function* (token: string) {
		if (!enabled || !token) return { kind: "invalid" } satisfies OpenedLaunch;
		// Taken in one statement: a second request with the same token finds nothing.
		const [launched] = yield* sql`
			delete from dashboard_embed_launches where token_hash = ${hashLaunchToken(token)} and expires_at > now()
			returning user_id, workspace_id, dashboard_id, shared_connector_id, frappe_origin, path, parent_origin, ponder_session_id`.pipe(decodeRows(LaunchRow));
		if (!launched) return { kind: "invalid" } satisfies OpenedLaunch;
		const session: EmbedSession = {
			userId: launched.user_id,
			workspaceId: launched.workspace_id,
			dashboardId: launched.dashboard_id,
			sharedConnectorId: launched.shared_connector_id,
			frappeOrigin: launched.frappe_origin,
			parentOrigin: launched.parent_origin,
			sessionId: launched.ponder_session_id,
		};
		if (!(yield* signedIn(session))) return { kind: "invalid" } satisfies OpenedLaunch;
		const connector = yield* stillOpen(session);
		if (Option.isNone(connector)) return { kind: "invalid" } satisfies OpenedLaunch;
		const fresh = yield* tokenFor(session.userId, connector.value);
		if (fresh.kind === "blocked") return { kind: "blocked", reason: fresh.reason, parentOrigin: session.parentOrigin } satisfies OpenedLaunch;
		const who = yield* identity(connector.value, fresh);
		if (who.kind === "blocked") return { kind: "blocked", reason: who.reason, parentOrigin: session.parentOrigin } satisfies OpenedLaunch;
		return { kind: "ok", session, path: launched.path, user: who.user, systemUser: who.systemUser } satisfies OpenedLaunch;
	});

	const authorizeSession = Effect.fn("Dashboards.authorizeSession")(function* (session: EmbedSession) {
		if (!enabled) return { kind: "gone" } satisfies SessionAccess;
		if (!(yield* signedIn(session))) return { kind: "signed_out" } satisfies SessionAccess;
		const connector = yield* stillOpen(session);
		if (Option.isNone(connector)) return { kind: "gone" } satisfies SessionAccess;
		return yield* tokenFor(session.userId, connector.value);
	});

	return Dashboards.of({ enabled, embedOrigin, get, create, update, remove, launch, contextFor, openLaunch, authorizeSession });
});

export const layer = Layer.effect(Dashboards, make);
