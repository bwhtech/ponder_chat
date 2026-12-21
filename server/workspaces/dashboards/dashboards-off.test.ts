/**
 * Without PONDER_EMBED_HOST there are no Dashboards (Dashboards.ts): every route 404s, a
 * workspace lists none, no launch opens, and Ponder's pages may frame no address. On a real
 * Postgres (TEST_DATABASE_URL), in a schema of its own.
 */
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Hono } from "hono";
import type { SignedInEnv } from "../../auth.ts";
import { jsonBody } from "../../test-json.ts";
import { base, USERS_TABLE, useTestSchema } from "../test-env.ts";
import type { WorkspaceDetail, WorkspaceSummary } from "../Workspaces.ts";

const tag = Math.random().toString(36).slice(2, 10);
const schema = `test_dashboards_off_${tag}`;
useTestSchema(schema);
process.env.PONDER_HOSTS = "chat.example.org";
delete process.env.PONDER_EMBED_HOST;

const { runPromise, dispose } = await import("../../runtime/runtime.ts");
const Threads = await import("../../threads/Threads.ts");
const AdminEvents = await import("../../admin/AdminEvents.ts");
const Runs = await import("../../telemetry/Runs.ts");
const Workspaces = await import("../Workspaces.ts");
const Teams = await import("../../teams/Teams.ts");
const ConnectorStore = await import("../../mcp/ConnectorStore.ts");
const Dashboards = await import("./Dashboards.ts");
const { workspacesApi } = await import("../routes.ts");
const { default: ponder } = await import("../../app.ts");

const owner = `owner-${tag}`;
const api = new Hono<SignedInEnv>()
	.use("*", async (c, next) => {
		c.set("user", { id: owner, email: `${owner}@example.invalid`, name: owner } as SignedInEnv["Variables"]["user"]);
		await next();
	})
	.route("/api/workspaces", workspacesApi);
const database = <A>(work: (sql: PgClient.PgClient) => Effect.Effect<A, unknown>) => runPromise(PgClient.PgClient.use(work).pipe(Effect.orDie));

describe.skipIf(!base)("Dashboards turned off", () => {
	let workspaceId = "";

	beforeAll(async () => {
		await database((sql) =>
			Effect.gen(function* () {
				yield* sql.unsafe(`create schema if not exists ${schema}`);
				yield* sql.unsafe(USERS_TABLE);
				yield* sql`insert into users (id, name, email, role) values (${owner}, 'Owner', ${`${owner}@example.invalid`}, 'user')`;
			}),
		);
		await runPromise(
			Effect.gen(function* () {
				yield* Threads.Threads.use((threads) => threads.migrate);
				yield* AdminEvents.AdminEvents.use((events) => events.migrate);
				yield* Runs.Runs.use((runs) => runs.migrate);
				yield* Workspaces.Workspaces.use((service) => service.migrate);
				yield* Teams.Teams.use((teams) => teams.migrate);
				yield* ConnectorStore.ConnectorStore.use((store) => store.migrate);
			}),
		);
		const made = await runPromise(
			Workspaces.Workspaces.use((service) => service.create({ id: owner, email: `${owner}@example.invalid` }, { name: "Plain", description: "", instructions: "", icon: null })),
		);
		workspaceId = made.id;
		// A Dashboard saved while they were on stays in the database, unseen.
		await database(
			(sql) => sql`
				insert into shared_connectors (id, workspace_id, name, url, transport, auth, created_by)
				values (${`sc-${tag}`}, ${workspaceId}, 'ERP', 'https://erp.example.org/mcp', 'http', 'oauth', ${owner})`,
		);
		await database(
			(sql) => sql`
				insert into workspace_dashboards (id, workspace_id, slug, title, shared_connector_id, path, created_by)
				values (${`d-${tag}`}, ${workspaceId}, 'sales', 'Sales', ${`sc-${tag}`}, '/app', ${owner})`,
		);
	});

	afterAll(async () => {
		if (base) await database((sql) => sql.unsafe(`drop schema if exists ${schema} cascade`));
		await dispose();
	});

	it("answers 404 to every Dashboard route", async () => {
		const request = (method: string, path: string, json?: unknown) =>
			api.request(`/api/workspaces/${workspaceId}${path}`, {
				method,
				headers: { host: "chat.example.org", "content-type": "application/json" },
				body: json === undefined ? undefined : JSON.stringify(json),
			});
		assert.strictEqual((await request("POST", "/dashboards", { title: "x", sharedConnectorId: `sc-${tag}`, path: "/app" })).status, 404);
		assert.strictEqual((await request("GET", `/dashboards/d-${tag}`)).status, 404);
		assert.strictEqual((await request("PATCH", `/dashboards/d-${tag}`, { title: "y" })).status, 404);
		assert.strictEqual((await request("DELETE", `/dashboards/d-${tag}`)).status, 404);
		assert.strictEqual((await request("POST", `/dashboards/d-${tag}/launch`, {})).status, 404);
	});

	it("lists no Dashboard, gives no chat a <dashboard> note, and opens no launch", async () => {
		const detail = await api.request(`/api/workspaces/${workspaceId}`, { headers: { host: "chat.example.org" } });
		assert.deepStrictEqual((await jsonBody<{ workspace: WorkspaceDetail }>(detail)).workspace.dashboards, []);
		const list = await api.request("/api/workspaces", { headers: { host: "chat.example.org" } });
		assert.deepStrictEqual((await jsonBody<{ workspaces: WorkspaceSummary[] }>(list)).workspaces.find((each) => each.id === workspaceId)?.dashboards, []);
		const context = await runPromise(Dashboards.Dashboards.use((service) => service.contextFor(owner, workspaceId, { dashboardId: `d-${tag}` })));
		assert.isTrue(Option.isNone(context));
		assert.deepStrictEqual(await runPromise(Dashboards.Dashboards.use((service) => service.openLaunch("anything"))), { kind: "invalid" });
	});

	it("lets Ponder's pages frame no address", async () => {
		const health = await ponder.request("https://chat.example.org/health");
		assert.include(health.headers.get("content-security-policy") ?? "", "frame-src 'none'");
	});
});
