import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { Context, Next } from "hono";
import * as Auth from "./auth/Auth.ts";
import * as SignInProviders from "./auth/SignInProviders.ts";
import * as Branding from "./branding/Branding.ts";
import type { DashboardsFeature } from "../shared/dashboards.ts";
import * as PonderConfig from "./config.ts";
import { embedOriginOf } from "./config.ts";
import * as Credits from "./credits/Credits.ts";
import * as McpServer from "./mcp-server/McpServer.ts";
import * as Models from "./models/Models.ts";
import * as Accounts from "./people/Accounts.ts";
import { route } from "./runtime/route.ts";
import * as Skills from "./skills.ts";
import * as Sandbox from "./python/pyodide.ts";
import * as Settings from "./settings/Settings.ts";
import * as Teams from "./teams/Teams.ts";
import * as Threads from "./threads/Threads.ts";
import * as WebBuild from "./web-build.ts";
import * as Workspaces from "./workspaces/Workspaces.ts";

/**
 * The chat page (dist/index.html) with what its first screen needs: who is signed in, with
 * their credits, their chats, their workspaces, the models, the skills, the features and the logos. Without it the
 * page asks for them once its code runs, and the chats only after /api/me answers: two
 * round trips after the code, each a second or more on a slow phone network.
 *
 * The head goes out at once, so the browser fetches the code and styles while the server
 * reads the database. The data follows at the end of the body. The page's script is a
 * module, which runs only after the whole page has arrived, so the data is there when it
 * starts (web/boot.ts).
 *
 * The page is then the person's own, so no cache may keep it.
 */
export async function bootPage(c: Context, next: Next) {
	// No build (npm run dev serves the pages itself): the static files answer, as before.
	const page = await route(c, WebBuild.WebBuild.use((build) => build.template).pipe(Effect.option));
	if (Option.isNone(page)) return next();
	const { head, tail, prefetch } = page.value;
	const encoder = new TextEncoder();
	const headers = c.req.raw.headers;
	const body = new ReadableStream<Uint8Array>({
		async start(controller) {
			controller.enqueue(encoder.encode(head));
			const data = await route(
				c,
				bootData(headers, prefetch).pipe(
					// The page still works without it: it asks the API, as before.
					Effect.catchCause((cause) => Effect.as(Effect.logError("boot page:", Cause.squash(cause)), undefined)),
				),
			);
			controller.enqueue(encoder.encode(data ? tail.replace("</body>", `${script(data)}</body>`) : tail));
			controller.close();
		},
	});
	return c.body(body, 200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-cache" });
}

/** The same answers as GET /api/me, /api/threads, /api/workspaces, /api/models, /api/features, /api/skills and /api/brand. */
export type BootData = {
	me: Effect.Success<ReturnType<typeof meOf>> | null;
	/** The logos an admin set, for signed-out pages too: the sign-in page shows the logo. */
	logos: Branding.LogoVersions;
	/** The app name an admin set (default "Ponder Chat"), for signed-out pages too. */
	appName: string;
	/** For the sign-in page: whether people can sign in with Microsoft, and by email (GET /api/sign-in). */
	signIn?: { microsoft: boolean; email: boolean };
	threads?: Threads.ThreadSummary[];
	/** The sidebar's workspaces. */
	workspaces?: Workspaces.WorkspaceSummary[];
	models?: Models.Pickable;
	features?: { python: boolean; maxFileMb: number; maxDocumentMb: number };
	skills?: { name: string; description: string }[];
	/**
	 * The files of the chat's later code and of what a first tap waits for, for the page to prefetch
	 * once it has loaded (web/preload.ts). For an admin, the admin pages' files too, so the Admin
	 * item of the account menu opens them from the cache.
	 */
	prefetch?: string[];
};

/**
 * GET /api/me: who is signed in, their role (read from the database, not the cookie), what
 * they reach in /admin (the chat's Admin item: org admins and team admins), their
 * credits for today, and whether this server shows Workspace Dashboards (PONDER_EMBED_HOST).
 */
export const meOf = Effect.fn("BootPage.me")(function* ({ id, email, name }: Pick<Auth.SignedIn, "id" | "email" | "name">) {
	// Teams.adminScope already reads users.role ("org" iff role === "admin"), so skip a second users.role query.
	const { scope, credits, seen } = yield* Effect.all(
		{
			seen: Accounts.Accounts.use((accounts) => accounts.onboarding.seen(id)),
			scope: Teams.Teams.use((teams) => teams.adminScope(id)),
			credits: Credits.Credits.use((credits) => credits.status(id)),
		},
		{ concurrency: "unbounded" },
	);
	const embedHost = (yield* PonderConfig.PonderConfig).embedHost;
	const dashboards: DashboardsFeature = { enabled: Option.isSome(embedHost), embedOrigin: Option.match(embedHost, { onNone: () => null, onSome: embedOriginOf }) };
	const adminScope = Option.getOrNull(scope);
	const role: Accounts.Role = adminScope === "org" ? "admin" : "user";
	const mcp = yield* McpServer.McpServer.useSync((server) => server.capabilities({ id, email, name, role, banned: false, adminScope }));
	return {
		user: { id, email, name, role, adminScope },
		credits,
		dashboards,
		mcp,
		...(!seen.includes("chat") && { welcome: true }),
		...(adminScope && !seen.includes(adminScope) && { guide: adminScope }),
	};
});

/** GET /api/skills: the skills that are on, for the $ menu. Names and descriptions, not the instructions. */
export const skillOptions = Skills.Skills.use((skills) => skills.active).pipe(Effect.map((skills) => skills.map(({ name, description }) => ({ name, description }))));

const bootData = Effect.fn("BootPage.data")(function* (headers: Headers, prefetch: WebBuild.Prefetch) {
	const { session, logos, appName } = yield* Effect.all(
		{
			session: Auth.Auth.use((auth) => auth.session(headers)),
			logos: Branding.Branding.use((branding) => branding.versions),
			appName: Branding.Branding.use((branding) => branding.appName),
		},
		{ concurrency: "unbounded" },
	);
	if (Option.isNone(session)) {
		const active = yield* SignInProviders.SignInProviders.use((providers) => providers.active);
		return { me: null, logos, appName, signIn: { microsoft: Option.isSome(active.microsoft), email: active.email } } satisfies BootData;
	}
	const { user } = session.value;
	const { me, threads, workspaces, skills } = yield* Effect.all(
		{
			me: meOf(user),
			threads: Threads.Threads.use((threads) => threads.list(user.id)),
			workspaces: Workspaces.Workspaces.use((workspaces) => workspaces.list(user.id)),
			skills: skillOptions,
		},
		{ concurrency: "unbounded" },
	);
	// Only what is ready now: the models wait for OpenRouter on a cold start, and the page asks for them itself then.
	const python = Option.getOrUndefined(yield* Sandbox.Sandbox.use((sandbox) => sandbox.readyNow));
	const models = Option.getOrUndefined(yield* Models.Models.use((models) => models.cached));
	const { maxFileMb, maxDocumentMb } = yield* Settings.Settings.use((settings) => settings.get);
	const features = python === undefined ? undefined : { python, maxFileMb, maxDocumentMb };
	return { me, logos, appName, threads, workspaces, skills, models, features, prefetch: prefetchFor(me.user.adminScope, prefetch) } satisfies BootData;
});

/** Everyone's files, and for an org or team admin the admin pages' after them: only they can open those. */
export function prefetchFor(scope: Teams.AdminScope | null, { everyone, admins }: WebBuild.Prefetch) {
	return scope ? [...everyone, ...admins] : everyone;
}

/** JSON in a script tag that never runs. "<" is escaped, so a chat's title cannot close the tag. */
function script(data: BootData) {
	return `<script type="application/json" id="ponder-boot">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>`;
}
