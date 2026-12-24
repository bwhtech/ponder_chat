import { Client, SSEClientTransport, StreamableHTTPClientTransport, type CallToolResult } from "@modelcontextprotocol/client";
import { SKILLS_EXTENSION_ID, SkillsClient, SkillVerificationError, type SkillFile } from "@modelcontextprotocol/client/ext/skills";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Hash from "effect/Hash";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as RcMap from "effect/RcMap";
import type * as Scope from "effect/Scope";
import type { SqlError } from "effect/sql/SqlError";
import * as NetGuard from "../net/NetGuard.ts";
import { withPeer } from "../tracing/http.ts";
import * as ConnectorOAuth from "./ConnectorOAuth.ts";
import { guardedAuthFetch } from "./ConnectorOAuth.ts";
import * as ConnectorStore from "./ConnectorStore.ts";
import type { Connection, Credentials, ServerInfo, SkillInfo, ToolInfo, Transport } from "./ConnectorStore.ts";
import { ConnectorFailed, ConnectorProblem, describeError, isUnauthorized, NeedsSignIn, sdkFailure } from "./errors.ts";
import { listedIcons } from "./icon.ts";
import * as SharedConnectorStore from "./SharedConnectorStore.ts";
import { MAX_SKILLS, toSkillInfo } from "./skills.ts";
import { toToolInfo } from "./tools.ts";

/**
 * MCP clients. With ConnectorOAuth.ts, the only code that uses @modelcontextprotocol/client.
 * Every request goes through the guarded fetch (net/NetGuard.ts), so a server can't reach a
 * private network, and transports refuse redirects.
 *
 * A client is a resource: opened in a Scope and closed with it (Effect.acquireRelease).
 * The timeouts are Effect's: interrupting a request aborts it, through the signal the SDK takes.
 */
const CONNECT_TIMEOUT = Duration.seconds(15);
const CLOSE_TIMEOUT = Duration.seconds(5);
const LIST_TIMEOUT = Duration.seconds(20);
const SKILL_TIMEOUT = Duration.seconds(20);
const CALL_TIMEOUT = Duration.seconds(60);
const IDLE = Duration.minutes(2);
const MAX_TOOLS = 200;
const MAX_PAGES = 20;

export type Target = { url: string; transport: Transport; headers?: Record<string, string>; oauth?: ConnectorOAuth.OAuthProvider };

/** The part of an MCP client that Ponder uses. A test gives a fake one in place of a real server. */
export type McpSession = {
	readonly serverInfo: ServerInfo;
	readonly icons: string[];
	readonly listTools: (signal: AbortSignal) => Promise<ToolInfo[]>;
	readonly listSkills: (signal: AbortSignal) => Promise<SkillInfo[]>;
	readonly getSkill: (uri: string, signal: AbortSignal) => Promise<SkillInfo>;
	readonly readSkill: (skill: SkillInfo, file: string | undefined, signal: AbortSignal) => Promise<SkillFile>;
	readonly callTool: (tool: string, input: Record<string, unknown>, signal: AbortSignal) => Promise<CallToolResult>;
	readonly close: () => Promise<void>;
};

/** `icons`: the icon addresses the server lists (icon.ts), for fetchIcon. */
export type Listed = { tools: ToolInfo[]; skills: SkillInfo[]; serverInfo: ServerInfo; icons: string[] };

export type ReadSkillResult = { skill: SkillInfo; file: SkillFile };

type OpenError = ConnectorFailed | ConnectorProblem | NeedsSignIn;

/**
 * The way to an MCP server: @modelcontextprotocol/client, on the guarded fetch. A test gives
 * a fake one, in place of a real server.
 */
export class McpTransport extends Context.Service<
	McpTransport,
	{
		/** Connects and initializes a client. Aborting the signal stops it. */
		readonly connect: (target: Target, signal: AbortSignal) => Promise<McpSession>;
	}
>()("ponder/mcp/McpTransport") {}

export const transportLayer = Layer.effect(
	McpTransport,
	Effect.gen(function* () {
		const guard = yield* NetGuard.NetGuard;
		// The SDK reports errors it does not throw through a callback: logged on the runtime's logger.
		const log = Effect.runForkWith(yield* Effect.context<never>());
		return McpTransport.of({
			connect: async (target, signal) => {
				const fetchFn = target.oauth ? guardedAuthFetch(guard) : guard.fetch;
				const requestInit: RequestInit = { ...(target.headers && { headers: target.headers }), redirect: "error" };
				const url = new URL(target.url);
				const transport =
					target.transport === "sse"
						? new SSEClientTransport(url, { fetch: fetchFn, requestInit, authProvider: target.oauth })
						: new StreamableHTTPClientTransport(url, { fetch: fetchFn, requestInit, authProvider: target.oauth });
				const client = new Client(
					{ name: "Ponder Chat", version: "1.0.0" },
					{
						capabilities: { extensions: { [SKILLS_EXTENSION_ID]: {} } },
						versionNegotiation: { mode: "auto" },
						listMaxPages: MAX_PAGES,
						logger: {},
					},
				);
				client.onerror = (error) => {
					if (!/\b401\b|Unauthorized/i.test(String(error))) log(Effect.logWarning(`connectors: ${url.host}: ${describeError(error)}`));
				};
				await client.connect(transport, { signal });
				const skills = new SkillsClient(client, { skipInvalid: true });
				const info = client.getServerVersion();
				const serverInfo: ServerInfo = {
					name: info?.name,
					title: info?.title,
					version: info?.version,
					instructions: client.getInstructions()?.slice(0, 4_000),
				};
				const icons = listedIcons(info?.icons);
				return {
					serverInfo,
					icons,
					listTools: async (listSignal) => (await client.listTools(undefined, { signal: listSignal })).tools.slice(0, MAX_TOOLS).map(toToolInfo),
					listSkills: async (listSignal) => {
						if (!skills.supported) return [];
						const listed = await skills.list(undefined, { signal: listSignal });
						if (listed.invalid.length) log(Effect.logWarning(`connectors: ${url.host}: skipped ${listed.invalid.length} invalid MCP skills`));
						return listed.skills.slice(0, MAX_SKILLS).map(toSkillInfo);
					},
					getSkill: async (uri, getSignal) => toSkillInfo((await skills.get(uri, { signal: getSignal })).skill),
					readSkill: (skill, file, readSignal) => skills.read(skill, file, { signal: readSignal }),
					callTool: (name, args, callSignal) => client.callTool({ name, arguments: args }, { signal: callSignal }),
					close: () => client.close(),
				};
			},
		});
	}),
);

/**
 * A key of the pool: the connection, and how many times its client was taken out. A client
 * taken out (after an error, a new sign-in, new headers) keeps its old key, so a late error
 * on it can't take out the newer client. The connection is what a new client opens with;
 * it is not part of the key.
 */
class ClientKey implements Equal.Equal {
	constructor(
		readonly id: string,
		readonly generation: number,
		readonly connection?: Connection,
	) {}

	[Equal.symbol](that: Equal.Equal): boolean {
		return that instanceof ClientKey && that.id === this.id && that.generation === this.generation;
	}

	[Hash.symbol](): number {
		return Hash.string(`${this.id}:${this.generation}`);
	}
}

export class McpClients extends Context.Service<
	McpClients,
	{
		/** A client for the target, open until the scope closes. */
		readonly open: (target: Target) => Effect.Effect<McpSession, OpenError, Scope.Scope>;
		/** The server's tools and skills as plain data, every page of them, and what it says about itself. */
		readonly listTools: (client: McpSession) => Effect.Effect<Listed, OpenError>;
		/** Connects once, lists the tools and skills, and closes: for a new connector, a new key, and Refresh. */
		readonly inspect: (target: Target) => Effect.Effect<Listed, OpenError>;
		/** The target for a saved connection, with a token refreshed when it is about to expire. */
		readonly targetFor: (connection: Connection) => Effect.Effect<Target, OpenError | SqlError>;
		/**
		 * Calls the tool on the connection's pooled client. One client for each connection is
		 * kept for 2 minutes after its last use, so a reply with several calls connects once.
		 * A client is never closed while a call uses it. After any error the client leaves the
		 * pool, and the next call connects again. A refused sign-in marks the connection
		 * "needs_sign_in" and fails with NeedsSignIn.
		 */
		readonly call: (connection: Connection, tool: string, input: Record<string, unknown>) => Effect.Effect<CallToolResult, OpenError | SqlError>;
		/**
		 * Lazily reads and verifies one file of a skill (SKILL.md when `file` is omitted) on the
		 * pooled client. On a verification mismatch (stale manifest), refreshes that skill once
		 * via skills/get, saves the fresh manifest, and retries verification.
		 */
		readonly readSkill: (connection: Connection, skill: SkillInfo, file?: string) => Effect.Effect<ReadSkillResult, OpenError | SqlError>;
		/**
		 * Takes the connection's client out of the pool: after a new sign-in, new headers, or
		 * removal. It closes now, or when the calls using it end.
		 */
		readonly forget: (id: string) => Effect.Effect<void>;
		/** Subscribes to connection invalidations (forget or auth refusal), used by the Dashboard embed cache. */
		readonly onForget?: (listener: (connectionId: string) => void) => () => void;
	}
>()("ponder/mcp/McpClients") {}

const make = Effect.gen(function* () {
	const transport = yield* McpTransport;
	const store = yield* ConnectorStore.ConnectorStore;
	const sharedStore = yield* Effect.serviceOption(SharedConnectorStore.SharedConnectorStore);
	const oauth = yield* ConnectorOAuth.ConnectorOAuth;

	/** One request to the server, within `limit`. Its HTTP requests are marked as MCP, and their host left out (tracing/http.ts). */
	const request = <A>(operation: ConnectorFailed["operation"], send: (signal: AbortSignal) => Promise<A>, limit: Duration.Duration) =>
		Effect.tryPromise({ try: (signal) => withPeer("mcp", () => send(signal)), catch: sdkFailure(operation) }).pipe(
			Effect.timeout(limit),
			Effect.catchTags({ TimeoutError: (cause) => Effect.fail(new ConnectorFailed({ operation, cause })) }),
		);

	const open = (target: Target) =>
		Effect.acquireRelease(
			request("connect", (signal) => transport.connect(target, signal), CONNECT_TIMEOUT),
			// The SDK's close() can send a DELETE with no signal. A server that stalls it holds
			// up the step or the removal for CLOSE_TIMEOUT at most; the release is
			// uninterruptible, so the wait itself is made interruptible for the timeout.
			(client) => Effect.tryPromise(() => client.close()).pipe(Effect.interruptible, Effect.timeout(CLOSE_TIMEOUT), Effect.ignore),
			// The connection can be stopped while it opens: its timeout, or the caller.
			{ interruptible: true },
		);

	const listTools = Effect.fn("McpClients.listTools")(function* (client: McpSession) {
		const tools = yield* request("list", (signal) => client.listTools(signal), LIST_TIMEOUT);
		// A server with broken skills still connects for its tools; auth failures still fail inspect.
		const skills = yield* request("list", (signal) => client.listSkills(signal), LIST_TIMEOUT).pipe(
			Effect.catchIf(
				(error) => !isUnauthorized(error),
				(error) => Effect.as(Effect.logWarning(`connectors: skills/list failed: ${describeError(error)}`), [] as SkillInfo[]),
			),
		);
		return {
			tools: tools.slice(0, MAX_TOOLS),
			skills: skills.slice(0, MAX_SKILLS),
			serverInfo: client.serverInfo,
			icons: client.icons,
		};
	});

	const inspect = Effect.fn("McpClients.inspect")(function* (target: Target) {
		return yield* Effect.scoped(Effect.flatMap(open(target), listTools));
	});

	const targetFor = Effect.fn("McpClients.targetFor")(function* (connection: Connection) {
		const saved = yield* store.readCredentials(connection).pipe(
			Effect.catchTags({
				UnreadableSecret: () =>
					store
						.setStatus(connection.id, "needs_sign_in", "Ponder can't read this connector's sign-in any more. Sign in again.")
						.pipe(Effect.andThen(Effect.fail(new NeedsSignIn({ reason: "unreadable" })))),
			}),
		);
		let resolved: Credentials = saved;
		if (connection.sharedConnectorId && Option.isSome(sharedStore)) {
			const template = yield* sharedStore.value.getById(connection.sharedConnectorId);
			if (Option.isNone(template)) return yield* new ConnectorProblem({ reason: "not-found" });
			const sharedCreds = yield* sharedStore.value.readCredentials(template.value).pipe(
				Effect.catchTags({
					UnreadableSecret: () => Effect.fail(new ConnectorProblem({ reason: "app-secret-unreadable" })),
				}),
			);
			const headers = template.value.auth === "headers" ? saved.headers : sharedCreds.headers;
			const clientPatch = sharedCreds.client
				? { client: sharedCreds.client, clientIsDynamic: false }
				: saved.clientIsDynamic && saved.client
					? { client: saved.client, clientIsDynamic: true }
					: { client: undefined, clientIsDynamic: undefined };
			resolved = {
				...saved,
				headers,
				...clientPatch,
			};
		}
		const credentials = yield* oauth
			.freshCredentials(connection, resolved)
			.pipe(
				Effect.catchTags({ NeedsSignIn: (error) => store.setStatus(connection.id, "needs_sign_in", "The sign-in ended. Sign in again.").pipe(Effect.andThen(Effect.fail(error))) }),
			);
		return {
			url: connection.url,
			transport: connection.transport,
			headers: credentials.headers,
			oauth: connection.auth === "oauth" ? oauth.background(connection, credentials) : undefined,
		} satisfies Target;
	});

	// The pool: closed with the service, which closes every client in it.
	const pool = yield* RcMap.make({
		lookup: (key: ClientKey) => Effect.flatMap(targetFor(key.connection!), open),
		idleTimeToLive: IDLE,
	});
	// When the runtime closes (SIGTERM), every client closes at the same time: the pool's own
	// finalizer closes them one after another, CLOSE_TIMEOUT each, which a few stalled servers
	// would stretch past the stop's 10-second deadline. Added after the pool, so it runs first.
	yield* Effect.addFinalizer(() =>
		RcMap.keys(pool).pipe(Effect.flatMap((keys) => Effect.forEach(keys, (key) => RcMap.invalidate(pool, key), { concurrency: "unbounded", discard: true }))),
	);
	const generations = new Map<string, number>();
	const forgetListeners = new Set<(connectionId: string) => void>();
	const notifyForget = (id: string) => {
		for (const listener of forgetListeners) listener(id);
	};
	const keyFor = (id: string, connection?: Connection) => new ClientKey(id, generations.get(id) ?? 0, connection);

	/** Takes this client out of the pool. A newer client of the same connection stays. */
	const retire = (key: ClientKey) =>
		Effect.suspend(() => {
			if ((generations.get(key.id) ?? 0) === key.generation) generations.set(key.id, key.generation + 1);
			return RcMap.invalidate(pool, key);
		});

	const forget = (id: string) =>
		Effect.suspend(() => {
			notifyForget(id);
			return retire(keyFor(id));
		});

	/** The server refused the sign-in or the key: saved as the connection's status. */
	const refused = (connection: Connection): Effect.Effect<never, NeedsSignIn | ConnectorProblem | SqlError> => {
		notifyForget(connection.id);
		if (connection.auth === "oauth")
			return store.setStatus(connection.id, "needs_sign_in", "The server refused the sign-in. Sign in again.").pipe(Effect.andThen(Effect.fail(new NeedsSignIn())));
		const reason = connection.auth === "headers" ? "key-refused" : "asks-sign-in";
		const problem = new ConnectorProblem({ reason });
		return store.setStatus(connection.id, "error", problem.message).pipe(Effect.andThen(Effect.fail(problem)));
	};

	const call = Effect.fn("McpClients.call")(function* (connection: Connection, tool: string, input: Record<string, unknown>) {
		const key = keyFor(connection.id, connection);
		return yield* Effect.scoped(Effect.flatMap(RcMap.get(pool, key), (client) => request("call", (signal) => client.callTool(tool, input, signal), CALL_TIMEOUT))).pipe(
			Effect.onError(() => retire(key)),
			Effect.catchIf(isUnauthorized, () => refused(connection)),
		);
	});

	const readSkill = Effect.fn("McpClients.readSkill")(function* (connection: Connection, skill: SkillInfo, file?: string) {
		const key = keyFor(connection.id, connection);
		const read = (client: McpSession) =>
			request("skill", (signal) => client.readSkill(skill, file, signal), SKILL_TIMEOUT).pipe(
				Effect.map((loaded): ReadSkillResult => ({ skill, file: loaded })),
				Effect.catchIf(
					(error) => error instanceof ConnectorFailed && SkillVerificationError.isInstance(error.cause),
					() =>
						Effect.gen(function* () {
							const fresh = yield* request("skill", (signal) => client.getSkill(skill.uri, signal), SKILL_TIMEOUT);
							yield* store.saveSkill(connection.id, fresh);
							const loaded = yield* request("skill", (signal) => client.readSkill(fresh, file, signal), SKILL_TIMEOUT);
							return { skill: fresh, file: loaded } satisfies ReadSkillResult;
						}),
				),
			);
		return yield* Effect.scoped(Effect.flatMap(RcMap.get(pool, key), read)).pipe(
			Effect.onError(() => retire(key)),
			Effect.catchIf(isUnauthorized, () => refused(connection)),
		);
	});

	const onForget = (listener: (connectionId: string) => void) => {
		forgetListeners.add(listener);
		return () => {
			forgetListeners.delete(listener);
		};
	};

	return McpClients.of({ open, listTools, inspect, targetFor, call, readSkill, forget, onForget });
});

export const layer = Layer.effect(McpClients, make);
