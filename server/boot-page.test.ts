/**
 * The chat page with its boot data (boot-page.ts), on a runtime of stand-in services: the
 * head first, the data at the end of the body, what a signed-out and a signed-in person
 * get, what is left out until it is ready, the escaping of the data, and the page without
 * its data when reading it fails. Also GET /api/me's and /api/skills' answers (meOf, skillOptions).
 */
import { afterAll, assert, describe, it } from "@effect/vitest";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import { Hono } from "hono";
import * as Auth from "./auth/Auth.ts";
import type { MicrosoftProvider } from "./auth/microsoft.ts";
import * as SignInProviders from "./auth/SignInProviders.ts";
import { type BootData, bootPage, meOf, prefetchFor, skillOptions } from "./boot-page.ts";
import * as Branding from "./branding/Branding.ts";
import * as PonderConfig from "./config.ts";
import * as Credits from "./credits/Credits.ts";
import * as McpServer from "./mcp-server/McpServer.ts";
import * as Models from "./models/Models.ts";
import * as Accounts from "./people/Accounts.ts";
import * as Sandbox from "./python/pyodide.ts";
import type { runtime } from "./runtime/runtime.ts";
import * as Settings from "./settings/Settings.ts";
import * as Skills from "./skills.ts";
import * as Teams from "./teams/Teams.ts";
import { expected, parseJson } from "./test-json.ts";
import * as Threads from "./threads/Threads.ts";
import * as WebBuild from "./web-build.ts";
import * as Workspaces from "./workspaces/Workspaces.ts";

/** A service with only the methods a test needs: a call to any other is a defect. */
const stub = <I, S>(tag: Context.Key<I, S>, impl: Partial<S>) => Layer.succeed(tag, expected<S>(impl));

const RUNTIME = Symbol.for("ponder.runtime");
let installed: ReturnType<typeof runtime> | undefined;
let logs: string[] = [];

const TEMPLATE: WebBuild.Template = {
	head: "<!doctype html><html><head><script type=module src=/assets/chat.js></script></head>",
	tail: "<body><div id=app></div></body></html>",
	prefetch: { everyone: ["/assets/later.js"], admins: ["/assets/admin.js"] },
};
const CREDITS: Credits.CreditStatus = { limit: 100, used: 10, remaining: 90, resetsAt: "2026-12-07T00:00:00.000Z", extra: 0, request: null };
const LOGOS: Branding.LogoVersions = { light: 3, dark: null };
const MODELS: Models.Pickable = { models: [{ id: "m/one", name: "One", provider: "p", description: "d", readsPdf: true }], defaultModel: "m/one" };
const MICROSOFT = expected<MicrosoftProvider>({ tenantId: "t", clientId: "c", clientSecret: "s", signUps: "invited", allowedDomains: [], revision: 1 });

type World = {
	build?: boolean;
	person?: { id: string; role: Accounts.Role; scope?: Teams.AdminScope } | null;
	microsoft?: boolean;
	python?: boolean;
	models?: boolean;
	threadTitle?: string;
	threadsFail?: boolean;
};

/** Makes the app's runtime one of stand-ins for this world. */
function install({ build = true, person = { id: "ana", role: "user" }, microsoft = false, python, models = false, threadTitle = "Plans", threadsFail = false }: World = {}) {
	const logger = Logger.make(({ message }) => logs.push((Array.isArray(message) ? message : [message]).map(String).join(" ")));
	const layer = Layer.mergeAll(
		stub(WebBuild.WebBuild, { template: build ? Effect.succeed(TEMPLATE) : Effect.fail(new WebBuild.NoWebBuild({ cause: new Error("no dist") })) }),
		stub(Auth.Auth, {
			session: () => Effect.succeed(person ? Option.some(expected<Auth.Session>({ user: { id: person.id, email: `${person.id}@example.invalid`, name: "Ana" } })) : Option.none()),
		}),
		stub(Branding.Branding, { versions: Effect.succeed(LOGOS), appName: Effect.succeed("Ponder Chat") }),
		stub(SignInProviders.SignInProviders, { active: Effect.succeed({ version: 1, microsoft: microsoft ? Option.some(MICROSOFT) : Option.none(), email: !microsoft }) }),
		stub(Accounts.Accounts, {
			onboarding: { seen: () => Effect.succeed(["chat", "org", "team"]), dismiss: () => Effect.void },
			roleOf: () => Effect.succeed(person?.role ?? "user"),
		}),
		stub(Teams.Teams, { adminScope: () => Effect.succeed(Option.fromNullishOr(person?.scope)) }),
		stub(Credits.Credits, { status: () => Effect.succeed(CREDITS) }),
		stub(McpServer.McpServer, {
			capabilities: (principal) =>
				principal.role === "admin"
					? { enabled: true, toolsets: ["reports", "people", "teams", "config", "skills"], toolCount: 24 }
					: { enabled: false, toolsets: [], toolCount: 0 },
		}),
		stub(PonderConfig.PonderConfig, { embedHost: Option.none() }),
		stub(Threads.Threads, {
			list: () => (threadsFail ? Effect.die(new Error("the database is gone")) : Effect.succeed(expected<Threads.ThreadSummary[]>([{ id: "t1", title: threadTitle }]))),
		}),
		stub(Workspaces.Workspaces, { list: () => Effect.succeed(expected<Workspaces.WorkspaceSummary[]>([{ id: "w1", name: "Research" }])) }),
		stub(Skills.Skills, { active: Effect.succeed([{ name: "tone", description: "Write plainly.", automatic: true, body: "Secret instructions." }]) }),
		stub(Settings.Settings, { get: Effect.succeed(expected<Settings.AppSettings>({ maxFileMb: 10, maxDocumentMb: 10 })) }),
		stub(Sandbox.Sandbox, { readyNow: Effect.succeed(Option.fromNullishOr(python)) }),
		stub(Models.Models, { cached: Effect.succeed(models ? Option.some(MODELS) : Option.none()) }),
		Logger.layer([logger]),
	);
	logs = [];
	void installed?.dispose();
	installed = expected<ReturnType<typeof runtime>>(ManagedRuntime.make(layer));
	Reflect.set(globalThis, RUNTIME, installed);
	return installed;
}

afterAll(async () => {
	await installed?.dispose();
	Reflect.deleteProperty(globalThis, RUNTIME);
});

const app = new Hono().get("/", bootPage).get("/", (c) => c.text("the static page"));

/** The page, and the boot data in it, if any. */
async function page() {
	const response = await app.request("/", { headers: { cookie: "session=1" } });
	const html = await response.text();
	const data = /<script type="application\/json" id="ponder-boot">(.*)<\/script><\/body>/.exec(html)?.[1];
	return { response, html, data: data === undefined ? undefined : parseJson<BootData>(data), raw: data };
}

describe("the chat page", () => {
	it("is the static page when there is no build", async () => {
		install({ build: false });
		const { response, html } = await page();
		assert.strictEqual(response.status, 200);
		assert.strictEqual(html, "the static page");
	});

	it("sends the head first, then the body with the data, and no cache may keep it", async () => {
		install();
		const { response, html } = await page();
		assert.strictEqual(response.headers.get("Content-Type"), "text/html; charset=utf-8");
		assert.strictEqual(response.headers.get("Cache-Control"), "private, no-cache");
		assert.isTrue(html.startsWith(TEMPLATE.head));
		assert.isTrue(html.endsWith("</script></body></html>"));
		assert.include(html, '<div id=app></div><script type="application/json" id="ponder-boot">');
	});

	it("gives a signed-out person the logos and the ways to sign in", async () => {
		install({ person: null, microsoft: true });
		assert.deepStrictEqual((await page()).data, { me: null, logos: LOGOS, appName: "Ponder Chat", signIn: { microsoft: true, email: false } });
		install({ person: null });
		assert.deepStrictEqual((await page()).data?.signIn, { microsoft: false, email: true });
	});

	it("gives a signed-in person their account, credits, chats, workspaces and skills, without what is not ready", async () => {
		install();
		const { data } = await page();
		assert.deepStrictEqual(data, {
			me: {
				user: { id: "ana", email: "ana@example.invalid", name: "Ana", role: "user", adminScope: null },
				credits: CREDITS,
				dashboards: { enabled: false, embedOrigin: null },
				mcp: { enabled: false, toolsets: [], toolCount: 0 },
			},
			logos: LOGOS,
			appName: "Ponder Chat",
			threads: expected<Threads.ThreadSummary[]>([{ id: "t1", title: "Plans" }]),
			workspaces: expected<Workspaces.WorkspaceSummary[]>([{ id: "w1", name: "Research" }]),
			skills: [{ name: "tone", description: "Write plainly." }],
			prefetch: TEMPLATE.prefetch.everyone,
		});
	});

	it("adds the models and Python once they are ready, and the admin pages' files for an admin", async () => {
		install({ person: { id: "boss", role: "admin", scope: "org" }, python: false, models: true });
		const { data } = await page();
		assert.deepStrictEqual(data?.models, MODELS);
		assert.deepStrictEqual(data?.features, { python: false, maxFileMb: 10, maxDocumentMb: 10 });
		assert.strictEqual(data?.me?.user.role, "admin");
		assert.strictEqual(data?.me?.user.adminScope, "org");
		assert.deepStrictEqual(data?.me?.mcp, { enabled: true, toolsets: ["reports", "people", "teams", "config", "skills"], toolCount: 24 });
		assert.deepStrictEqual(data?.prefetch, ["/assets/later.js", "/assets/admin.js"]);
	});

	it("escapes a chat title that could close the script tag", async () => {
		install({ threadTitle: "</script><script>alert(1)</script>" });
		const { html, raw, data } = await page();
		assert.notInclude(html, "</script><script>alert(1)");
		assert.include(raw, "\\u003c/script>");
		assert.strictEqual(data?.threads?.[0]?.title, "</script><script>alert(1)</script>");
	});

	it("still sends the page, without data, when reading the data fails, and logs why", async () => {
		install({ threadsFail: true });
		const { html, data } = await page();
		assert.strictEqual(html, TEMPLATE.head + TEMPLATE.tail);
		assert.isUndefined(data);
		assert.isTrue(logs.some((line) => line.includes("boot page:") && line.includes("the database is gone")));
	});
});

describe("meOf and skillOptions", () => {
	it("answers GET /api/me: the role from the database, the admin scope and the credits", async () => {
		const runtime = install({ person: { id: "lead", role: "user", scope: "team" } });
		const me = await runtime.runPromise(meOf({ id: "lead", email: "lead@example.invalid", name: "Lead" }));
		assert.deepStrictEqual(me, {
			user: { id: "lead", email: "lead@example.invalid", name: "Lead", role: "user", adminScope: "team" },
			credits: CREDITS,
			dashboards: { enabled: false, embedOrigin: null },
			mcp: { enabled: false, toolsets: [], toolCount: 0 },
		});
	});

	it("answers GET /api/skills with names and descriptions only, never the instructions", async () => {
		const runtime = install();
		assert.deepStrictEqual(await runtime.runPromise(skillOptions), [{ name: "tone", description: "Write plainly." }]);
	});

	it("prefetches the admin pages only for an org or team admin", () => {
		assert.deepStrictEqual(prefetchFor(null, TEMPLATE.prefetch), ["/assets/later.js"]);
		assert.deepStrictEqual(prefetchFor("team", TEMPLATE.prefetch), ["/assets/later.js", "/assets/admin.js"]);
	});
});
