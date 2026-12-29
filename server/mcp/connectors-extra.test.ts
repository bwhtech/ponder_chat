/**
 * Connectors (Connectors.ts) and their OAuth (ConnectorOAuth.ts), on fakes of the store,
 * the MCP clients and the guarded fetch: the paths the integration test's real servers
 * don't take, such as headers that are refused, an app secret that can't be read, a
 * sign-in that expired, and an authorization server with no metadata. No database, no
 * network.
 */
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import { Agent } from "undici";
import * as PonderConfig from "../config.ts";
import * as NetGuard from "../net/NetGuard.ts";
import * as Secrets from "../secrets/Secrets.ts";
import * as ConnectorOAuth from "./ConnectorOAuth.ts";
import * as ConnectorStore from "./ConnectorStore.ts";
import type { Connection, Credentials, SignIn, ToolInfo } from "./ConnectorStore.ts";
import * as Connectors from "./Connectors.ts";
import { ConnectorFailed, ConnectorProblem, NeedsSignIn } from "./errors.ts";
import * as McpClients from "./McpClients.ts";

const unused = Effect.die("unused");
const quiet = Logger.layer([]);

const tool = (name: string, readOnly = true): ToolInfo => ({ name, inputSchema: { type: "object" }, readOnly, destructive: false });

const connection = (overrides: Partial<Connection> = {}): Connection => ({
	id: "c1",
	userId: "u1",
	sharedConnectorId: null,
	name: "Linear",
	slug: "linear",
	url: "https://mcp.example.com/mcp",
	transport: "http",
	auth: "none",
	status: "connected",
	enabled: true,
	headerNames: [],
	oauthClientId: null,
	expiresAt: null,
	serverInfo: { name: "linear" },
	icon: null,
	tools: [tool("search"), tool("create", false)],
	skills: [],
	toolsCheckedAt: new Date(),
	toolRules: {},
	lastError: null,
	lastUsedAt: null,
	createdAt: new Date(),
	updatedAt: new Date(),
	sealed: null,
	...overrides,
});

/** What the fakes were asked, and what they hold. */
type World = {
	connections: Connection[];
	retry: Connection[];
	duplicateUrl: boolean;
	insertFails: boolean;
	unreadable: boolean;
	signIn: Option.Option<SignIn>;
	log: unknown[][];
	inspectError?: unknown;
	updateFails?: boolean;
	/** How a tool call ends: its result, or an Effect that fails. */
	callResult?: Effect.Effect<{ content: { type: "text"; text: string }[]; isError?: boolean }, ConnectorFailed>;
	targetError?: unknown;
	urlProblem?: string;
};

const world = (overrides: Partial<World> = {}): World => ({
	connections: [],
	retry: [],
	duplicateUrl: false,
	insertFails: false,
	unreadable: false,
	signIn: Option.none(),
	log: [],
	...overrides,
});

function fakeStore(w: World) {
	const record = (...entry: unknown[]) => Effect.sync(() => void w.log.push(entry));
	const find = (id: string) => w.connections.find((each) => each.id === id);
	return ConnectorStore.ConnectorStore.of({
		migrate: unused,
		saveIcon: () => Effect.void,
		readCredentials: () => (w.unreadable ? Effect.fail(new Secrets.UnreadableSecret({ problem: "decrypt" })) : Effect.succeed<Credentials>({ headers: { "X-Old": "1" } })),
		listConnections: () => Effect.succeed(w.connections),
		connectionsForReply: () => Effect.succeed(w.connections),
		connectionsToRetry: () => Effect.succeed(w.retry),
		getConnection: (id) => Effect.succeed(Option.fromNullishOr(find(id))),
		getPersonalConnection: (id) => Effect.succeed(Option.fromNullishOr(find(id))),
		getSharedConnection: () => Effect.succeed(Option.none()),
		takenSlugs: () => Effect.succeed(new Set(["linear"])),
		hasConnectionTo: () => Effect.succeed(w.duplicateUrl),
		insertConnection: (input) =>
			Effect.map(record("insert", input.slug, input.credentials), () => {
				if (w.insertFails) return Option.none();
				const added = connection({ id: "new", name: input.name, slug: input.slug, url: input.url, auth: input.auth, tools: input.tools });
				w.connections.push(added);
				return Option.some(added);
			}),
		saveCredentials: (id, credentials, status) => record("saveCredentials", id, credentials, status),
		setStatus: (id, status, lastError) => record("setStatus", id, status, lastError),
		setLastError: (id, lastError) => record("setLastError", id, lastError),
		saveTools: (id) => record("saveTools", id),
		saveSkill: (id, skill) => record("saveSkill", id, skill.uri),
		markUsed: (id) => record("markUsed", id),
		updateConnection: (id, _userId, patch) =>
			Effect.map(record("update", id, patch), () => {
				const found = find(id);
				return found && !w.updateFails ? Option.some({ ...found, ...(patch.name && { name: patch.name }), ...(patch.toolRules && { toolRules: patch.toolRules }) }) : Option.none();
			}),
		deleteConnection: () => unused,
		deletePersonalConnection: () => unused,
		saveSignIn: (state, userId, connectionId, secret) => record("saveSignIn", connectionId, secret.redirectUrl),
		takeSignIn: () => Effect.succeed(w.signIn),
	});
}

function fakeClients(w: World) {
	return McpClients.McpClients.of({
		open: () => unused,
		listTools: () => unused,
		inspect: (target) =>
			Effect.suspend(() => {
				w.log.push(["inspect", target.url, target.headers, Boolean(target.oauth)]);
				return w.inspectError ? Effect.fail(w.inspectError as ConnectorFailed) : Effect.succeed({ tools: [tool("search")], skills: [], serverInfo: { name: "srv" }, icons: [] });
			}),
		targetFor: (found) =>
			w.targetError ? Effect.fail(w.targetError as NeedsSignIn) : Effect.succeed({ url: found.url, transport: found.transport, headers: { Authorization: "Bearer t" } }),
		call: () => w.callResult ?? unused,
		readSkill: (_connection, skill) => Effect.succeed({ skill, file: { uri: skill.uri, bytes: new Uint8Array(), text: "Body", verified: true, body: "Body" } }),
		forget: (id) => Effect.sync(() => void w.log.push(["forget", id])),
	});
}

function fakeOAuth(w: World) {
	const draftSignIn: SignIn = {
		connectionId: null,
		sharedConnectorId: null,
		secret: { redirectUrl: "r", credentials: {}, draft: { name: "Notion", url: "https://notion.example/mcp", transport: "http", oauthClientId: "cid" } },
	};
	return ConnectorOAuth.ConnectorOAuth.of({
		startSignIn: (input) => Effect.sync(() => (w.log.push(["startSignIn", input.connectionId, input.credentials]), "https://auth.example/authorize")),
		finishSignIn: (input) =>
			Effect.gen(function* () {
				// The URL of each kind of sign-in: a draft's, a gone one's, and a connection's.
				const urls = [
					yield* input.url(draftSignIn),
					yield* input.url({ connectionId: null, sharedConnectorId: null, secret: { redirectUrl: "r", credentials: {} } }),
					yield* input.url({ connectionId: "c1", sharedConnectorId: null, secret: { redirectUrl: "r", credentials: {} } }),
					yield* input.url({ connectionId: "gone", sharedConnectorId: null, secret: { redirectUrl: "r", credentials: {} } }),
				];
				w.log.push(["urls", urls]);
				const credentials: Credentials = { tokens: { access_token: "a", token_type: "bearer" } };
				return input.state === "existing"
					? { connectionId: "c1", draft: undefined, shared: undefined, credentials }
					: { connectionId: null, draft: draftSignIn.secret.draft, shared: undefined, credentials };
			}),
		background: () => {
			throw new Error("unused");
		},
		unsaved: (credentials, redirectUrl) => new ConnectorOAuth.OAuthProvider(credentials, { redirectUrl }, edge),
		freshCredentials: () => unused,
	});
}

const edge = { hosts: ["localhost:3500"], now: () => 0 };

function fakeGuard(fetcher: typeof fetch = () => Promise.reject(new Error("no fetch")), privateNetworksAllowed = true) {
	return NetGuard.NetGuard.of({
		privateNetworksAllowed,
		publicAgent: new Agent(),
		fetch: fetcher,
		mcpUrlProblem: (address) => (address.includes("bad") ? Option.some("Use https.") : Option.none()),
	});
}

const connectorsLayer = (w: World) =>
	Connectors.layer.pipe(
		Layer.provide(
			Layer.mergeAll(
				Layer.succeed(ConnectorStore.ConnectorStore, fakeStore(w)),
				Layer.succeed(ConnectorOAuth.ConnectorOAuth, fakeOAuth(w)),
				Layer.succeed(McpClients.McpClients, fakeClients(w)),
				Layer.succeed(NetGuard.NetGuard, fakeGuard()),
			),
		),
		Layer.provideMerge(quiet),
	);

const problemOf = <A>(effect: Effect.Effect<A, unknown, Connectors.Connectors>) =>
	Effect.map(Effect.flip(effect), (error) => (error instanceof ConnectorProblem ? error.reason : String(error)));

const newConnector = (overrides: Partial<Connectors.NewConnector> = {}): Connectors.NewConnector => ({
	name: " Linear ",
	url: " https://mcp.example.com/other ",
	transport: "http",
	auth: "none",
	headers: [],
	...overrides,
});

describe("Connectors.addConnector", () => {
	it.effect("refuses an address, a duplicate, headers that are not valid, a secret without its id, and a key server without a key", () => {
		const w = world();
		return Effect.gen(function* () {
			const add = (input: Partial<Connectors.NewConnector>) =>
				problemOf(Connectors.Connectors.use((service) => service.addConnector("u1", "http://localhost:3500", newConnector(input))));
			assert.strictEqual(yield* add({ url: "https://bad.example" }), "address");
			assert.strictEqual(yield* add({ headers: [{ name: "Bad Name", value: "v" }] }), "header-name");
			assert.strictEqual(yield* add({ headers: [{ name: "Host", value: "v" }] }), "header-reserved");
			assert.strictEqual(yield* add({ headers: [{ name: "X-Key", value: "  " }] }), "header-value");
			assert.strictEqual(yield* add({ auth: "oauth", clientSecret: "s" }), "client-id");
			assert.strictEqual(yield* add({ auth: "headers", headers: [{ name: " ", value: " " }] }), "no-key");
			w.duplicateUrl = true;
			assert.strictEqual(yield* add({}), "duplicate");
		}).pipe(Effect.provide(connectorsLayer(w)));
	});

	it.effect("connects with the headers, and refuses a connection the store already has", () => {
		const w = world();
		return Effect.gen(function* () {
			const service = yield* Connectors.Connectors;
			const added = yield* service.addConnector("u1", "o", newConnector({ auth: "headers", headers: [{ name: "X-Key", value: " k " }] }));
			assert.isTrue("connector" in added);
			assert.deepStrictEqual(
				w.log.find(([kind]) => kind === "insert"),
				["insert", "linear_2", { headers: { "X-Key": "k" } }],
			);
			w.insertFails = true;
			assert.strictEqual(yield* problemOf(service.addConnector("u1", "o", newConnector())), "duplicate");
		}).pipe(Effect.provide(connectorsLayer(w)));
	});

	it.effect("starts an OAuth sign-in with the person's own app", () => {
		const w = world();
		return Effect.gen(function* () {
			const service = yield* Connectors.Connectors;
			const started = yield* service.addConnector("u1", "o", newConnector({ auth: "oauth", clientId: "cid", clientSecret: "sec" }));
			assert.deepStrictEqual(started, { authorizeUrl: "https://auth.example/authorize" });
			assert.deepStrictEqual(w.log[0], ["startSignIn", null, { client: { client_id: "cid", client_secret: "sec" } }]);
		}).pipe(Effect.provide(connectorsLayer(w)));
	});
});

describe("Connectors.signInAgain", () => {
	it.effect("refuses a connection with no sign-in, and keeps what it can read of the old one", () => {
		const w = world({ connections: [connection(), connection({ id: "o1", auth: "oauth" }), connection({ id: "o2", auth: "oauth", oauthClientId: "own" })] });
		return Effect.gen(function* () {
			const service = yield* Connectors.Connectors;
			assert.strictEqual(yield* problemOf(service.signInAgain("u1", "o", "c1")), "no-sign-in");
			assert.strictEqual(yield* problemOf(service.signInAgain("u1", "o", "missing")), "not-found");
			yield* service.signInAgain("u1", "o", "o1");
			assert.deepStrictEqual(w.log.at(-1), ["startSignIn", "o1", { headers: { "X-Old": "1" }, client: undefined, clientIsDynamic: undefined, discoveryState: undefined }]);
			w.unreadable = true;
			yield* service.signInAgain("u1", "o", "o1");
			assert.deepStrictEqual(w.log.at(-1), ["startSignIn", "o1", {}]);
			assert.strictEqual(yield* problemOf(service.signInAgain("u1", "o", "o2")), "app-secret-unreadable");
		}).pipe(Effect.provide(connectorsLayer(w)));
	});
});

describe("Connectors.completeSignIn", () => {
	it.effect("saves the sign-in of an existing connection, and adds a new one from its draft", () => {
		const w = world({ connections: [connection({ auth: "oauth" })] });
		return Effect.gen(function* () {
			const service = yield* Connectors.Connectors;
			assert.deepStrictEqual(yield* service.completeSignIn("u1", { state: "existing", code: "x" }), { id: "c1" });
			assert.deepStrictEqual(
				w.log.find(([kind]) => kind === "urls"),
				["urls", ["https://notion.example/mcp", undefined, "https://mcp.example.com/mcp", undefined]],
			);
			assert.isTrue(w.log.some(([kind, id]) => kind === "saveCredentials" && id === "c1"));
			assert.deepStrictEqual(yield* service.completeSignIn("u1", { state: "draft", code: "x" }), { id: "new" });
			assert.deepStrictEqual(w.log.find(([kind, url]) => kind === "inspect" && url === "https://notion.example/mcp")?.[3], true);
			w.insertFails = true;
			assert.strictEqual(yield* problemOf(service.completeSignIn("u1", { state: "draft", code: "x" })), "duplicate");
		}).pipe(Effect.provide(connectorsLayer(w)));
	});
});

describe("Connectors.refreshConnector", () => {
	it.effect("saves a failure as the connection's error, but not an ended sign-in", () => {
		const w = world({ connections: [connection()] });
		return Effect.gen(function* () {
			const service = yield* Connectors.Connectors;
			w.inspectError = new ConnectorFailed({ operation: "list", cause: new Error("HTTP 500") });
			yield* Effect.flip(service.refreshConnector("u1", "c1"));
			assert.deepStrictEqual(w.log.at(-1), ["setStatus", "c1", "error", "HTTP 500"]);
			w.log.length = 0;
			w.inspectError = undefined;
			w.targetError = new NeedsSignIn({});
			yield* Effect.flip(service.refreshConnector("u1", "c1"));
			assert.isFalse(w.log.some(([kind]) => kind === "setStatus"));
			w.targetError = undefined;
			assert.strictEqual((yield* service.refreshConnector("u1", "c1")).id, "c1");
		}).pipe(Effect.provide(connectorsLayer(w)));
	});
});

describe("Connectors.changeConnector", () => {
	it.effect("checks new headers with the server, through the sign-in when it has one", () => {
		const w = world({ connections: [connection(), connection({ id: "o1", auth: "oauth" })] });
		return Effect.gen(function* () {
			const service = yield* Connectors.Connectors;
			yield* service.changeConnector("u1", "c1", { headers: [{ name: "X-Key", value: "new" }] });
			assert.deepStrictEqual(
				w.log.find(([kind]) => kind === "inspect"),
				["inspect", "https://mcp.example.com/mcp", { "X-Key": "new" }, false],
			);
			assert.deepStrictEqual(
				w.log.find(([kind]) => kind === "saveCredentials"),
				["saveCredentials", "c1", { headers: { "X-Key": "new" } }, { status: "connected" }],
			);
			w.log.length = 0;
			w.unreadable = true;
			yield* service.changeConnector("u1", "o1", { headers: [] });
			assert.deepStrictEqual(
				w.log.find(([kind]) => kind === "saveCredentials"),
				["saveCredentials", "o1", { headers: undefined }, { status: "connected" }],
			);
		}).pipe(Effect.provide(connectorsLayer(w)));
	});

	it.effect("sets and clears the rules of known tools, and trims the name", () => {
		const w = world({ connections: [connection({ toolRules: { search: "off" } })] });
		return Effect.gen(function* () {
			const service = yield* Connectors.Connectors;
			const changed = yield* service.changeConnector("u1", "c1", { name: "  ", rules: { search: null, create: "allow", unknown: "off" } });
			assert.deepStrictEqual(w.log.at(-1), ["update", "c1", { name: undefined, enabled: undefined, toolRules: { create: "allow" } }]);
			assert.strictEqual(changed.name, "Linear");
			w.updateFails = true;
			assert.strictEqual(yield* problemOf(service.changeConnector("u1", "c1", { name: "x" })), "not-found");
		}).pipe(Effect.provide(connectorsLayer(w)));
	});
});

describe("Connectors.connectorCatalogFor", () => {
	it.live("lists stale and failed connections again in the background, and keeps at most 500 tools", () => {
		const many = Array.from({ length: 501 }, (_, index) => tool(`tool_${String(index).padStart(3, "0")}`));
		const stale = connection({ id: "s1", slug: "big", tools: many, toolsCheckedAt: null });
		const failing = connection({ id: "e1", slug: "down", status: "error" });
		const small = connection({ id: "k1", slug: "small" });
		const w = world({ connections: [stale, small, failing, connection({ id: "n1", slug: "notion", status: "needs_sign_in" })], retry: [failing] });
		w.inspectError = new ConnectorFailed({ operation: "list", cause: new Error("fetch failed") });
		return Effect.gen(function* () {
			const service = yield* Connectors.Connectors;
			const catalog = yield* service.connectorCatalogFor("u1");
			assert.strictEqual(catalog.tools.length, 500);
			assert.strictEqual(catalog.leftOut, 3);
			yield* Effect.yieldNow;
			yield* Effect.sleep("10 millis");
			const refreshed = w.log.filter(([kind]) => kind === "forget").map(([, id]) => id);
			assert.includeMembers(refreshed, ["s1", "e1"]);
			// A connected server that failed for a moment keeps its status; a server in error stays in error.
			assert.isTrue(w.log.some(([kind, id]) => kind === "setLastError" && id === "s1"));
			assert.isTrue(w.log.some(([kind, id, status]) => kind === "setStatus" && id === "e1" && status === "error"));
		}).pipe(Effect.provide(connectorsLayer(w)));
	});
});

describe("Connectors.callConnectorTool", () => {
	it.effect("says why a call did not run, and gives a failed call's reason as its result", () => {
		const w = world({ connections: [connection({ id: "off", enabled: false }), connection({ id: "signin", status: "needs_sign_in" }), connection()] });
		return Effect.gen(function* () {
			const service = yield* Connectors.Connectors;
			const call = (id: string) => service.callConnectorTool(id, "search", {}, "u1", false);
			assert.strictEqual(yield* call("off"), "Linear is turned off in Settings, Connectors.");
			assert.match(yield* call("signin"), /^Linear needs the person to sign in/);
			w.callResult = Effect.fail(new ConnectorFailed({ operation: "call", cause: new Error("ECONNREFUSED") }));
			assert.strictEqual(yield* call("c1"), "Linear could not run search: Could not connect to the server.");
			w.callResult = Effect.interrupt;
			assert.isTrue(Exit.hasInterrupts(yield* Effect.exit(call("c1"))));
		}).pipe(Effect.provide(connectorsLayer(w)));
	});
});

describe("ConnectorOAuth", () => {
	const oauthLayer = (w: World, fetcher: typeof fetch, privateNetworksAllowed = true, env: Record<string, string> = {}) =>
		ConnectorOAuth.layer.pipe(
			Layer.provide(
				Layer.mergeAll(
					Layer.succeed(ConnectorStore.ConnectorStore, fakeStore(w)),
					Layer.succeed(NetGuard.NetGuard, fakeGuard(fetcher, privateNetworksAllowed)),
					PonderConfig.layerFromEnv(env),
				),
			),
			Layer.provideMerge(quiet),
		);
	const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

	it("keeps the verifier, the client and the tokens as the SDK asks", async () => {
		const credentials: Credentials = {
			client: { client_id: "dyn" },
			clientIsDynamic: true,
			tokens: { access_token: "a", token_type: "bearer" },
			discoveryState: { authorizationServerUrl: "https://auth.example" },
		};
		const provider = new ConnectorOAuth.OAuthProvider(credentials, { redirectUrl: "https://cb" }, edge);
		assert.throws(() => provider.codeVerifier(), "This sign-in has no code verifier.");
		await provider.invalidateCredentials("verifier");
		assert.isDefined(provider.credentials.tokens);
		await provider.invalidateCredentials("discovery");
		assert.isUndefined(provider.credentials.discoveryState);
		await provider.invalidateCredentials("all");
		assert.deepStrictEqual(provider.credentials, { clientIsDynamic: true });
	});

	it("stamping issuer onto a pre-registered app does not mark it dynamic", async () => {
		const credentials: Credentials = { client: { client_id: "own", client_secret: "sec" } };
		const provider = new ConnectorOAuth.OAuthProvider(credentials, { redirectUrl: "https://cb" }, edge);
		await provider.saveClientInformation({ client_id: "own", client_secret: "sec", issuer: "https://auth.example" });
		assert.isUndefined(provider.credentials.clientIsDynamic);
		await provider.invalidateCredentials("client");
		assert.strictEqual(provider.credentials.client?.client_id, "own");
	});

	it("refuses an authorization server that is not on https or is on a private network", async () => {
		const fetchFn = ConnectorOAuth.guardedAuthFetch(fakeGuard(async () => new Response("ok"), false));
		const rejection = (promise: Promise<Response>) =>
			promise.then(
				() => "resolved",
				(error: unknown) => (error instanceof Error ? error.message : String(error)),
			);
		assert.strictEqual(await rejection(fetchFn("http://auth.example/.well-known/oauth-authorization-server")), "The server's sign-in is not on https.");
		assert.strictEqual(await rejection(fetchFn("https://10.0.0.1/.well-known/oauth-authorization-server")), "That address is on a private network.");
		assert.strictEqual((await fetchFn("https://auth.example/.well-known/oauth-authorization-server")).status, 200);
	});

	it.effect("ends a sign-in that expired, or whose connection was removed meanwhile", () => {
		const w = world();
		return Effect.gen(function* () {
			const oauth = yield* ConnectorOAuth.ConnectorOAuth;
			const finish = (url: string | undefined) =>
				Effect.map(Effect.flip(oauth.finishSignIn({ userId: "u1", state: "s", code: "c", url: () => Effect.succeed(url) })), (error) =>
					error instanceof ConnectorProblem ? error.reason : String(error),
				);
			assert.strictEqual(yield* finish("https://mcp.example"), "sign-in-expired");
			w.signIn = Option.some({ connectionId: "c1", sharedConnectorId: null, secret: { redirectUrl: "r", credentials: {} } });
			assert.strictEqual(yield* finish(undefined), "removed-during-sign-in");
		}).pipe(Effect.provide(oauthLayer(w, () => Promise.reject(new Error("no fetch")))));
	});

	it.effect("gives fresh credentials as they are, and asks for a sign-in without a token to use or refresh", () =>
		Effect.gen(function* () {
			const oauth = yield* ConnectorOAuth.ConnectorOAuth;
			const plain: Credentials = { headers: { "X-Key": "k" } };
			assert.strictEqual(yield* oauth.freshCredentials(connection(), plain), plain);
			const signedIn = connection({ auth: "oauth" });
			assert.instanceOf(yield* Effect.flip(oauth.freshCredentials(signedIn, {})), NeedsSignIn);
			const expiring: Credentials = { tokens: { access_token: "a", token_type: "bearer", expires_at: 1 } as Credentials["tokens"] };
			assert.instanceOf(yield* Effect.flip(oauth.freshCredentials(signedIn, expiring)), NeedsSignIn);
		}).pipe(Effect.provide(oauthLayer(world(), () => Promise.reject(new Error("no fetch"))))),
	);

	const tokenServer =
		(token: string): typeof fetch =>
		async (input) => {
			const url = new URL(String(input));
			if (url.pathname === "/.well-known/oauth-authorization-server") {
				return json({
					issuer: "https://mcp.example.com",
					authorization_endpoint: "https://mcp.example.com/authorize",
					token_endpoint: "https://mcp.example.com/token",
					response_types_supported: ["code"],
					code_challenge_methods_supported: ["S256"],
				});
			}
			if (url.pathname === "/token") return json({ access_token: token, token_type: "bearer" });
			return new Response("not found", { status: 404 });
		};

	it.effect("ends a sign-in whose server gave no token", () => {
		const discoveryState = {
			authorizationServerUrl: "https://mcp.example.com",
			authorizationServerMetadata: {
				issuer: "https://mcp.example.com",
				authorization_endpoint: "https://mcp.example.com/authorize",
				token_endpoint: "https://mcp.example.com/token",
				response_types_supported: ["code"],
				code_challenge_methods_supported: ["S256"],
			},
		};
		const w = world({
			signIn: Option.some({
				connectionId: "c1",
				sharedConnectorId: null,
				secret: { redirectUrl: "https://cb", verifier: "v".repeat(43), credentials: { client: { client_id: "cid", issuer: "https://mcp.example.com" }, discoveryState } },
			}),
		});
		return Effect.gen(function* () {
			const oauth = yield* ConnectorOAuth.ConnectorOAuth;
			const error = yield* Effect.flip(oauth.finishSignIn({ userId: "u1", state: "s", code: "c", url: () => Effect.succeed("https://mcp.example.com/mcp") }));
			assert.strictEqual(error instanceof ConnectorProblem ? error.reason : String(error instanceof ConnectorFailed ? error.cause : error), "no-token");
		}).pipe(Effect.provide(oauthLayer(w, tokenServer(""))));
	});

	it.effect("asks for a sign-in when a refresh gives no access token", () => {
		const w = world();
		const fetcher: typeof fetch = async (input) => {
			const url = new URL(String(input));
			if (url.pathname === "/.well-known/oauth-authorization-server") {
				return json({
					issuer: "https://mcp.example.com",
					authorization_endpoint: "https://mcp.example.com/authorize",
					token_endpoint: "https://mcp.example.com/token",
					response_types_supported: ["code"],
					code_challenge_methods_supported: ["S256"],
				});
			}
			if (url.pathname === "/token") return json({ access_token: "", token_type: "bearer" });
			return new Response("not found", { status: 404 });
		};
		const expiring: Credentials = { client: { client_id: "cid" }, tokens: { access_token: "a", token_type: "bearer", refresh_token: "r", expires_at: 1 } as Credentials["tokens"] };
		return Effect.gen(function* () {
			const oauth = yield* ConnectorOAuth.ConnectorOAuth;
			const error = yield* Effect.flip(oauth.freshCredentials(connection({ auth: "oauth" }), expiring));
			assert.instanceOf(error, NeedsSignIn);
		}).pipe(Effect.provide(oauthLayer(w, fetcher)));
	});

	it.effect("registers only the active origin's callback during DCR, and re-registers a dynamic client when the origin changes", () => {
		const w = world();
		const registered: Array<{ client_uri?: string; redirect_uris?: string[] }> = [];
		const fetcher: typeof fetch = async (input, init) => {
			const url = new URL(String(input));
			if (url.pathname === "/.well-known/oauth-authorization-server") {
				return json({
					issuer: "https://mcp.example.com",
					authorization_endpoint: "https://mcp.example.com/authorize",
					token_endpoint: "https://mcp.example.com/token",
					registration_endpoint: "https://mcp.example.com/register",
					response_types_supported: ["code"],
					code_challenge_methods_supported: ["S256"],
				});
			}
			if (url.pathname === "/register") {
				const body = JSON.parse(String(init?.body ?? "{}")) as { client_uri?: string; redirect_uris?: string[] };
				registered.push(body);
				return json({ client_id: `dyn-${registered.length}`, redirect_uris: body.redirect_uris });
			}
			return new Response("not found", { status: 404 });
		};
		return Effect.gen(function* () {
			const oauth = yield* ConnectorOAuth.ConnectorOAuth;
			// Multi-host deployment: only the active sign-in origin is registered.
			const firstAuth = yield* oauth.startSignIn({
				userId: "u1",
				origin: "https://chat.example.com",
				url: "https://mcp.example.com/mcp",
				connectionId: null,
				credentials: {},
			});
			assert.strictEqual(new URL(firstAuth).searchParams.get("client_id"), "dyn-1");
			assert.deepStrictEqual(registered[0]?.redirect_uris, ["https://chat.example.com/oauth/mcp/callback"]);
			assert.strictEqual(registered[0]?.client_uri, "https://chat.example.com");

			// Same origin reuses the dynamically registered client without calling /register again.
			const savedClient = {
				client_id: "dyn-1",
				redirect_uris: ["https://chat.example.com/oauth/mcp/callback"],
				issuer: "https://mcp.example.com",
				authorization_server: "https://mcp.example.com/mcp",
				token_endpoint: "https://mcp.example.com/token",
			} as Credentials["client"];
			const sameOriginAuth = yield* oauth.startSignIn({
				userId: "u1",
				origin: "https://chat.example.com",
				url: "https://mcp.example.com/mcp",
				connectionId: "c1",
				credentials: { client: savedClient, clientIsDynamic: true },
			});
			assert.strictEqual(new URL(sameOriginAuth).searchParams.get("client_id"), "dyn-1");
			assert.strictEqual(registered.length, 1);

			// Switching to another PONDER_HOSTS origin drops the stale dynamic client and registers the new callback.
			const otherOriginAuth = yield* oauth.startSignIn({
				userId: "u1",
				origin: "http://localhost:3500",
				url: "https://mcp.example.com/mcp",
				connectionId: "c1",
				credentials: { client: savedClient, clientIsDynamic: true },
			});
			assert.strictEqual(new URL(otherOriginAuth).searchParams.get("client_id"), "dyn-2");
			assert.deepStrictEqual(registered[1]?.redirect_uris, ["http://localhost:3500/oauth/mcp/callback"]);
			assert.strictEqual(registered[1]?.client_uri, "http://localhost:3500");

			// A pre-registered (non-dynamic) client is preserved even if its redirect_uris differ.
			const ownAuth = yield* oauth.startSignIn({
				userId: "u1",
				origin: "http://localhost:3500",
				url: "https://mcp.example.com/mcp",
				connectionId: "c1",
				credentials: { client: { ...savedClient, client_id: "own-app" } as Credentials["client"] },
			});
			assert.strictEqual(new URL(ownAuth).searchParams.get("client_id"), "own-app");
			assert.strictEqual(registered.length, 2);
		}).pipe(Effect.provide(oauthLayer(w, fetcher, true, { PONDER_HOSTS: "chat.example.com,127.0.0.1:3500,localhost:3500" })));
	});
});

describe("Connectors.readConnectorSkill", () => {
	it.effect("reads a connector skill with provenance and guards off/missing connections", () => {
		const skill = {
			uri: "skill://design/SKILL.md",
			frontmatter: { name: "design", description: "UI rules" },
			resources: [{ uri: "skill://design/SKILL.md", digest: `sha256:${"a".repeat(64)}`, size: 4 }],
		};
		const w = world({
			connections: [connection({ id: "off", enabled: false, skills: [skill] }), connection({ id: "c1", skills: [skill] })],
		});
		return Effect.gen(function* () {
			const service = yield* Connectors.Connectors;
			assert.strictEqual(yield* service.readConnectorSkill("missing", skill.uri, undefined, "u1"), "This connector was removed.");
			assert.strictEqual(yield* service.readConnectorSkill("off", skill.uri, undefined, "u1"), "Linear is turned off in Settings, Connectors.");
			assert.strictEqual(yield* service.readConnectorSkill("c1", "skill://other/SKILL.md", undefined, "u1"), "Linear no longer lists that skill.");
			const loaded = yield* service.readConnectorSkill("c1", skill.uri, undefined, "u1");
			assert.include(loaded, '<connector-skill connector="linear" skill="linear/design">');
			assert.include(loaded, "Body");
		}).pipe(Effect.provide(connectorsLayer(w)));
	});
});
