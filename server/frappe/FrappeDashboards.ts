import { createHash, randomBytes } from "node:crypto";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";
import * as PonderConfig from "../config.ts";
import type { FrappeSite } from "../config.ts";
import * as NetGuard from "../net/NetGuard.ts";
import type { UnreadableSecret } from "../secrets/Secrets.ts";
import type { Dashboard, DashboardSummary, FrappeSiteView } from "../../shared/frappe-dashboards.ts";
import { computable, dashboardBlocks, DesktopPage, NumberCard, SidebarPage, summaries, workspaceRoute, type NumberCards } from "./blocks.ts";
import { FrappeFailed, FrappeNeedsSignIn, FrappeProblem } from "./errors.ts";
import * as FrappeStore from "./FrappeStore.ts";
import type { Tokens } from "./FrappeStore.ts";

/**
 * Frappe dashboards: each person signs in to a site (PONDER_FRAPPE_SITES) with OAuth, and
 * Ponder reads the site's workspaces with their token, every time one opens.
 *
 * Sign-in is OAuth's authorization code with PKCE (S256), on the site's own endpoints.
 * Frappe has no dynamic registration, so each site's OAuth Client is made by its admin and
 * named in the config. Frappe never checks a client secret, so Ponder keeps none.
 *
 * View only: the token can do anything its user can, so the server calls only the read
 * methods below, and the token never goes to the browser.
 */
export const CALLBACK_PATH = "/oauth/frappe/callback";

const AUTHORIZE = "/api/method/frappe.integrations.oauth2.authorize";
const TOKEN = "/api/method/frappe.integrations.oauth2.get_token";
const READS = {
	sidebar: "/api/method/frappe.desk.desktop.get_workspace_sidebar_items",
	page: "/api/method/frappe.desk.desktop.get_desktop_page",
	numberCard: (name: string) => `/api/resource/Number Card/${encodeURIComponent(name)}`,
	numberResult: "/api/method/frappe.desk.doctype.number_card.number_card.get_result",
	loggedUser: "/api/method/frappe.auth.get_logged_user",
} as const;

const TIMEOUT = "20 seconds";
const REFRESH_EARLY_MS = 60_000;
/** Number cards read at once: each is two calls to the site. */
const CARDS_AT_ONCE = 4;

const TokenAnswer = Schema.Struct({
	access_token: Schema.String,
	refresh_token: Schema.optional(Schema.String),
	expires_in: Schema.optional(Schema.Number),
});
const decodeTokenAnswer = Schema.decodeUnknownOption(TokenAnswer);
const decodeSidebar = Schema.decodeUnknownOption(Schema.Struct({ message: Schema.Struct({ pages: Schema.Array(SidebarPage) }) }));
const decodePage = Schema.decodeUnknownOption(Schema.Struct({ message: DesktopPage }));
const decodeNumberCard = Schema.decodeUnknownOption(Schema.Struct({ data: NumberCard }));
const decodeNumber = Schema.decodeUnknownOption(Schema.Struct({ message: Schema.Number }));

type Errors = FrappeProblem | FrappeNeedsSignIn | FrappeFailed | SqlError;

export class FrappeDashboards extends Context.Service<
	FrappeDashboards,
	{
		/** The configured sites, each with the person's sign-in status. */
		readonly sites: (userId: string) => Effect.Effect<FrappeSiteView[], SqlError>;
		/**
		 * Starts a sign-in to a site: the URL of the site's sign-in page. The verifier and the hash
		 * of the state wait in frappe_sign_ins for 10 minutes. `origin` is the host the person
		 * uses, so the callback gets their session cookie.
		 */
		readonly startSignIn: (userId: string, origin: string, siteId: string) => Effect.Effect<string, FrappeProblem | SqlError | UnreadableSecret>;
		/** Ends a sign-in with the code from the callback, and saves the tokens. Gives the site's id. */
		readonly finishSignIn: (userId: string, input: { state: string; code: string }) => Effect.Effect<string, FrappeProblem | FrappeFailed | SqlError | UnreadableSecret>;
		/** Forgets the person's tokens for the site. False when there were none. */
		readonly disconnect: (userId: string, siteId: string) => Effect.Effect<boolean, FrappeProblem | SqlError>;
		/** The workspaces the person can open on the site. */
		readonly dashboards: (userId: string, siteId: string) => Effect.Effect<DashboardSummary[], Errors>;
		/** One workspace, read from the site now. */
		readonly dashboard: (userId: string, siteId: string, name: string) => Effect.Effect<Dashboard, Errors>;
	}
>()("ponder/frappe/FrappeDashboards") {}

const make = Effect.gen(function* () {
	const config = yield* PonderConfig.PonderConfig;
	const guard = yield* NetGuard.NetGuard;
	const store = yield* FrappeStore.FrappeStore;

	const siteOf = (siteId: string) => {
		const site = config.frappeSites.find((candidate) => candidate.id === siteId);
		return site ? Effect.succeed(site) : Effect.fail(new FrappeProblem({ reason: "unknown-site" }));
	};

	/** One request to a site, through the guard: its status and its JSON body (undefined when it has none). */
	const call = (operation: FrappeFailed["operation"], url: URL, init: RequestInit = {}) =>
		Effect.tryPromise({
			try: async (signal) => {
				const response = await guard.fetch(url, { ...init, headers: { accept: "application/json", ...init.headers }, signal });
				return { status: response.status, body: (await response.json().catch(() => undefined)) as unknown };
			},
			catch: (cause) => new FrappeFailed({ operation, cause }),
		}).pipe(Effect.timeout(TIMEOUT), Effect.catchTags({ TimeoutError: (cause) => Effect.fail(new FrappeFailed({ operation, cause })) }));

	const sites = Effect.fn("FrappeDashboards.sites")(function* (userId: string) {
		const connections = yield* store.listConnections(userId);
		return config.frappeSites.map((site): FrappeSiteView => ({
			id: site.id,
			name: site.name,
			url: site.url,
			status: connections.find((connection) => connection.site === site.id)?.status ?? "not_connected",
		}));
	});

	const startSignIn = Effect.fn("FrappeDashboards.startSignIn")(function* (userId: string, origin: string, siteId: string) {
		const site = yield* siteOf(siteId);
		const state = randomBytes(32).toString("base64url");
		const verifier = randomBytes(32).toString("base64url");
		const redirectUrl = `${origin}${CALLBACK_PATH}`;
		yield* store.saveSignIn(state, userId, site.id, { verifier, redirectUrl });
		const url = new URL(AUTHORIZE, site.url);
		url.search = new URLSearchParams({
			client_id: site.clientId,
			response_type: "code",
			redirect_uri: redirectUrl,
			scope: "all",
			state,
			code_challenge: createHash("sha256").update(verifier).digest("base64url"),
			code_challenge_method: "S256",
		}).toString();
		return url.toString();
	});

	/** The token endpoint's answer, as Ponder keeps it. */
	const requestTokens = Effect.fn("FrappeDashboards.requestTokens")(function* (operation: "sign-in" | "refresh", site: FrappeSite, form: Record<string, string>) {
		const { status, body } = yield* call(operation, new URL(TOKEN, site.url), {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({ ...form, client_id: site.clientId }).toString(),
		});
		const answer = decodeTokenAnswer(body);
		if (status !== 200 || Option.isNone(answer)) return Option.none<Tokens>();
		const now = yield* Clock.currentTimeMillis;
		const { access_token, refresh_token, expires_in } = answer.value;
		return Option.some<Tokens>({ accessToken: access_token, ...(refresh_token && { refreshToken: refresh_token }), ...(expires_in && { expiresAt: now + expires_in * 1000 }) });
	});

	const finishSignIn = Effect.fn("FrappeDashboards.finishSignIn")(function* (userId: string, input: { state: string; code: string }) {
		const signIn = yield* store.takeSignIn(input.state, userId);
		if (Option.isNone(signIn)) return yield* new FrappeProblem({ reason: "sign-in-expired" });
		const site = yield* siteOf(signIn.value.site);
		const { verifier, redirectUrl } = signIn.value.secret;
		const tokens = yield* requestTokens("sign-in", site, { grant_type: "authorization_code", code: input.code, redirect_uri: redirectUrl, code_verifier: verifier });
		if (Option.isNone(tokens)) return yield* new FrappeProblem({ reason: "no-token" });
		yield* store.saveTokens(userId, site.id, tokens.value);
		return site.id;
	});

	const disconnect = Effect.fn("FrappeDashboards.disconnect")(function* (userId: string, siteId: string) {
		const site = yield* siteOf(siteId);
		return yield* store.deleteConnection(userId, site.id);
	});

	// The refreshes running now, one for each person and site: Frappe rotates the refresh
	// token, so two reads at once must not both use it. (One process runs Ponder.)
	const refreshing = yield* FiberMap.make<string, Tokens, FrappeProblem | FrappeNeedsSignIn | FrappeFailed | SqlError>();

	const refresh = Effect.fn("FrappeDashboards.refresh")(function* (userId: string, site: FrappeSite) {
		// Read again: another refresh may have ended since the caller read, and its refresh token works once.
		const tokens = yield* savedTokens(userId, site);
		if (yield* isFresh(tokens)) return tokens;
		if (!tokens.refreshToken) return yield* signedOut(userId, site);
		const answer = yield* requestTokens("refresh", site, { grant_type: "refresh_token", refresh_token: tokens.refreshToken });
		if (Option.isNone(answer)) return yield* signedOut(userId, site);
		const next = { ...answer.value, refreshToken: answer.value.refreshToken ?? tokens.refreshToken };
		yield* store.replaceTokens(userId, site.id, next).pipe(Effect.catchTags({ UnreadableSecret: Effect.die }));
		return next;
	});

	const signedOut = (userId: string, site: FrappeSite) => Effect.andThen(store.markSignedOut(userId, site.id), Effect.fail(new FrappeNeedsSignIn()));

	const savedTokens = Effect.fn("FrappeDashboards.savedTokens")(function* (userId: string, site: FrappeSite) {
		const connection = yield* store.getConnection(userId, site.id);
		if (Option.isNone(connection)) return yield* new FrappeProblem({ reason: "not-connected" });
		if (connection.value.status === "needs_sign_in") return yield* new FrappeNeedsSignIn();
		return yield* store.readTokens(userId, connection.value).pipe(Effect.catchTags({ UnreadableSecret: () => signedOut(userId, site) }));
	});

	const isFresh = (tokens: Tokens) => Effect.map(Clock.currentTimeMillis, (now) => !tokens.expiresAt || tokens.expiresAt - now > REFRESH_EARLY_MS);

	/** The person's access token for the site, good for at least another minute. */
	const accessToken = Effect.fn("FrappeDashboards.accessToken")(function* (userId: string, site: FrappeSite) {
		const tokens = yield* savedTokens(userId, site);
		if (yield* isFresh(tokens)) return tokens.accessToken;
		const key = `${userId}:${site.id}`;
		const running = yield* FiberMap.get(refreshing, key);
		const fiber = Option.isSome(running) ? running.value : yield* FiberMap.run(refreshing, key, refresh(userId, site));
		return (yield* Fiber.join(fiber)).accessToken;
	});

	/**
	 * A read method, as the person. A refusal is either an ended sign-in or a permission the
	 * person lacks; who the site says is signed in tells them apart.
	 */
	const read = Effect.fn("FrappeDashboards.read")(function* (userId: string, site: FrappeSite, path: string, params: Record<string, string> = {}) {
		const token = yield* accessToken(userId, site);
		const asPerson = (target: string, query: Record<string, string> = {}) => {
			const url = new URL(target, site.url);
			url.search = new URLSearchParams(query).toString();
			return call("read", url, { headers: { authorization: `Bearer ${token}` } });
		};
		const answer = yield* asPerson(path, params);
		if (answer.status === 200) return answer.body;
		if (answer.status === 401 || answer.status === 403) {
			const who = yield* asPerson(READS.loggedUser);
			if (who.status !== 200) return yield* signedOut(userId, site);
			return yield* new FrappeProblem({ reason: "not-found" });
		}
		if (answer.status === 404) return yield* new FrappeProblem({ reason: "not-found" });
		return yield* new FrappeFailed({ operation: "read", cause: new Error(`The site answered ${answer.status}.`) });
	});

	const sidebarPages = Effect.fn("FrappeDashboards.sidebarPages")(function* (userId: string, site: FrappeSite) {
		const body = yield* read(userId, site, READS.sidebar);
		const sidebar = decodeSidebar(body);
		if (Option.isNone(sidebar)) return yield* new FrappeFailed({ operation: "read", cause: new Error("The sidebar did not decode.") });
		return sidebar.value.message.pages;
	});

	const dashboards = Effect.fn("FrappeDashboards.dashboards")(function* (userId: string, siteId: string) {
		const site = yield* siteOf(siteId);
		return summaries(yield* sidebarPages(userId, site));
	});

	/** A number card's value: null when Ponder does not compute it, or reading it failed (logged; the card links to desk). */
	const numberCard = (userId: string, site: FrappeSite, name: string) =>
		Effect.gen(function* () {
			const body = yield* read(userId, site, READS.numberCard(name));
			const card = decodeNumberCard(body);
			if (Option.isNone(card)) return { value: null, card: undefined };
			const filters = computable(card.value.data);
			if (!filters) return { value: null, card: card.value.data };
			// The card as the site gave it, every field: get_result reads more of it than Ponder decodes (its function, the field it sums).
			const doc = JSON.stringify((body as { data: unknown }).data);
			const result = decodeNumber(yield* read(userId, site, READS.numberResult, { doc, filters: filters.filters }));
			return { value: Option.getOrNull(Option.map(result, (answer) => answer.message)), card: card.value.data };
		}).pipe(
			Effect.catchTags({
				FrappeProblem: () => Effect.succeed({ value: null, card: undefined }),
				FrappeFailed: (error) => Effect.as(Effect.logWarning("frappe: number card:", error.cause), { value: null, card: undefined }),
			}),
		);

	const dashboard = Effect.fn("FrappeDashboards.dashboard")(function* (userId: string, siteId: string, name: string) {
		const site = yield* siteOf(siteId);
		const workspace = (yield* sidebarPages(userId, site)).find((page) => page.name === name);
		if (!workspace) return yield* new FrappeProblem({ reason: "not-found" });
		const pageParam = JSON.stringify({ name: workspace.name, title: workspace.title, public: workspace.public ?? 0 });
		const [body, numbers] = yield* Effect.all(
			[
				read(userId, site, READS.page, { page: pageParam }),
				Effect.forEach(numberCardNames(workspace.content), (card) => Effect.map(numberCard(userId, site, card), (value) => [card, value] as const), {
					concurrency: CARDS_AT_ONCE,
				}),
			],
			{ concurrency: "unbounded" },
		);
		const page = decodePage(body);
		if (Option.isNone(page)) return yield* new FrappeFailed({ operation: "read", cause: new Error("The workspace did not decode.") });
		const cards: NumberCards = new Map(numbers);
		return {
			name: workspace.name,
			title: workspace.title,
			href: new URL(workspaceRoute(workspace), site.url).toString(),
			blocks: dashboardBlocks(site.url, workspace, page.value.message, cards),
		} satisfies Dashboard;
	});

	return FrappeDashboards.of({ sites, startSignIn, finishSignIn, disconnect, dashboards, dashboard });
});

const NumberCardNames = Schema.fromJsonString(
	Schema.Array(Schema.Struct({ type: Schema.String, data: Schema.optional(Schema.Struct({ number_card_name: Schema.optional(Schema.String) })) })),
);
const decodeNumberCardNames = Schema.decodeUnknownOption(NumberCardNames);

/** The number cards a workspace's layout names, each once. */
function numberCardNames(content: string | null | undefined) {
	const layout = decodeNumberCardNames(content ?? "[]");
	if (Option.isNone(layout)) return [];
	return [...new Set(layout.value.flatMap((block) => (block.type === "number_card" && block.data?.number_card_name ? [block.data.number_card_name] : [])))];
}

export const layer = Layer.effect(FrappeDashboards, make);
